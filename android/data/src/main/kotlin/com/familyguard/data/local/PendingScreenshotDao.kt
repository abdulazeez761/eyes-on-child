package com.familyguard.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface PendingScreenshotDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnore(entity: PendingScreenshotEntity): Long

    @Query(
        """
        SELECT * FROM pending_screenshots
        WHERE expires_at_ms > :nowMs
        ORDER BY created_at_ms ASC
        LIMIT :limit
        """,
    )
    suspend fun getPendingBatch(limit: Int, nowMs: Long): List<PendingScreenshotEntity>

    @Query("SELECT * FROM pending_screenshots WHERE expires_at_ms <= :nowMs")
    suspend fun getExpired(nowMs: Long): List<PendingScreenshotEntity>

    @Query("SELECT * FROM pending_screenshots ORDER BY created_at_ms ASC LIMIT :count")
    suspend fun getOldest(count: Int): List<PendingScreenshotEntity>

    @Query("SELECT COUNT(*) FROM pending_screenshots")
    suspend fun countAll(): Int

    @Query("SELECT COUNT(*) FROM pending_screenshots")
    fun observeCount(): Flow<Int>

    @Query("SELECT * FROM pending_screenshots")
    suspend fun getAll(): List<PendingScreenshotEntity>

    @Query("DELETE FROM pending_screenshots")
    suspend fun deleteAll(): Int

    @Query("DELETE FROM pending_screenshots WHERE source_event_id = :sourceEventId")
    suspend fun deleteById(sourceEventId: String): Int

    @Query("DELETE FROM pending_screenshots WHERE source_event_id IN (:ids)")
    suspend fun deleteByIds(ids: List<String>): Int

    @Query("UPDATE pending_screenshots SET retry_count = retry_count + 1 WHERE source_event_id = :sourceEventId")
    suspend fun markRetry(sourceEventId: String)
}
