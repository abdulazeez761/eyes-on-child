package com.familyguard.data.repository

import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class FullSyncResult(
    val screenshotsUploaded: Int,
    val screenshotsDropped: Int,
    val eventsAccepted: Int,
    val eventsDuplicate: Int,
    val eventsRejected: Int,
    val failedRetryable: Boolean,
    val errorMessage: String? = null,
)

/**
 * Serializes offline cache flushing across WorkManager and in-process reconnect triggers.
 *
 * Always drains ALL pending cached screenshots before uploading queued events so that every
 * `TEXT_DETECTED` event receives its `screenshot_media_ref` before reaching the backend.
 */
class OfflineSyncCoordinator(
    private val eventRepository: IEventRepository,
    private val pendingScreenshotRepository: IPendingScreenshotRepository?,
    private val tokenStore: ITokenStore,
) {
    private val mutex = Mutex()

    suspend fun totalPendingCount(): Int =
        eventRepository.pendingCount() + (pendingScreenshotRepository?.pendingCount() ?: 0)

    suspend fun syncAll(
        screenshotBatchSize: Int = 10,
        eventBatchSize: Int = 50,
        maxBatchesPerPhase: Int = 20,
    ): FullSyncResult = mutex.withLock {
        if (tokenStore.getCredentials() == null) {
            return@withLock FullSyncResult(
                screenshotsUploaded = 0,
                screenshotsDropped = 0,
                eventsAccepted = 0,
                eventsDuplicate = 0,
                eventsRejected = 0,
                failedRetryable = false,
                errorMessage = "Device not paired",
            )
        }

        var screenshotsUploaded = 0
        var screenshotsDropped = 0
        if (pendingScreenshotRepository != null) {
            var batches = 0
            while (batches < maxBatchesPerPhase && pendingScreenshotRepository.pendingCount() > 0) {
                val mediaRes = pendingScreenshotRepository.syncPending(batchSize = screenshotBatchSize)
                screenshotsUploaded += mediaRes.uploaded
                screenshotsDropped += mediaRes.dropped
                batches++
                if (mediaRes.failedRetryable) {
                    return@withLock FullSyncResult(
                        screenshotsUploaded = screenshotsUploaded,
                        screenshotsDropped = screenshotsDropped,
                        eventsAccepted = 0,
                        eventsDuplicate = 0,
                        eventsRejected = 0,
                        failedRetryable = true,
                        errorMessage = mediaRes.errorMessage,
                    )
                }
                if (mediaRes.uploaded == 0 && mediaRes.dropped == 0) {
                    break
                }
            }
        }

        var eventsAccepted = 0
        var eventsDuplicate = 0
        var eventsRejected = 0
        var eventBatches = 0
        while (eventBatches < maxBatchesPerPhase && eventRepository.pendingCount() > 0) {
            val eventRes = eventRepository.syncPendingBatch(batchSize = eventBatchSize)
            eventsAccepted += eventRes.accepted
            eventsDuplicate += eventRes.duplicate
            eventsRejected += eventRes.rejected
            eventBatches++
            if (eventRes.failedRetryable) {
                return@withLock FullSyncResult(
                    screenshotsUploaded = screenshotsUploaded,
                    screenshotsDropped = screenshotsDropped,
                    eventsAccepted = eventsAccepted,
                    eventsDuplicate = eventsDuplicate,
                    eventsRejected = eventsRejected,
                    failedRetryable = true,
                    errorMessage = eventRes.errorMessage,
                )
            }
            if (eventRes.accepted == 0 && eventRes.duplicate == 0 && eventRes.rejected == 0) {
                break
            }
        }

        FullSyncResult(
            screenshotsUploaded = screenshotsUploaded,
            screenshotsDropped = screenshotsDropped,
            eventsAccepted = eventsAccepted,
            eventsDuplicate = eventsDuplicate,
            eventsRejected = eventsRejected,
            failedRetryable = false,
        )
    }
}

