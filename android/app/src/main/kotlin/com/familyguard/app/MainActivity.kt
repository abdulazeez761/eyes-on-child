package com.familyguard.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.Surface
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import com.familyguard.domain.model.SyncResult
import com.familyguard.monitoring.content.AccessibilityStatus
import com.familyguard.presentation.MainViewModel
import com.familyguard.presentation.screens.DeviceStatusScreen
import com.familyguard.presentation.screens.PairingScreen
import com.familyguard.presentation.screens.PermissionsScreen
import com.familyguard.presentation.screens.TransparencyNoticeScreen
import com.familyguard.presentation.state.OnboardingStep
import com.familyguard.presentation.theme.FamilyGuardTheme
import com.familyguard.services.ScreenCaptureForegroundService
import com.familyguard.workers.WorkScheduler

class MainActivity : ComponentActivity() {
    private lateinit var viewModel: MainViewModel

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        viewModel.refreshPermissionsAndUsage(granted)
    }

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val container = (application as MonitoringApplication).container
        val grant = container.projectionPermissionManager.onConsentResult(result.resultCode, result.data)
        if (grant != null) {
            ScreenCaptureForegroundService.start(this)
            viewModel.onScreenCaptureStateUpdated(
                active = container.screenCaptureManager.isCaptureSessionActive(),
                message = "Authorized safety screenshot session started.",
            )
        } else {
            viewModel.onScreenCaptureStateUpdated(
                active = false,
                message = "Screen capture not enabled; continuing with text-only moderation.",
            )
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val container = (application as MonitoringApplication).container
        viewModel = MainViewModel(
            tokenStore = container.tokenStore,
            authRepository = container.authRepository,
            eventRepository = container.eventRepository,
            usageStatsRepository = container.usageStatsRepository,
            installedAppSnapshotStore = container.installedAppSnapshotStore,
            pendingScreenshotRepository = container.pendingScreenshotRepository,
            accessibilityEnabledProvider = { AccessibilityStatus.isContentServiceEnabled(this) },
            screenCaptureActiveProvider = { container.screenCaptureManager.isCaptureSessionActive() },
            screenCaptureActiveFlow = container.projectionPermissionManager.sessionActive,
            batteryOptimizationIgnoredProvider = { isBatteryOptimizationIgnored() },
            accessibilityConnectedProvider = { container.serviceState.state.value.accessibilityActive },
            contentDiagnosticsProvider = {
                val s = container.serviceState.state.value
                "${s.contentEventsSeen} ev • ${s.contentScreensScanned} scan • ${s.contentFlaggedCount} flag (${s.contentLastStatus})"
            },
            onTriggerSync = {
                WorkScheduler.scheduleAll(this)
                WorkScheduler.triggerUsageAndHeartbeatNow(this)
                WorkScheduler.enqueueImmediateSync(this)
            },
            onSyncAllNow = {
                val res = container.syncCoordinator.syncAll()
                SyncResult(
                    accepted = res.eventsAccepted,
                    duplicate = res.eventsDuplicate,
                    rejected = res.eventsRejected,
                    failedRetryable = res.failedRetryable,
                    errorMessage = res.errorMessage,
                )
            },
            androidVersion = Build.VERSION.SDK_INT,
            appVersion = BuildConfig.VERSION_NAME,
            deviceManufacturer = Build.MANUFACTURER,
            deviceModel = Build.MODEL,
        )

        setContent {
            FamilyGuardTheme {
                Surface {
                    val state by viewModel.uiState.collectAsState()
                    when (state.step) {
                        OnboardingStep.DISCLOSURE -> TransparencyNoticeScreen(
                            onAccept = { viewModel.acknowledgeDisclosure() },
                        )
                        OnboardingStep.PAIRING -> PairingScreen(
                            isPairing = state.isPairing,
                            errorMessage = state.errorMessage,
                            defaultDeviceName = Build.MODEL ?: "Android Phone",
                            onPair = { url, code, name -> viewModel.pairDevice(url, code, name) },
                        )
                        OnboardingStep.PERMISSIONS -> PermissionsScreen(
                            usageStatsGranted = state.usageStatsGranted,
                            accessibilityEnabled = state.accessibilityEnabled,
                            screenCaptureActive = state.screenCaptureActive,
                            notificationsGranted = state.notificationsGranted,
                            batteryOptimizationIgnored = state.batteryOptimizationIgnored,
                            onOpenUsageAccessSettings = { openUsageAccessSettings() },
                            onOpenAccessibilitySettings = { openAccessibilitySettings() },
                            onStartScreenCapture = { requestAuthorizedScreenCapture() },
                            onStopScreenCapture = { stopAuthorizedScreenCapture() },
                            onRequestNotifications = { requestNotificationPermission() },
                            onOpenBatterySettings = { openBatteryOptimizationSettings() },
                            onContinue = { viewModel.continueToStatus() },
                        )
                        OnboardingStep.STATUS -> DeviceStatusScreen(
                            state = state,
                            onSyncNow = { viewModel.syncNow() },
                            onManagePermissions = { viewModel.openPermissionsStep() },
                            onUnpair = { viewModel.unpairDevice() },
                        )
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        viewModel.refreshPermissionsAndUsage(hasNotificationPermission())
        val container = (application as MonitoringApplication).container
        if (container.tokenStore.getCredentials() != null) {
            container.syncCachedContentAsync()
        }
    }

    private fun openUsageAccessSettings() {
        startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
    }

    private fun openAccessibilitySettings() {
        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }

    private fun openBatteryOptimizationSettings() {
        val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        runCatching { startActivity(intent) }.onFailure {
            startActivity(Intent(Settings.ACTION_SETTINGS))
        }
    }

    private fun isBatteryOptimizationIgnored(): Boolean {
        val pm = getSystemService(POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    private fun requestAuthorizedScreenCapture() {
        val container = (application as MonitoringApplication).container
        mediaProjectionLauncher.launch(container.projectionPermissionManager.createConsentIntent())
    }

    private fun stopAuthorizedScreenCapture() {
        ScreenCaptureForegroundService.stop(this)
        viewModel.onScreenCaptureStateUpdated(
            active = false,
            message = "Authorized capture stopped; continuing with text-only moderation.",
        )
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            viewModel.refreshPermissionsAndUsage(true)
        }
    }

    private fun hasNotificationPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }
}
