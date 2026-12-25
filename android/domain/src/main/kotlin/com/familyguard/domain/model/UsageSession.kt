package com.familyguard.domain.model

import kotlinx.serialization.Serializable

/**
 * Represents a reconstructed foreground usage session for a single application.
 */
@Serializable
data class UsageSession(
    val packageName: String,
    val appName: String,
    val startTimeMs: Long,
    val endTimeMs: Long,
    val durationMs: Long,
    val isUnusuallyLong: Boolean,
)
