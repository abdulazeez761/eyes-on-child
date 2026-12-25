package com.familyguard.monitoring

import com.familyguard.monitoring.capture.ProjectionPermissionManager
import com.familyguard.monitoring.capture.ScreenCaptureManager
import com.familyguard.monitoring.content.AccessibilityEventProcessor
import com.familyguard.monitoring.packages.PackageEventRepository
import kotlinx.coroutines.CoroutineScope

/**
 * Implemented by the Application class so that system-instantiated components
 * (BroadcastReceivers, AccessibilityService, ScreenCaptureForegroundService)
 * can reach shared dependencies without a DI framework.
 */
interface MonitoringDependencies {
    val packageEventRepository: PackageEventRepository
    val projectionPermissionManager: ProjectionPermissionManager
    val screenCaptureManager: ScreenCaptureManager

    fun createContentProcessor(scope: CoroutineScope): AccessibilityEventProcessor

    /** Schedules a batched, network-constrained upload of queued events. */
    fun requestSync()

    fun onContentMonitoringStateChanged(active: Boolean)
    fun onScreenCaptureStateChanged(active: Boolean)
}
