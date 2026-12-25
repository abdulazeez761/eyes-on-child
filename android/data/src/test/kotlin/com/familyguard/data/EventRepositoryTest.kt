package com.familyguard.data

import com.familyguard.data.local.EventDao
import com.familyguard.data.local.EventEntity
import com.familyguard.data.remote.ApiClientFactory
import com.familyguard.data.remote.BatchEventResultItemDto
import com.familyguard.data.remote.BatchEventsRequestDto
import com.familyguard.data.remote.BatchEventsResponseDto
import com.familyguard.data.remote.BatchSummaryDto
import com.familyguard.data.remote.HeartbeatRequestDto
import com.familyguard.data.remote.HeartbeatResponseDto
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.data.remote.PairDeviceRequestDto
import com.familyguard.data.remote.PairDeviceResponseDto
import com.familyguard.data.remote.RefreshTokenRequestDto
import com.familyguard.data.remote.RefreshTokenResponseDto
import com.familyguard.data.remote.ScreenshotUploadRequestDto
import com.familyguard.data.remote.ScreenshotUploadResponseDto
import com.familyguard.data.repository.EventRepository
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Call
import retrofit2.Response
import java.io.IOException
import java.util.UUID

private class FakeEventDao : EventDao {
    private val items = linkedMapOf<String, EventEntity>()
    private val flow = MutableStateFlow(0)

    override suspend fun insertIgnore(entity: EventEntity): Long {
        if (items.containsKey(entity.eventId)) return -1L
        items[entity.eventId] = entity
        flow.value = items.size
        return items.size.toLong()
    }

    override suspend fun getPendingBatch(limit: Int, nowMs: Long): List<EventEntity> =
        items.values.filter { it.expiresAtMs > nowMs }.sortedBy { it.createdAtMs }.take(limit)

    override suspend fun countAll(): Int = items.size

    override fun observeCount(): Flow<Int> = flow

    override suspend fun getById(eventId: String): EventEntity? = items[eventId]

    override suspend fun updateEnvelopeJson(eventId: String, envelopeJson: String): Int {
        val existing = items[eventId] ?: return 0
        items[eventId] = existing.copy(envelopeJson = envelopeJson)
        return 1
    }

    override suspend fun deleteAll(): Int {
        val count = items.size
        items.clear()
        flow.value = 0
        return count
    }

    override suspend fun deleteByIds(eventIds: List<String>): Int {
        var removed = 0
        eventIds.forEach { if (items.remove(it) != null) removed++ }
        flow.value = items.size
        return removed
    }

    override suspend fun markRetry(eventIds: List<String>, status: String) {
        eventIds.forEach { id ->
            items[id]?.let { items[id] = it.copy(status = status, retryCount = it.retryCount + 1) }
        }
    }

    override suspend fun deleteExpired(nowMs: Long): Int {
        val expired = items.values.filter { it.expiresAtMs <= nowMs }.map { it.eventId }
        return deleteByIds(expired)
    }

    override suspend fun trimOldest(excessCount: Int): Int {
        val oldest = items.values.sortedBy { it.createdAtMs }.take(excessCount).map { it.eventId }
        return deleteByIds(oldest)
    }
}

private class FakeTokenStore : ITokenStore {
    private var creds: PairedDeviceCredentials? = PairedDeviceCredentials(
        serverBaseUrl = "http://localhost:4000/",
        deviceId = "dev-1",
        childProfileId = "prof-1",
        deviceName = "Pixel",
        accessToken = "acc",
        refreshToken = "ref",
    )
    private var lastSync: String? = null
    override fun getCredentials() = creds
    override fun saveCredentials(credentials: PairedDeviceCredentials) { creds = credentials }
    override fun updateTokens(accessToken: String, refreshToken: String) {
        creds = creds?.copy(accessToken = accessToken, refreshToken = refreshToken)
    }
    override fun getLastSyncAtIso() = lastSync
    override fun setLastSyncAtIso(iso: String) { lastSync = iso }
    override fun hasAcknowledgedDisclosure() = true
    override fun setDisclosureAcknowledged(acknowledged: Boolean) {}
    override fun getLastUsageStatsPermissionState(): Boolean? = true
    override fun setLastUsageStatsPermissionState(granted: Boolean) {}
    override fun clearAll() { creds = null }
}

private class FakeApi(
    private val batchHandler: (BatchEventsRequestDto) -> Response<BatchEventsResponseDto>,
) : MonitoringApiService {
    override suspend fun pairDevice(body: PairDeviceRequestDto): Response<PairDeviceResponseDto> =
        throw UnsupportedOperationException()
    override fun refreshDeviceTokenCall(body: RefreshTokenRequestDto): Call<RefreshTokenResponseDto> =
        throw UnsupportedOperationException()
    override suspend fun uploadEventBatch(body: BatchEventsRequestDto) = batchHandler(body)
    override suspend fun sendHeartbeat(body: HeartbeatRequestDto): Response<HeartbeatResponseDto> =
        throw UnsupportedOperationException()
    override suspend fun uploadScreenshot(body: ScreenshotUploadRequestDto): Response<ScreenshotUploadResponseDto> =
        throw UnsupportedOperationException()
}

class EventRepositoryTest {
    private fun makeEvent(id: String = UUID.randomUUID().toString()) = EventEnvelope(
        eventId = id,
        deviceId = "dev-1",
        childProfileId = "prof-1",
        eventType = EventType.APP_USAGE,
        timestamp = "2026-12-23T12:00:00Z",
        payload = buildJsonObject { put("usage_date", "2026-12-23") },
        metadata = EventMetadata("1.0.0", 15),
    )

    @Test
    fun `persists offline, deduplicates, enforces queue cap, and deletes acknowledged events`() = runTest {
        val dao = FakeEventDao()
        val tokenStore = FakeTokenStore()
        var now = 1_000_000L
        var api = FakeApi { req ->
            Response.success(
                BatchEventsResponseDto(
                    deviceId = req.deviceId,
                    summary = BatchSummaryDto(accepted = req.events.size, duplicate = 0, rejected = 0),
                    results = req.events.map { BatchEventResultItemDto(it.eventId, "ACCEPTED") },
                ),
            )
        }
        val repo = EventRepository(dao, tokenStore, { api }, clockMs = { now }, maxQueueSize = 3)

        val e1 = makeEvent("evt-1")
        assertTrue(repo.enqueue(e1))
        assertFalse(repo.enqueue(e1)) // Duplicate ignored

        now += 10
        repo.enqueue(makeEvent("evt-2"))
        now += 10
        repo.enqueue(makeEvent("evt-3"))
        now += 10
        repo.enqueue(makeEvent("evt-4")) // Trims oldest (evt-1)
        assertEquals(3, repo.pendingCount())

        // Simulate offline failure -> retains queue items and marks retryable
        api = FakeApi { throw IOException("No internet") }
        val failed = repo.syncPendingBatch()
        assertTrue(failed.failedRetryable)
        assertEquals(3, repo.pendingCount())

        // Reconnect -> acknowledges and clears queue
        api = FakeApi { req ->
            Response.success(
                BatchEventsResponseDto(
                    deviceId = req.deviceId,
                    summary = BatchSummaryDto(accepted = req.events.size, duplicate = 0, rejected = 0),
                    results = req.events.map { BatchEventResultItemDto(it.eventId, "ACCEPTED") },
                ),
            )
        }
        val synced = repo.syncPendingBatch()
        assertEquals(3, synced.accepted)
        assertFalse(synced.failedRetryable)
        assertEquals(0, repo.pendingCount())
    }

    @Test
    fun `marks retryable on HTTP 503`() = runTest {
        val dao = FakeEventDao()
        val api = FakeApi { Response.error(503, "unavailable".toResponseBody()) }
        val repo = EventRepository(dao, FakeTokenStore(), { api })
        repo.enqueue(makeEvent("evt-503"))
        val res = repo.syncPendingBatch()
        assertTrue(res.failedRetryable)
        assertEquals(1, repo.pendingCount())
    }

    @Test
    fun `omits null optional fields when serializing event envelopes`() {
        val encoded = ApiClientFactory.json.encodeToString(EventEnvelope.serializer(), makeEvent("evt-null"))
        assertFalse("Should not serialize timezone as null: $encoded", encoded.contains("\"timezone\":null"))
        assertFalse("Should not serialize source_app as null: $encoded", encoded.contains("\"source_app\":null"))
    }
}
