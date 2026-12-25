package com.familyguard.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface EventDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnore(entity: EventEntity): Long

    @Query(
        """
        SELECT * FROM event_queue
        WHERE expires_at_ms > :nowMs
        ORDER BY created_at_ms ASC
        LIMIT :limit
        """,
    )
    suspend fun getPendingBatch(limit: Int, nowMs: Long): List<EventEntity>

    @Query("SELECT COUNT(*) FROM event_queue")
    suspend fun countAll(): Int

    @Query("SELECT COUNT(*) FROM event_queue")
    fun observeCount(): Flow<Int>

    @Query("SELECT * FROM event_queue WHERE event_id = :eventId LIMIT 1")
    suspend fun getById(eventId: String): EventEntity?

    @Query("UPDATE event_queue SET envelope_json = :envelopeJson WHERE event_id = :eventId")
    suspend fun updateEnvelopeJson(eventId: String, envelopeJson: String): Int

    @Query("DELETE FROM event_queue")
    suspend fun deleteAll(): Int

    @Query("DELETE FROM event_queue WHERE event_id IN (:eventIds)")
    suspend fun deleteByIds(eventIds: List<String>): Int

    @Query("UPDATE event_queue SET status = :status, retry_count = retry_count + 1 WHERE event_id IN (:eventIds)")
    suspend fun markRetry(eventIds: List<String>, status: String = EventEntity.STATUS_RETRY)

    @Query("DELETE FROM event_queue WHERE expires_at_ms <= :nowMs")
    suspend fun deleteExpired(nowMs: Long): Int

    @Query(
        """
        DELETE FROM event_queue
        WHERE event_id IN (
            SELECT event_id FROM event_queue
            ORDER BY created_at_ms ASC
            LIMIT :excessCount
        )
        """,
    )
    suspend fun trimOldest(excessCount: Int): Int
}
