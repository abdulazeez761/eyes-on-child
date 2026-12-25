package com.familyguard.data.local

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Persisted offline event queue row in Room.
 * Uses event_id as PrimaryKey so duplicate inserts are silently ignored (idempotency).
 */
@Entity(
    tableName = "event_queue",
    indices = [
        Index(value = ["status", "created_at_ms"]),
        Index(value = ["expires_at_ms"]),
    ],
)
data class EventEntity(
    @PrimaryKey
    @ColumnInfo(name = "event_id")
    val eventId: String,
    @ColumnInfo(name = "event_type")
    val eventType: String,
    @ColumnInfo(name = "envelope_json")
    val envelopeJson: String,
    @ColumnInfo(name = "status")
    val status: String = STATUS_PENDING,
    @ColumnInfo(name = "retry_count")
    val retryCount: Int = 0,
    @ColumnInfo(name = "created_at_ms")
    val createdAtMs: Long,
    @ColumnInfo(name = "expires_at_ms")
    val expiresAtMs: Long,
) {
    companion object {
        const val STATUS_PENDING = "PENDING"
        const val STATUS_RETRY = "RETRY"
    }
}
