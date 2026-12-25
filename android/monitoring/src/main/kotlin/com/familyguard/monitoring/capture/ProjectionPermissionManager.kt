package com.familyguard.monitoring.capture

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.UUID

data class ProjectionGrant(
    val resultCode: Int,
    val data: Intent,
    val sessionId: String,
)

/**
 * Manages the official Android MediaProjection system authorization flow.
 *
 * Security & API 34/35 guarantees:
 *  - Never silently initiates MediaProjection from AccessibilityService or background work.
 *  - Consent intents are single-use; consuming a grant clears it so a revoked session always
 *    requires a new explicit user consent dialog.
 */
class ProjectionPermissionManager(
    context: Context,
) {
    private val projectionManager =
        context.applicationContext.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager

    @Volatile
    private var pendingGrant: ProjectionGrant? = null

    private val _sessionActive = MutableStateFlow(false)
    val sessionActive: StateFlow<Boolean> = _sessionActive.asStateFlow()

    private val _activeSessionId = MutableStateFlow<String?>(null)
    val activeSessionId: StateFlow<String?> = _activeSessionId.asStateFlow()

    fun createConsentIntent(): Intent =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            projectionManager.createScreenCaptureIntent(
                MediaProjectionConfig.createConfigForDefaultDisplay(),
            )
        } else {
            projectionManager.createScreenCaptureIntent()
        }

    fun onConsentResult(resultCode: Int, data: Intent?): ProjectionGrant? {
        if (resultCode != Activity.RESULT_OK || data == null) {
            pendingGrant = null
            return null
        }
        val grant = ProjectionGrant(
            resultCode = resultCode,
            data = data,
            sessionId = UUID.randomUUID().toString(),
        )
        pendingGrant = grant
        return grant
    }

    /** Consumes the single-use consent grant once the foreground service is running. */
    @Synchronized
    fun consumePendingGrant(): ProjectionGrant? {
        val grant = pendingGrant
        pendingGrant = null
        return grant
    }

    fun markSessionActive(sessionId: String) {
        _activeSessionId.value = sessionId
        _sessionActive.value = true
    }

    fun markSessionStopped() {
        pendingGrant = null
        _activeSessionId.value = null
        _sessionActive.value = false
    }
}
