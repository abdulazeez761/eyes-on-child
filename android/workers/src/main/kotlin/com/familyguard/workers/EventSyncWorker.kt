package com.familyguard.workers

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.familyguard.domain.repository.IEventRepository

/**
 * Uploads queued offline events in batches with WorkManager exponential backoff.
 */
class EventSyncWorker(
    appContext: Context,
    params: WorkerParameters,
    private val eventRepository: IEventRepository,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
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
