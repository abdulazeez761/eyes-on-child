package com.familyguard.app

import android.content.Context
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import com.familyguard.workers.EventSyncWorker
import com.familyguard.workers.HeartbeatWorker
import com.familyguard.workers.PackageInventoryWorker
import com.familyguard.workers.UsageStatsWorker

class MonitoringWorkerFactory(
    private val container: AppContainer,
) : WorkerFactory() {
    override fun createWorker(
        appContext: Context,
        workerClassName: String,
        workerParameters: WorkerParameters,
    ): ListenableWorker? {
        return when (workerClassName) {
            UsageStatsWorker::class.java.name -> UsageStatsWorker(
                appContext = appContext,
                params = workerParameters,
                usageStatsRepository = container.usageStatsRepository,
                eventRepository = container.eventRepository,
                tokenStore = container.tokenStore,
                appVersion = BuildConfig.VERSION_NAME,
            )
            PackageInventoryWorker::class.java.name -> PackageInventoryWorker(
                appContext = appContext,
                params = workerParameters,
                packageEventRepository = container.packageEventRepository,
            )
            EventSyncWorker::class.java.name -> EventSyncWorker(
                appContext = appContext,
                params = workerParameters,
                eventRepository = container.eventRepository,
                pendingScreenshotRepository = container.pendingScreenshotRepository,
                syncCoordinator = container.syncCoordinator,
            )
            HeartbeatWorker::class.java.name -> HeartbeatWorker(
                appContext = appContext,
                params = workerParameters,
                tokenStore = container.tokenStore,
                usageStatsRepository = container.usageStatsRepository,
                apiProvider = container.apiProvider,
                appVersion = BuildConfig.VERSION_NAME,
                isMediaProjectionActive = { container.screenCaptureManager.isCaptureSessionActive() },
                eventRepository = container.eventRepository,
                pendingScreenshotRepository = container.pendingScreenshotRepository,
            )
            else -> null
        }
    }
}
