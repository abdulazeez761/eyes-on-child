package com.familyguard.domain.model

import kotlinx.serialization.Serializable

@Serializable
data class PairedDeviceCredentials(
    val serverBaseUrl: String,
    val deviceId: String,
    val childProfileId: String,
    val deviceName: String,
    val accessToken: String,
    val refreshToken: String,
)

data class PairingInput(
    val serverBaseUrl: String,
    val pairingCode: String,
    val deviceName: String,
    val manufacturer: String?,
    val model: String?,
    val androidVersion: Int,
    val appVersion: String,
)

data class PermissionStatusSnapshot(
    val usageStatsGranted: Boolean,
    val notificationsGranted: Boolean,
    val accessibilityEnabled: Boolean = false,
    val mediaProjectionAuthorized: Boolean = false,
) {
    fun toMap(): Map<String, Boolean> = mapOf(
        "usage_stats" to usageStatsGranted,
        "notifications" to notificationsGranted,
        "accessibility" to accessibilityEnabled,
        "media_projection" to mediaProjectionAuthorized,
    )
}

data class HeartbeatData(
    val appVersion: String,
    val androidVersion: Int,
    val batteryPercent: Int?,
    val isCharging: Boolean?,
    val networkType: String?,
    val lastSyncAtIso: String?,
    val monitoringActive: Boolean,
    val permissions: PermissionStatusSnapshot,
)

data class SyncResult(
    val accepted: Int,
    val duplicate: Int,
    val rejected: Int,
    val failedRetryable: Boolean = false,
    val errorMessage: String? = null,
)
