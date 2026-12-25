package com.familyguard.app

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import androidx.core.content.ContextCompat
import androidx.work.Configuration
import com.familyguard.monitoring.MonitoringDependencies
import com.familyguard.monitoring.capture.ProjectionPermissionManager
import com.familyguard.monitoring.capture.ScreenCaptureManager
import com.familyguard.monitoring.content.AccessibilityEventProcessor
import com.familyguard.monitoring.packages.PackageEventReceiver
import com.familyguard.monitoring.packages.PackageEventRepository
import com.familyguard.workers.WorkScheduler
import kotlinx.coroutines.CoroutineScope

class MonitoringApplication : Application(), Configuration.Provider, MonitoringDependencies {
    lateinit var container: AppContainer
        private set

    private val packageEventReceiver = PackageEventReceiver()

    override val packageEventRepository: PackageEventRepository
        get() = container.packageEventRepository

    override val projectionPermissionManager: ProjectionPermissionManager
        get() = container.projectionPermissionManager

    override val screenCaptureManager: ScreenCaptureManager
        get() = container.screenCaptureManager

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        // Runtime registration receives ACTION_PACKAGE_ADDED/REMOVED/REPLACED while process is alive (API 26+ rule)
        ContextCompat.registerReceiver(
            this,
            packageEventReceiver,
            PackageEventReceiver.runtimeIntentFilter(),
            ContextCompat.RECEIVER_EXPORTED,
        )
        container.startOfflineCacheReconnectObserver()
        registerNetworkReconnectCallback()
        if (container.tokenStore.getCredentials() != null) {
            WorkScheduler.scheduleAll(this)
            container.syncCachedContentAsync()
        }
    }

    private fun registerNetworkReconnectCallback() {
        runCatching {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            cm.registerDefaultNetworkCallback(
                object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        if (container.tokenStore.getCredentials() != null) {
                            container.syncCachedContentAsync()
                        }
                    }
                },
            )
        }
    }

    override fun createContentProcessor(scope: CoroutineScope): AccessibilityEventProcessor =
        container.createContentProcessor(scope)

    override fun requestSync() {
        WorkScheduler.enqueueImmediateSync(this)
    }

    override fun onContentMonitoringStateChanged(active: Boolean) {
        container.serviceState.setAccessibilityActive(active)
    }

    override fun onScreenCaptureStateChanged(active: Boolean) {
        container.serviceState.setMediaProjectionSessionActive(active)
    }

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(MonitoringWorkerFactory(container))
            .build()
}
