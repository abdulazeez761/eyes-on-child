package com.familyguard.workers

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.SourceApp
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.domain.repository.IUsageStatsRepository
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/**
 * Periodically collects daily app usage via UsageStatsManager and enqueues
 * Unified Event Schema v1.0.0 events into the offline Room queue.
 */
class UsageStatsWorker(
    appContext: Context,
    params: WorkerParameters,
    private val usageStatsRepository: IUsageStatsRepository,
    private val eventRepository: IEventRepository,
    private val tokenStore: ITokenStore,
    private val appVersion: String,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val creds = tokenStore.getCredentials() ?: return Result.success()
        val nowMs = System.currentTimeMillis()
        val nowIso = Instant.ofEpochMilli(nowMs).toString()
        val granted = usageStatsRepository.hasUsageStatsPermission()

        // Emit PERMISSION_STATUS_CHANGED only when state transitions
        val previous = tokenStore.getLastUsageStatsPermissionState()
        if (previous != granted) {
            eventRepository.enqueue(
                EventEnvelope(
                    eventId = UUID.randomUUID().toString(),
                    deviceId = creds.deviceId,
                    childProfileId = creds.childProfileId,
                    eventType = EventType.PERMISSION_STATUS_CHANGED,
                    timestamp = nowIso,
                    payload = buildJsonObject {
                        put("permission_name", "PACKAGE_USAGE_STATS")
                        put("status", if (granted) "GRANTED" else "DENIED")
                        put(
                            "previous_status",
                            when (previous) {
                                true -> "GRANTED"
                                false -> "DENIED"
                                null -> "UNKNOWN"
                            },
                        )
                        put("checked_at", nowIso)
                    },
                    metadata = EventMetadata(
                        appVersion = appVersion,
                        androidVersion = Build.VERSION.SDK_INT,
                        timezone = ZoneId.systemDefault().id,
                    ),
                ),
            )
            tokenStore.setLastUsageStatsPermissionState(granted)
        }

        if (!granted) {
            Log.i(TAG, "UsageStats permission not granted; skipping usage aggregation")
            WorkScheduler.enqueueImmediateSync(applicationContext)
            return Result.success()
        }

        val summary = usageStatsRepository.getDailyUsageSummary(nowMillis = nowMs)
        val windowStartIso = Instant.ofEpochMilli(summary.windowStartMs).toString()
        val windowEndIso = Instant.ofEpochMilli(summary.windowEndMs).toString()

        summary.apps.forEach { stat ->
            // Deterministic UUID per device+date+package prevents duplicate uploads across runs
            val deterministicId = UUID.nameUUIDFromBytes(
                "${creds.deviceId}:${summary.usageDate}:${stat.packageName}:${stat.totalDurationMs / 60_000L}"
                    .toByteArray(Charsets.UTF_8),
            ).toString()

            eventRepository.enqueue(
                EventEnvelope(
                    eventId = deterministicId,
                    deviceId = creds.deviceId,
                    childProfileId = creds.childProfileId,
                    eventType = EventType.APP_USAGE,
                    timestamp = nowIso,
                    sourceApp = SourceApp(
                        packageName = stat.packageName,
                        appName = stat.appName,
                    ),
                    payload = buildJsonObject {
                        put("usage_date", summary.usageDate)
                        put("window_start", windowStartIso)
                        put("window_end", windowEndIso)
                        put("total_duration_ms", stat.totalDurationMs)
                        put("session_count", stat.sessionCount)
                        put("longest_session_ms", stat.longestSessionMs)
                        put("is_unusually_long", stat.isUnusuallyLong)
                        put("timezone", summary.timezone)
                    },
                    metadata = EventMetadata(
                        appVersion = appVersion,
                        androidVersion = Build.VERSION.SDK_INT,
                        timezone = summary.timezone,
                    ),
                ),
            )
        }

        WorkScheduler.enqueueImmediateSync(applicationContext)
        return Result.success()
    }

    companion object {
        private const val TAG = "UsageStatsWorker"
    }
}
