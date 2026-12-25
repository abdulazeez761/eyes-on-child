package com.familyguard.domain.repository

import com.familyguard.domain.model.UploadedScreenshot

interface IScreenshotUploader {
    suspend fun uploadScreenshot(
        sourceEventId: String,
        authorizedSessionId: String,
        imageBytes: ByteArray,
        contentType: String,
        width: Int,
        height: Int,
        sha256: String,
    ): Result<UploadedScreenshot>
}
