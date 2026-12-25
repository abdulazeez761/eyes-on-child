package com.familyguard.services

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Tracks active user-authorized monitoring capabilities & lightweight live diagnostics.
 */
data class ActiveCapabilities(
    val usageTrackingActive: Boolean = false,
    val accessibilityActive: Boolean = false,
    val mediaProjectionSessionActive: Boolean = false,
    val contentEventsSeen: Int = 0,
    val contentScreensScanned: Int = 0,
    val contentFlaggedCount: Int = 0,
    val contentLastStatus: String = "Waiting for Instagram / Facebook / YouTube",
)

class MonitoringServiceState {
    private val _state = MutableStateFlow(ActiveCapabilities())
    val state: StateFlow<ActiveCapabilities> = _state.asStateFlow()

    fun setUsageTrackingActive(active: Boolean) {
        _state.value = _state.value.copy(usageTrackingActive = active)
    }

    fun setAccessibilityActive(active: Boolean) {
        _state.value = _state.value.copy(
            accessibilityActive = active,
            contentLastStatus = if (active) "Connected — ready" else "Disconnected",
        )
    }

    fun setMediaProjectionSessionActive(active: Boolean) {
        _state.value = _state.value.copy(mediaProjectionSessionActive = active)
    }

    fun updateContentDiagnostics(
        eventsSeen: Int,
        screensScanned: Int,
        flaggedCount: Int,
        lastStatus: String,
    ) {
        _state.value = _state.value.copy(
            contentEventsSeen = eventsSeen,
            contentScreensScanned = screensScanned,
            contentFlaggedCount = flaggedCount,
            contentLastStatus = lastStatus,
        )
    }
}
