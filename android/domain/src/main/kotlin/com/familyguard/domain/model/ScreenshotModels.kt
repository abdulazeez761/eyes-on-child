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
