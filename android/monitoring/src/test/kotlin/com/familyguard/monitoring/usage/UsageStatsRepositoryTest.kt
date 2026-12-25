package com.familyguard.monitoring.usage

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

private class FakeUsageDataSource(
    private val granted: Boolean,
    private val events: List<RawUsageEvent>,
) : UsageStatsDataSource {
    override fun hasPermission() = granted
    override fun queryEvents(startTimeMs: Long, endTimeMs: Long) =
        events.filter { it.timestampMs in startTimeMs..endTimeMs }
    override fun resolveAppName(packageName: String) = when (packageName) {
        "com.google.android.youtube" -> "YouTube"
        "com.instagram.android" -> "Instagram"
        else -> packageName
    }
}

class UsageStatsRepositoryTest {
    private val utc = ZoneId.of("UTC")
    private fun ts(hour: Int, minute: Int): Long =
        LocalDateTime.of(2026, 12, 23, hour, minute).atZone(utc).toInstant().toEpochMilli()

    @Test
    fun `returns empty summary when usage stats permission is unavailable`() = runTest {
        val repo = UsageStatsRepository(
            dataSource = FakeUsageDataSource(granted = false, events = emptyList()),
            selfPackageName = "com.familyguard.child",
            zoneIdProvider = { utc },
        )

        val summary = repo.getDailyUsageSummary(nowMillis = ts(18, 0))
        assertFalse(summary.permissionGranted)
        assertEquals(0L, summary.totalDurationMs)
        assertTrue(summary.apps.isEmpty())
    }

    @Test
    fun `calculates session durations, flags unusually long sessions, and ignores self`() = runTest {
        val events = listOf(
            // Self app must be ignored
            RawUsageEvent("com.familyguard.child", RawUsageEventType.ACTIVITY_RESUMED, ts(9, 0)),
            RawUsageEvent("com.familyguard.child", RawUsageEventType.ACTIVITY_PAUSED, ts(9, 10)),
            // YouTube: 75 minutes -> unusually long (> 60m default)
            RawUsageEvent("com.google.android.youtube", RawUsageEventType.ACTIVITY_RESUMED, ts(10, 0)),
            RawUsageEvent("com.google.android.youtube", RawUsageEventType.ACTIVITY_PAUSED, ts(11, 15)),
            // Instagram: 20 minutes
            RawUsageEvent("com.instagram.android", RawUsageEventType.ACTIVITY_RESUMED, ts(12, 0)),
            RawUsageEvent("com.instagram.android", RawUsageEventType.ACTIVITY_PAUSED, ts(12, 20)),
        )

        val repo = UsageStatsRepository(
            dataSource = FakeUsageDataSource(granted = true, events = events),
            selfPackageName = "com.familyguard.child",
            zoneIdProvider = { utc },
        )

        val summary = repo.getDailyUsageSummary(nowMillis = ts(18, 0))
        assertTrue(summary.permissionGranted)
        assertEquals("2026-12-23", summary.usageDate)
        assertEquals(2, summary.apps.size)
        assertEquals(95L * 60_000L, summary.totalDurationMs)
        assertEquals("YouTube", summary.apps[0].appName)
        assertTrue(summary.apps[0].isUnusuallyLong)
        assertEquals(1, summary.unusuallyLongSessions.size)
        assertEquals("Instagram", summary.apps[1].appName)
        assertFalse(summary.apps[1].isUnusuallyLong)
    }
}
