package com.familyguard.domain.model

/**
 * Result of uploading an explicitly authorized, compressed screenshot to the backend.
 */
data class UploadedScreenshot(
    val mediaRef: String,
    val contentType: String,
    val sizeBytes: Int,
    val width: Int,
    val height: Int,
    val sha256: String,
    val authorizedSessionId: String,
    val expiresAtIso: String,
)

/**
 * Metadata for an authorized screenshot cached locally while the parent's backend is offline.
 */
data class PendingScreenshot(
    val sourceEventId: String,
    val authorizedSessionId: String,
    val contentType: String,
    val width: Int,
    val height: Int,
    val sha256: String,
    val packageName: String,
    val appName: String,
    val detectedAtMs: Long,
    val isTextLinked: Boolean,
    val visualHintCategory: String? = null,
    val visualHintScore: Int? = null,
    val visualHintLabel: String? = null,
    val visualHintEngine: String? = null,
    val visualHintSuspicious: Boolean = false,
)

data class PendingScreenshotSyncResult(
    val uploaded: Int,
    val dropped: Int,
    val failedRetryable: Boolean,
    val errorMessage: String? = null,
)

class ScreenshotUploadException(
    val retryable: Boolean,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)
