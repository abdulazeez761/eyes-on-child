package com.familyguard.domain.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Serializable
enum class EventType {
    APP_USAGE,
    APP_INSTALLED,
    APP_UNINSTALLED,
    TEXT_DETECTED,
    MODERATION_ALERT,
    SCREENSHOT_CAPTURED,
    DEVICE_HEARTBEAT,
    PERMISSION_STATUS_CHANGED,
    DEVICE_STATUS_CHANGED,
}

@Serializable
enum class RiskLevel {
    LOW,
    MEDIUM,
    HIGH,
    CRITICAL,
}

@Serializable
data class SourceApp(
    @SerialName("package_name") val packageName: String,
    @SerialName("app_name") val appName: String,
)

@Serializable
data class RiskAssessment(
    val score: Int,
    val level: RiskLevel,
    val categories: List<String> = emptyList(),
)

@Serializable
data class EventMetadata(
    @SerialName("app_version") val appVersion: String,
    @SerialName("android_version") val androidVersion: Int,
    val timezone: String? = null,
)

/**
 * Unified Event Schema v1.0.0 shared across Android modules and Backend API.
 */
@Serializable
data class EventEnvelope(
    @SerialName("event_id") val eventId: String,
    @SerialName("schema_version") val schemaVersion: String = SCHEMA_VERSION,
    @SerialName("device_id") val deviceId: String,
    @SerialName("child_profile_id") val childProfileId: String,
    @SerialName("event_type") val eventType: EventType,
    val timestamp: String,
    @SerialName("source_app") val sourceApp: SourceApp? = null,
    val payload: JsonObject,
    val risk: RiskAssessment? = null,
    val metadata: EventMetadata,
) {
    companion object {
        const val SCHEMA_VERSION = "1.0.0"
    }
}
