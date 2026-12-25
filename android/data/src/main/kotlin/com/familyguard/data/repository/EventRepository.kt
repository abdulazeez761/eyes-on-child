package com.familyguard.data.repository

import com.familyguard.data.local.EventDao
import com.familyguard.data.local.EventEntity
import com.familyguard.data.remote.ApiClientFactory
import com.familyguard.data.remote.BatchEventsRequestDto
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.SyncResult
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import java.time.Instant

/**
 * Offline-first Room queue with idempotent inserts, TTL expiration, bounded queue size,
 * batch upload, and acknowledgement-based deletion.
 */
class EventRepository(
    private val eventDao: EventDao,
    private val tokenStore: ITokenStore,
    private val apiProvider: (String) -> MonitoringApiService,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val json: Json = ApiClientFactory.json,
    private val maxQueueSize: Int = IEventRepository.MAX_QUEUE_SIZE,
    private val onRejectedEvent: (eventId: String?, reason: String?) -> Unit = { _, _ -> },
) : IEventRepository {
    private val syncMutex = Mutex()

    override suspend fun enqueue(event: EventEnvelope, ttlMillis: Long): Boolean {
        val now = clockMs()
        pruneExpired()

        val encoded = json.encodeToString(EventEnvelope.serializer(), event)
        val rowId = eventDao.insertIgnore(
            EventEntity(
                eventId = event.eventId,
                eventType = event.eventType.name,
                envelopeJson = encoded,
                status = EventEntity.STATUS_PENDING,
                retryCount = 0,
                createdAtMs = now,
                expiresAtMs = now + ttlMillis,
            ),
        )
        if (rowId == -1L) {
            return false // Duplicate event_id ignored idempotently
        }

        val total = eventDao.countAll()
        if (total > maxQueueSize) {
            eventDao.trimOldest(total - maxQueueSize)
        }
        return true
    }

    override suspend fun pendingCount(): Int = eventDao.countAll()

    override fun observePendingCount(): Flow<Int> = eventDao.observeCount()

    override suspend fun pruneExpired() {
        eventDao.deleteExpired(clockMs())
    }

    override suspend fun clearAll() = syncMutex.withLock {
        eventDao.deleteAll()
        Unit
    }

    override suspend fun attachScreenshotRef(eventId: String, mediaRef: String): Boolean = syncMutex.withLock {
        val existing = eventDao.getById(eventId) ?: return@withLock false
        val envelope = runCatching {
            json.decodeFromString(EventEnvelope.serializer(), existing.envelopeJson)
        }.getOrNull() ?: return@withLock false
        val updatedPayload = JsonObject(
            envelope.payload + ("screenshot_media_ref" to kotlinx.serialization.json.JsonPrimitive(mediaRef)),
        )
        val updatedJson = json.encodeToString(
            EventEnvelope.serializer(),
            envelope.copy(payload = updatedPayload),
        )
        eventDao.updateEnvelopeJson(eventId, updatedJson) > 0
    }

    override suspend fun syncPendingBatch(batchSize: Int): SyncResult = syncMutex.withLock {
        val credentials = tokenStore.getCredentials()
            ?: return@withLock SyncResult(0, 0, 0, failedRetryable = false, errorMessage = "Device not paired")

        pruneExpired()
        val batch = eventDao.getPendingBatch(limit = batchSize, nowMs = clockMs())
        if (batch.isEmpty()) {
            return@withLock SyncResult(0, 0, 0)
        }

        val envelopes = mutableListOf<EventEnvelope>()
        val corruptIds = mutableListOf<String>()
        for (entity in batch) {
            val decoded = runCatching {
                json.decodeFromString(EventEnvelope.serializer(), entity.envelopeJson)
            }.getOrNull()
            if (decoded != null) {
                envelopes.add(decoded)
            } else {
                corruptIds.add(entity.eventId)
            }
        }
        if (corruptIds.isNotEmpty()) {
            eventDao.deleteByIds(corruptIds)
        }
        if (envelopes.isEmpty()) {
            return@withLock SyncResult(0, 0, corruptIds.size)
        }

        val api = apiProvider(credentials.serverBaseUrl)
        try {
            val response = api.uploadEventBatch(
                BatchEventsRequestDto(
                    deviceId = credentials.deviceId,
                    events = envelopes,
                ),
            )
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                body.results
                    .filter { it.status == "REJECTED" }
                    .forEach { onRejectedEvent(it.eventId, it.error) }
                // Delete ACCEPTED, DUPLICATE, and permanently REJECTED events so queue never stalls
                val ackIds = body.results.mapNotNull { it.eventId }
                if (ackIds.isNotEmpty()) {
                    eventDao.deleteByIds(ackIds)
                }
                tokenStore.setLastSyncAtIso(Instant.ofEpochMilli(clockMs()).toString())
                SyncResult(
                    accepted = body.summary.accepted,
                    duplicate = body.summary.duplicate,
                    rejected = body.summary.rejected + corruptIds.size,
                )
            } else {
                val retryable = response.code() >= 500 || response.code() == 429
                if (retryable) {
                    eventDao.markRetry(envelopes.map { it.eventId })
                }
                SyncResult(
                    accepted = 0,
                    duplicate = 0,
                    rejected = corruptIds.size,
                    failedRetryable = retryable,
                    errorMessage = "HTTP ${response.code()}",
                )
            }
        } catch (io: IOException) {
            eventDao.markRetry(envelopes.map { it.eventId })
            SyncResult(
                accepted = 0,
                duplicate = 0,
                rejected = corruptIds.size,
                failedRetryable = true,
                errorMessage = io.message ?: "Network unavailable",
            )
        }
    }
}
