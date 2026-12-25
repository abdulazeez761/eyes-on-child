package com.familyguard.monitoring.usage

enum class RawUsageEventType {
    ACTIVITY_RESUMED,
    ACTIVITY_PAUSED,
    OTHER,
}

/**
 * Platform-agnostic representation of Android's UsageEvents.Event for deterministic testing.
 */
data class RawUsageEvent(
    val packageName: String,
    val type: RawUsageEventType,
    val timestampMs: Long,
)
