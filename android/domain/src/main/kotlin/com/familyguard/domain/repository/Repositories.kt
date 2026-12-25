package com.familyguard.domain.repository

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.SyncResult
import kotlinx.coroutines.flow.Flow

interface IEventRepository {
    suspend fun enqueue(event: EventEnvelope, ttlMillis: Long = DEFAULT_TTL_MILLIS): Boolean
    suspend fun pendingCount(): Int
    fun observePendingCount(): Flow<Int>
    suspend fun syncPendingBatch(batchSize: Int = 50): SyncResult
    suspend fun pruneExpired()
    suspend fun attachScreenshotRef(eventId: String, mediaRef: String): Boolean = false
    suspend fun clearAll() {}

    companion object {
        const val DEFAULT_TTL_MILLIS: Long = 7L * 24L * 60L * 60L * 1000L // 7 days
        const val MAX_QUEUE_SIZE: Int = 1000
    }
}

interface IPendingScreenshotRepository {
    suspend fun enqueue(
        screenshot: com.familyguard.domain.model.PendingScreenshot,
        imageBytes: ByteArray,
        ttlMillis: Long = DEFAULT_TTL_MILLIS,
    ): Boolean

    suspend fun pendingCount(): Int
    fun observePendingCount(): Flow<Int>
    suspend fun syncPending(batchSize: Int = 10): com.familyguard.domain.model.PendingScreenshotSyncResult
    suspend fun pruneExpired()
    suspend fun clearAll() {}

    companion object {
        const val DEFAULT_TTL_MILLIS: Long = 48L * 60L * 60L * 1000L // 48 hours
        const val MAX_CACHED_SCREENSHOTS: Int = 50
    }
}

interface IUsageStatsRepository {
    fun hasUsageStatsPermission(): Boolean
    suspend fun getDailyUsageSummary(
        nowMillis: Long = System.currentTimeMillis(),
        longSessionThresholdMs: Long = DEFAULT_LONG_SESSION_THRESHOLD_MS,
    ): com.familyguard.domain.model.UsageSummary

    companion object {
        const val DEFAULT_LONG_SESSION_THRESHOLD_MS: Long = 60L * 60L * 1000L // 60 minutes
    }
}

interface ITokenStore {
    fun getCredentials(): com.familyguard.domain.model.PairedDeviceCredentials?
    fun saveCredentials(credentials: com.familyguard.domain.model.PairedDeviceCredentials)
    fun updateTokens(accessToken: String, refreshToken: String)
    fun getLastSyncAtIso(): String?
    fun setLastSyncAtIso(iso: String)
    fun hasAcknowledgedDisclosure(): Boolean
    fun setDisclosureAcknowledged(acknowledged: Boolean)
    fun getLastUsageStatsPermissionState(): Boolean?
    fun setLastUsageStatsPermissionState(granted: Boolean)
    fun getLastAccessibilityPermissionState(): Boolean? = null
    fun setLastAccessibilityPermissionState(granted: Boolean) {}
    fun clearAll()
}

interface IAuthRepository {
    suspend fun pairDevice(
        input: com.familyguard.domain.model.PairingInput,
    ): Result<com.familyguard.domain.model.PairedDeviceCredentials>
}
