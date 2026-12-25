package com.familyguard.workers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

object WorkScheduler {
    private const val USAGE_WORK_NAME = "fg_periodic_usage_stats"
    private const val HEARTBEAT_WORK_NAME = "fg_periodic_heartbeat"
    private const val SYNC_PERIODIC_NAME = "fg_periodic_event_sync"
    private const val SYNC_IMMEDIATE_NAME = "fg_immediate_event_sync"
    private const val PACKAGE_INVENTORY_NAME = "fg_periodic_package_inventory"

    fun scheduleAll(context: Context) {
        val wm = WorkManager.getInstance(context)
        val connectedConstraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val usageRequest = PeriodicWorkRequestBuilder<UsageStatsWorker>(30, TimeUnit.MINUTES)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
            .build()
        wm.enqueueUniquePeriodicWork(
            USAGE_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            usageRequest,
        )

        val heartbeatRequest = PeriodicWorkRequestBuilder<HeartbeatWorker>(30, TimeUnit.MINUTES)
            .setConstraints(connectedConstraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
            .build()
        wm.enqueueUniquePeriodicWork(
            HEARTBEAT_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            heartbeatRequest,
        )

        val syncRequest = PeriodicWorkRequestBuilder<EventSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(connectedConstraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 2, TimeUnit.MINUTES)
            .build()
        wm.enqueueUniquePeriodicWork(
            SYNC_PERIODIC_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            syncRequest,
        )

        val packageInventoryRequest = PeriodicWorkRequestBuilder<PackageInventoryWorker>(6, TimeUnit.HOURS)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
            .build()
        wm.enqueueUniquePeriodicWork(
            PACKAGE_INVENTORY_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            packageInventoryRequest,
        )
    }

    fun enqueueImmediateSync(context: Context) {
        val wm = WorkManager.getInstance(context)
        val req = OneTimeWorkRequestBuilder<EventSyncWorker>()
            .setConstraints(
                Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
            )
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        wm.enqueueUniqueWork(SYNC_IMMEDIATE_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, req)
    }

    fun triggerUsageAndHeartbeatNow(context: Context) {
        val wm = WorkManager.getInstance(context)
        wm.enqueue(OneTimeWorkRequestBuilder<UsageStatsWorker>().build())
        wm.enqueue(OneTimeWorkRequestBuilder<PackageInventoryWorker>().build())
        wm.enqueue(
            OneTimeWorkRequestBuilder<HeartbeatWorker>()
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
                )
                .build(),
        )
    }
}

/**
 * Re-registers periodic WorkManager jobs after device reboot or timezone change.
 */
class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            -> WorkScheduler.scheduleAll(context)
        }
    }
}
