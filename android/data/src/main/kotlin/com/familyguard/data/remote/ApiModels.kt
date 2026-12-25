package com.familyguard.data.remote

import com.familyguard.domain.model.EventEnvelope
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class PairDeviceRequestDto(
    @SerialName("pairing_code") val pairingCode: String,
    @SerialName("device_name") val deviceName: String,
    val manufacturer: String? = null,
    val model: String? = null,
    @SerialName("android_version") val androidVersion: Int,
    @SerialName("app_version") val appVersion: String,
)

@Serializable
data class PairedDeviceDto(
    val id: String,
    @SerialName("child_profile_id") val childProfileId: String,
    @SerialName("device_name") val deviceName: String,
)

@Serializable
data class PairDeviceResponseDto(
    val device: PairedDeviceDto,
    @SerialName("access_token") val accessToken: String,
    @SerialName("refresh_token") val refreshToken: String,
)

@Serializable
data class RefreshTokenRequestDto(
    @SerialName("refresh_token") val refreshToken: String,
)

@Serializable
data class RefreshTokenResponseDto(
    @SerialName("access_token") val accessToken: String,
    @SerialName("refresh_token") val refreshToken: String,
)

@Serializable
data class BatchEventsRequestDto(
    @SerialName("device_id") val deviceId: String,
    val events: List<EventEnvelope>,
)

@Serializable
data class BatchEventResultItemDto(
    @SerialName("event_id") val eventId: String? = null,
    val status: String,
    val error: String? = null,
)

@Serializable
data class BatchSummaryDto(
    val accepted: Int,
    val duplicate: Int,
    val rejected: Int,
)

@Serializable
data class BatchEventsResponseDto(
    @SerialName("device_id") val deviceId: String,
    val summary: BatchSummaryDto,
    val results: List<BatchEventResultItemDto>,
)

@Serializable
data class HeartbeatRequestDto(
    @SerialName("app_version") val appVersion: String,
    @SerialName("android_version") val androidVersion: Int,
    @SerialName("battery_percent") val batteryPercent: Int? = null,
    @SerialName("is_charging") val isCharging: Boolean? = null,
    @SerialName("network_type") val networkType: String? = null,
    @SerialName("last_sync_at") val lastSyncAt: String? = null,
    @SerialName("monitoring_active") val monitoringActive: Boolean = true,
    val permissions: Map<String, Boolean> = emptyMap(),
)

@Serializable
data class HeartbeatResponseDto(
    val status: String,
    @SerialName("device_id") val deviceId: String,
    @SerialName("connectivity_status") val connectivityStatus: String,
    @SerialName("received_at") val receivedAt: String,
)

@Serializable
data class ScreenshotUploadRequestDto(
    @SerialName("source_event_id") val sourceEventId: String,
    @SerialName("authorized_session_id") val authorizedSessionId: String,
    @SerialName("content_type") val contentType: String,
    @SerialName("image_base64") val imageBase64: String,
    val width: Int,
    val height: Int,
    val sha256: String,
)

@Serializable
data class ScreenshotUploadResponseDto(
    @SerialName("media_ref") val mediaRef: String,
    @SerialName("content_type") val contentType: String,
    @SerialName("size_bytes") val sizeBytes: Int,
    val width: Int,
    val height: Int,
    val sha256: String,
    @SerialName("authorized_session_id") val authorizedSessionId: String,
    @SerialName("expires_at") val expiresAt: String,
)
