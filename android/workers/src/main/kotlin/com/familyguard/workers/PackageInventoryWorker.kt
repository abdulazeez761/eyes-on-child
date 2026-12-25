package com.familyguard.workers

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.familyguard.monitoring.packages.PackageEventRepository

/**
 * Periodically diffs the local installed-apps snapshot against PackageManager so that
 * app installations, updates, and uninstallations that happened while the process was stopped
 * are reliably captured without needing an always-running service.
 */
class PackageInventoryWorker(
    appContext: Context,
    params: WorkerParameters,
    private val packageEventRepository: PackageEventRepository,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        return try {
            val res = packageEventRepository.reconcile()
            Log.d(TAG, "Package inventory reconcile: queued=${res.eventsQueued} initial=${res.initialInventory}")
            if (res.eventsQueued > 0) {
                WorkScheduler.enqueueImmediateSync(applicationContext)
            }
            Result.success()
        } catch (e: Exception) {
            Log.w(TAG, "Package inventory reconciliation failed", e)
            if (runAttemptCount < 3) Result.retry() else Result.success()
        }
    }

    companion object {
        private const val TAG = "PackageInventoryWorker"
    }
}
