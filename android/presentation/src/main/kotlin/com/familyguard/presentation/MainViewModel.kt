package com.familyguard.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.familyguard.domain.model.PairingInput
import com.familyguard.domain.model.SyncResult
import com.familyguard.domain.repository.IAuthRepository
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IInstalledAppSnapshotStore
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.domain.repository.IUsageStatsRepository
import com.familyguard.presentation.state.MainUiState
import com.familyguard.presentation.state.OnboardingStep
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class MainViewModel(
    private val tokenStore: ITokenStore,
    private val authRepository: IAuthRepository,
    private val eventRepository: IEventRepository,
    private val usageStatsRepository: IUsageStatsRepository,
    private val installedAppSnapshotStore: IInstalledAppSnapshotStore,
    private val pendingScreenshotRepository: IPendingScreenshotRepository? = null,
    private val accessibilityEnabledProvider: () -> Boolean,
    private val screenCaptureActiveProvider: () -> Boolean = { false },
    private val screenCaptureActiveFlow: Flow<Boolean> = emptyFlow(),
    private val batteryOptimizationIgnoredProvider: () -> Boolean = { false },
    private val accessibilityConnectedProvider: () -> Boolean = { false },
    private val contentDiagnosticsProvider: () -> String = { "" },
    private val onTriggerSync: () -> Unit,
    private val onSyncAllNow: (suspend () -> SyncResult)? = null,
    private val androidVersion: Int,
    private val appVersion: String,
    private val deviceManufacturer: String?,
    private val deviceModel: String?,
) : ViewModel() {

    private val _uiState = MutableStateFlow(computeInitialState())
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            val pendingMediaFlow = pendingScreenshotRepository?.observePendingCount() ?: flowOf(0)
            combine(eventRepository.observePendingCount(), pendingMediaFlow) { events, media ->
                events to media
            }.collect { (events, media) ->
                _uiState.update {
                    it.copy(
                        pendingQueueCount = events + media,
                        pendingEventsCount = events,
                        pendingScreenshotsCount = media,
                        lastSyncAtIso = tokenStore.getLastSyncAtIso(),
                    )
                }
            }
        }
        viewModelScope.launch {
            screenCaptureActiveFlow.collect { active ->
                _uiState.update { it.copy(screenCaptureActive = active) }
            }
        }
    }

    private fun computeInitialState(): MainUiState {
        val creds = tokenStore.getCredentials()
        val disclosed = tokenStore.hasAcknowledgedDisclosure()
        val usageGranted = usageStatsRepository.hasUsageStatsPermission()
        val a11yEnabled = accessibilityEnabledProvider()
        val step = when {
            !disclosed -> OnboardingStep.DISCLOSURE
            creds == null -> OnboardingStep.PAIRING
            !usageGranted -> OnboardingStep.PERMISSIONS
            else -> OnboardingStep.STATUS
        }
        return MainUiState(
            step = step,
            credentials = creds,
            usageStatsGranted = usageGranted,
            accessibilityEnabled = a11yEnabled,
            accessibilityConnected = accessibilityConnectedProvider(),
            contentDiagnostics = contentDiagnosticsProvider(),
            screenCaptureActive = screenCaptureActiveProvider(),
            batteryOptimizationIgnored = batteryOptimizationIgnoredProvider(),
            lastSyncAtIso = tokenStore.getLastSyncAtIso(),
        )
    }

    fun acknowledgeDisclosure() {
        tokenStore.setDisclosureAcknowledged(true)
        val creds = tokenStore.getCredentials()
        _uiState.update {
            it.copy(step = if (creds == null) OnboardingStep.PAIRING else OnboardingStep.PERMISSIONS)
        }
    }

    fun pairDevice(serverUrl: String, pairingCode: String, deviceName: String) {
        if (pairingCode.trim().length < 6) {
            _uiState.update { it.copy(errorMessage = "Enter the 6-character pairing code from the Parent Dashboard.") }
            return
        }
        _uiState.update { it.copy(isPairing = true, errorMessage = null) }
        viewModelScope.launch {
            val result = authRepository.pairDevice(
                PairingInput(
                    serverBaseUrl = serverUrl,
                    pairingCode = pairingCode,
                    deviceName = deviceName.ifBlank { deviceModel ?: "Android Device" },
                    manufacturer = deviceManufacturer,
                    model = deviceModel,
                    androidVersion = androidVersion,
                    appVersion = appVersion,
                ),
            )
            result.onSuccess { creds ->
                onTriggerSync()
                _uiState.update {
                    it.copy(
                        isPairing = false,
                        credentials = creds,
                        step = OnboardingStep.PERMISSIONS,
                        statusMessage = "Device paired successfully.",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isPairing = false,
                        errorMessage = err.message ?: "Could not pair device.",
                    )
                }
            }
        }
    }

    fun refreshPermissionsAndUsage(notificationsGranted: Boolean) {
        val usageGranted = usageStatsRepository.hasUsageStatsPermission()
        val a11yEnabled = accessibilityEnabledProvider()
        val batteryIgnored = batteryOptimizationIgnoredProvider()
        viewModelScope.launch {
            val summary = usageStatsRepository.getDailyUsageSummary()
            val trackedApps = installedAppSnapshotStore.getAll().size
            _uiState.update {
                // Re-read live capture state AFTER async work so a stale pre-startForegroundService()
                // snapshot never overwrites an active MediaProjection session back to OFF.
                it.copy(
                    usageStatsGranted = usageGranted,
                    notificationsGranted = notificationsGranted,
                    accessibilityEnabled = a11yEnabled,
                    accessibilityConnected = accessibilityConnectedProvider(),
                    contentDiagnostics = contentDiagnosticsProvider(),
                    screenCaptureActive = screenCaptureActiveProvider(),
                    batteryOptimizationIgnored = batteryIgnored,
                    trackedAppsCount = trackedApps,
                    todaySummary = summary,
                    lastSyncAtIso = tokenStore.getLastSyncAtIso(),
                )
            }
        }
    }

    fun onScreenCaptureStateUpdated(active: Boolean, message: String? = null) {
        _uiState.update {
            it.copy(
                screenCaptureActive = active,
                statusMessage = message ?: it.statusMessage,
            )
        }
    }

    fun continueToStatus() {
        _uiState.update { it.copy(step = OnboardingStep.STATUS) }
    }

    fun openPermissionsStep() {
        _uiState.update { it.copy(step = OnboardingStep.PERMISSIONS) }
    }

    fun syncNow() {
        _uiState.update { it.copy(isSyncing = true, statusMessage = null, errorMessage = null) }
        viewModelScope.launch {
            val syncRes = if (onSyncAllNow != null) {
                onSyncAllNow.invoke()
            } else {
                pendingScreenshotRepository?.syncPending()
                eventRepository.syncPendingBatch()
            }
            onTriggerSync()
            val summary = usageStatsRepository.getDailyUsageSummary()
            val trackedApps = installedAppSnapshotStore.getAll().size
            _uiState.update {
                it.copy(
                    isSyncing = false,
                    todaySummary = summary,
                    trackedAppsCount = trackedApps,
                    accessibilityEnabled = accessibilityEnabledProvider(),
                    accessibilityConnected = accessibilityConnectedProvider(),
                    contentDiagnostics = contentDiagnosticsProvider(),
                    lastSyncAtIso = tokenStore.getLastSyncAtIso(),
                    statusMessage = if (syncRes.failedRetryable) {
                        "Cached offline (${syncRes.errorMessage ?: "waiting for parent backend"})."
                    } else {
                        "Synced: ${syncRes.accepted} accepted, ${syncRes.duplicate} duplicate."
                    },
                )
            }
        }
    }

    fun unpairDevice() {
        tokenStore.clearAll()
        tokenStore.setDisclosureAcknowledged(true)
        viewModelScope.launch {
            installedAppSnapshotStore.clear()
            pendingScreenshotRepository?.clearAll()
            eventRepository.clearAll()
        }
        _uiState.update {
            it.copy(
                credentials = null,
                trackedAppsCount = 0,
                step = OnboardingStep.PAIRING,
                statusMessage = "Device unpaired locally.",
            )
        }
    }
}
