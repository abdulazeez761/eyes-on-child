package com.familyguard.data.repository

import android.util.Base64
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.data.remote.ScreenshotUploadRequestDto
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IScreenshotUploader
import com.familyguard.domain.repository.ITokenStore

class ScreenshotUploaderImpl(
    private val tokenStore: ITokenStore,
    private val apiProvider: (String) -> MonitoringApiService,
) : IScreenshotUploader {
    override suspend fun uploadScreenshot(
        sourceEventId: String,
        authorizedSessionId: String,
        imageBytes: ByteArray,
        contentType: String,
        width: Int,
        height: Int,
        sha256: String,
    ): Result<UploadedScreenshot> {
        val creds = tokenStore.getCredentials()
            ?: return Result.failure(IllegalStateException("Device not paired"))
        return try {
            val api = apiProvider(creds.serverBaseUrl)
            val response = api.uploadScreenshot(
                ScreenshotUploadRequestDto(
                    sourceEventId = sourceEventId,
                    authorizedSessionId = authorizedSessionId,
                    contentType = contentType,
                    imageBase64 = Base64.encodeToString(imageBytes, Base64.NO_WRAP),
                    width = width,
                    height = height,
                    sha256 = sha256,
                ),
            )
            if (!response.isSuccessful || response.body() == null) {
                return Result.failure(IllegalStateException("Screenshot upload failed (HTTP ${response.code()})"))
            }
            val body = response.body()!!
            Result.success(
                UploadedScreenshot(
                    mediaRef = body.mediaRef,
                    contentType = body.contentType,
                    sizeBytes = body.sizeBytes,
                    width = body.width,
                    height = body.height,
                    sha256 = body.sha256,
                    authorizedSessionId = body.authorizedSessionId,
                    expiresAtIso = body.expiresAt,
                ),
            )
        } catch (ex: Exception) {
            Result.failure(ex)
        }
    }
}
