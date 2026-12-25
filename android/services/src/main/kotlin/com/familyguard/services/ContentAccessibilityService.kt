package com.familyguard.services

import android.accessibilityservice.AccessibilityService
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import com.familyguard.monitoring.MonitoringDependencies
import com.familyguard.monitoring.content.AccessibilityEventProcessor
import com.familyguard.monitoring.content.AccessibilityNodeView
import com.familyguard.monitoring.content.ContentEventKind
import com.familyguard.monitoring.content.ContentMonitoringConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

/**
 * User-authorized AccessibilityService scoped strictly to Instagram, Facebook, and YouTube.
 *
 * Limitations & privacy boundaries:
 *  - Accessibility APIs do not guarantee access to custom-rendered surfaces, FLAG_SECURE views,
 *    or certain WebViews; unavailable text is gracefully ignored without any bypass attempts.
 *  - Password fields, login surfaces, and detected private messaging threads are skipped entirely.
 *  - All text is filtered on-device first; only suspicious excerpts passing thresholds are queued.
 */
class ContentAccessibilityService : AccessibilityService() {
    private var serviceScope: CoroutineScope? = null
    private var processor: AccessibilityEventProcessor? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        val deps = applicationContext as? MonitoringDependencies
        if (deps == null) {
            Log.w(TAG, "Application does not implement MonitoringDependencies; service inactive")
            return
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        serviceScope = scope
        processor = deps.createContentProcessor(scope)
        deps.onContentMonitoringStateChanged(true)
        Log.i(TAG, "ContentAccessibilityService connected for target packages")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val activeProcessor = processor ?: return
        val pkg = event?.packageName?.toString() ?: return
        if (pkg !in ContentMonitoringConfig.DEFAULT_TARGET_PACKAGES) return

        val kind = when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> ContentEventKind.WINDOW_STATE_CHANGED
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> ContentEventKind.WINDOW_CONTENT_CHANGED
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> ContentEventKind.VIEW_TEXT_CHANGED
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> ContentEventKind.VIEW_SCROLLED
            else -> return
        }

        val typedText = if (kind == ContentEventKind.VIEW_TEXT_CHANGED) {
            val fromEvent = event.text?.mapNotNull { it?.toString()?.takeIf(String::isNotBlank) }.orEmpty()
            val fromSource = runCatching { event.source?.text?.toString()?.takeIf(String::isNotBlank) }.getOrNull()
            when {
                fromSource != null && fromSource !in fromEvent -> fromEvent + fromSource
                else -> fromEvent
            }
        } else {
            emptyList()
        }

        activeProcessor.onEvent(
            packageName = pkg,
            kind = kind,
            typedText = typedText,
            isPassword = event.isPassword,
            rootProvider = { resolveTargetWindowRoot(pkg) },
        )
    }

    private fun resolveTargetWindowRoot(targetPackage: String): AccessibilityNodeView? {
        val active = runCatching { rootInActiveWindow }.getOrNull()
        if (active != null && active.packageName?.toString() == targetPackage) {
            return AccessibilityNodeView(active)
        }
        // Fallback: inspect interactive windows (handles player overlays, bottom sheets, or IME focus)
        val matchingWindowRoot = runCatching { windows }.getOrNull()
            ?.asSequence()
            ?.mapNotNull { runCatching { it.root }.getOrNull() }
            ?.firstOrNull { it.packageName?.toString() == targetPackage }
        return matchingWindowRoot?.let { AccessibilityNodeView(it) }
    }

    override fun onInterrupt() {
        Log.i(TAG, "ContentAccessibilityService interrupted by system")
        processor?.shutdown()
    }

    override fun onDestroy() {
        processor?.shutdown()
        processor = null
        serviceScope?.cancel()
        serviceScope = null
        (applicationContext as? MonitoringDependencies)?.onContentMonitoringStateChanged(false)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "ContentAccessibilitySvc"
    }
}
