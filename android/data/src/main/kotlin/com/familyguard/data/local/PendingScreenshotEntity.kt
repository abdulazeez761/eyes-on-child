package com.familyguard.data.local

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Persisted metadata for an authorized screenshot cached on-device while the parent backend is offline.
 * The image bytes live in app-private storage at [filePath].
 */
@Entity(
    tableName = "pending_screenshots",
    indices = [
        Index(value = ["created_at_ms"]),
        Index(value = ["expires_at_ms"]),
    ],
)
data class PendingScreenshotEntity(
    @PrimaryKey
    @ColumnInfo(name = "source_event_id")
    val sourceEventId: String,
    @ColumnInfo(name = "authorized_session_id")
    val authorizedSessionId: String,
    @ColumnInfo(name = "file_path")
    val filePath: String,
    @ColumnInfo(name = "content_type")
    val contentType: String,
    @ColumnInfo(name = "width")
    val width: Int,
    @ColumnInfo(name = "height")
    val height: Int,
    @ColumnInfo(name = "sha256")
    val sha256: String,
    @ColumnInfo(name = "package_name")
    val packageName: String,
    @ColumnInfo(name = "app_name")
    val appName: String,
    @ColumnInfo(name = "detected_at_ms")
    val detectedAtMs: Long,
    @ColumnInfo(name = "is_text_linked")
    val isTextLinked: Boolean,
    @ColumnInfo(name = "visual_hint_category")
    val visualHintCategory: String? = null,
    @ColumnInfo(name = "visual_hint_score")
    val visualHintScore: Int? = null,
    @ColumnInfo(name = "visual_hint_label")
    val visualHintLabel: String? = null,
    @ColumnInfo(name = "visual_hint_engine")
    val visualHintEngine: String? = null,
    @ColumnInfo(name = "visual_hint_suspicious")
    val visualHintSuspicious: Boolean = false,
    @ColumnInfo(name = "retry_count")
    val retryCount: Int = 0,
    @ColumnInfo(name = "created_at_ms")
    val createdAtMs: Long,
    @ColumnInfo(name = "expires_at_ms")
    val expiresAtMs: Long,
)
