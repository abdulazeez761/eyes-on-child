package com.familyguard.monitoring.usage

import com.familyguard.domain.model.UsageSummary
import com.familyguard.domain.repository.IUsageStatsRepository
import java.time.Instant
import java.time.ZoneId

/**
 * Provides daily app usage statistics via UsageStatsManager.
 *
 * NOTE: UsageStatsManager supplies aggregated/buffered events and is NOT a guaranteed
 * real-time lifecycle stream. Results are computed periodically via WorkManager.
 */
class UsageStatsRepository(
    private val dataSource: UsageStatsDataSource,
    private val selfPackageName: String,
    private val zoneIdProvider: () -> ZoneId = { ZoneId.systemDefault() },
) : IUsageStatsRepository {

    private val calculator = UsageSessionCalculator(
        appNameResolver = { dataSource.resolveAppName(it) },
        ignoredPackages = setOf(selfPackageName),
    )

    override fun hasUsageStatsPermission(): Boolean = dataSource.hasPermission()

    override suspend fun getDailyUsageSummary(
        nowMillis: Long,
        longSessionThresholdMs: Long,
    ): UsageSummary {
        val zoneId = zoneIdProvider()
        val granted = dataSource.hasPermission()
        if (!granted) {
            return calculator.buildDailySummary(
                events = emptyList(),
                nowMillis = nowMillis,
                zoneId = zoneId,
                longSessionThresholdMs = longSessionThresholdMs,
                permissionGranted = false,
            )
        }

        val localDate = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        // Look back 15 minutes before midnight to capture sessions active across midnight
        val windowStartMs = localDate.atStartOfDay(zoneId).toInstant().toEpochMilli() - LOOKBACK_MS
        val rawEvents = dataSource.queryEvents(windowStartMs, nowMillis)

        return calculator.buildDailySummary(
            events = rawEvents,
            nowMillis = nowMillis,
            zoneId = zoneId,
            longSessionThresholdMs = longSessionThresholdMs,
            permissionGranted = true,
        )
    }

    companion object {
        private const val LOOKBACK_MS = 15L * 60L * 1000L
    }
}
