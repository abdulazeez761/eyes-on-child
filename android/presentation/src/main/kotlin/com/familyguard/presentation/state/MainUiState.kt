package com.familyguard.presentation.state

import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.UsageSummary

enum class OnboardingStep {
    DISCLOSURE,
    PAIRING,
    PERMISSIONS,
    STATUS,
}

data class MainUiState(
    val step: OnboardingStep = OnboardingStep.DISCLOSURE,
    val credentials: PairedDeviceCredentials? = null,
    val usageStatsGranted: Boolean = false,
    val notificationsGranted: Boolean = false,
    val accessibilityEnabled: Boolean = false,
    val accessibilityConnected: Boolean = false,
    val contentDiagnostics: String = "",
    val screenCaptureActive: Boolean = false,
    val batteryOptimizationIgnored: Boolean = false,
    val trackedAppsCount: Int = 0,
    val pendingQueueCount: Int = 0,
    val pendingEventsCount: Int = 0,
    val pendingScreenshotsCount: Int = 0,
    val lastSyncAtIso: String? = null,
    val todaySummary: UsageSummary? = null,
    val isPairing: Boolean = false,
    val isSyncing: Boolean = false,
    val errorMessage: String? = null,
    val statusMessage: String? = null,
)
