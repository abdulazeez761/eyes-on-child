package com.familyguard.workers

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IPendingScreenshotRepository

/**
 * Uploads queued offline screenshots and events in batches with WorkManager exponential backoff.
 */
class EventSyncWorker(
    appContext: Context,
    params: WorkerParameters,
    private val eventRepository: IEventRepository,
    private val pendingScreenshotRepository: IPendingScreenshotRepository? = null,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        // 1. Upload cached screenshots first so linked TEXT_DETECTED events receive screenshot_media_ref
        if (pendingScreenshotRepository != null) {
            var screenshotBatches = 0
            while (screenshotBatches < MAX_BATCHES_PER_RUN && pendingScreenshotRepository.pendingCount() > 0) {
                val mediaResult = pendingScreenshotRepository.syncPending(batchSize = 10)
                screenshotBatches++
                if (mediaResult.failedRetryable) {
                    Log.d(
                        TAG,
                        "Screenshot sync paused for retry: uploaded=${mediaResult.uploaded} dropped=${mediaResult.dropped} err=${mediaResult.errorMessage}",
                    )
                    return if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.success()
                }
                if (mediaResult.uploaded == 0 && mediaResult.dropped == 0) {
                    break
                }
            }
        }

        // 2. Upload queued event envelopes (including newly linked SCREENSHOT_CAPTURED events)
        var totalAccepted = 0
        var totalDup = 0
        var totalRejected = 0
        var batches = 0
        while (batches < MAX_BATCHES_PER_RUN) {
            val result = eventRepository.syncPendingBatch(batchSize = 50)
            totalAccepted += result.accepted
            totalDup += result.duplicate
            totalRejected += result.rejected
            batches++
            if (result.failedRetryable) {
                Log.d(
                    TAG,
                    "Sync paused for retry: accepted=$totalAccepted dup=$totalDup rejected=$totalRejected err=${result.errorMessage}",
                )
                return if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.success()
            }
            if (result.accepted == 0 && result.duplicate == 0 && result.rejected == 0) {
                break
            }
            if (eventRepository.pendingCount() == 0) {
                break
            }
        }
        Log.d(
            TAG,
            "Sync batch result: accepted=$totalAccepted dup=$totalDup rejected=$totalRejected batches=$batches",
        )
        return Result.success()
    }

    companion object {
        private const val TAG = "EventSyncWorker"
        private const val MAX_ATTEMPTS = 5
        private const val MAX_BATCHES_PER_RUN = 5
    }
}
