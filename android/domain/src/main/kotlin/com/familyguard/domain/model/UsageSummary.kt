package com.familyguard.domain.model

import kotlinx.serialization.Serializable

@Serializable
data class AppUsageStat(
    val packageName: String,
    val appName: String,
    val totalDurationMs: Long,
    val sessionCount: Int,
    val longestSessionMs: Long,
    val isUnusuallyLong: Boolean,
)

/**
 * Daily usage summary produced by UsageStatsRepository.
 */
@Serializable
data class UsageSummary(
    val usageDate: String, // YYYY-MM-DD in local timezone
    val timezone: String,
    val windowStartMs: Long,
    val windowEndMs: Long,
    val totalDurationMs: Long,
    val apps: List<AppUsageStat>,
    val unusuallyLongSessions: List<UsageSession>,
    val permissionGranted: Boolean,
)
