package com.familyguard.monitoring.usage

import com.familyguard.domain.model.AppUsageStat
import com.familyguard.domain.model.UsageSession
import com.familyguard.domain.model.UsageSummary
import java.time.Instant
import java.time.ZoneId

/**
 * Reconstructs foreground sessions and daily summaries from UsageStatsManager events.
 * Handles missing PAUSED events, timezone/midnight boundaries, and unusually long sessions.
 */
class UsageSessionCalculator(
    private val appNameResolver: (String) -> String,
    private val ignoredPackages: Set<String> = emptySet(),
) {
    fun buildDailySummary(
        events: List<RawUsageEvent>,
        nowMillis: Long,
        zoneId: ZoneId,
        longSessionThresholdMs: Long,
        permissionGranted: Boolean,
    ): UsageSummary {
        val localDate = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        val windowStartMs = localDate.atStartOfDay(zoneId).toInstant().toEpochMilli()
        val windowEndMs = nowMillis.coerceAtLeast(windowStartMs)

        if (!permissionGranted || events.isEmpty()) {
            return UsageSummary(
                usageDate = localDate.toString(),
                timezone = zoneId.id,
                windowStartMs = windowStartMs,
                windowEndMs = windowEndMs,
                totalDurationMs = 0L,
                apps = emptyList(),
                unusuallyLongSessions = emptyList(),
                permissionGranted = permissionGranted,
            )
        }

        val sorted = events
            .filter { it.packageName.isNotBlank() && it.packageName !in ignoredPackages }
            .sortedBy { it.timestampMs }

        val activeStarts = mutableMapOf<String, Long>()
        val sessions = mutableListOf<UsageSession>()

        for (event in sorted) {
            when (event.type) {
                RawUsageEventType.ACTIVITY_RESUMED -> {
                    activeStarts.putIfAbsent(event.packageName, event.timestampMs.coerceAtLeast(windowStartMs))
                }
                RawUsageEventType.ACTIVITY_PAUSED -> {
                    val start = activeStarts.remove(event.packageName) ?: continue
                    val clampedStart = start.coerceIn(windowStartMs, windowEndMs)
                    val clampedEnd = event.timestampMs.coerceIn(clampedStart, windowEndMs)
                    val duration = clampedEnd - clampedStart
                    if (duration >= MIN_SESSION_DURATION_MS) {
                        sessions.add(
                            UsageSession(
                                packageName = event.packageName,
                                appName = appNameResolver(event.packageName),
                                startTimeMs = clampedStart,
                                endTimeMs = clampedEnd,
                                durationMs = duration,
                                isUnusuallyLong = duration >= longSessionThresholdMs,
                            ),
                        )
                    }
                }
                RawUsageEventType.OTHER -> Unit
            }
        }

        // Close any still-foreground sessions at windowEndMs (e.g., user currently in app or reboot)
        for ((pkg, start) in activeStarts) {
            val clampedStart = start.coerceIn(windowStartMs, windowEndMs)
            val duration = windowEndMs - clampedStart
            if (duration >= MIN_SESSION_DURATION_MS) {
                sessions.add(
                    UsageSession(
                        packageName = pkg,
                        appName = appNameResolver(pkg),
                        startTimeMs = clampedStart,
                        endTimeMs = windowEndMs,
                        durationMs = duration,
                        isUnusuallyLong = duration >= longSessionThresholdMs,
                    ),
                )
            }
        }

        val stats = sessions.groupBy { it.packageName }.map { (pkg, pkgSessions) ->
            val total = pkgSessions.sumOf { it.durationMs }
            val longest = pkgSessions.maxOfOrNull { it.durationMs } ?: 0L
            AppUsageStat(
                packageName = pkg,
                appName = appNameResolver(pkg),
                totalDurationMs = total,
                sessionCount = pkgSessions.size,
                longestSessionMs = longest,
                isUnusuallyLong = pkgSessions.any { it.isUnusuallyLong },
            )
        }.sortedByDescending { it.totalDurationMs }

        return UsageSummary(
            usageDate = localDate.toString(),
            timezone = zoneId.id,
            windowStartMs = windowStartMs,
            windowEndMs = windowEndMs,
            totalDurationMs = stats.sumOf { it.totalDurationMs },
            apps = stats,
            unusuallyLongSessions = sessions.filter { it.isUnusuallyLong }
                .sortedByDescending { it.durationMs },
            permissionGranted = true,
        )
    }

    companion object {
        const val MIN_SESSION_DURATION_MS = 1_000L
    }
}
