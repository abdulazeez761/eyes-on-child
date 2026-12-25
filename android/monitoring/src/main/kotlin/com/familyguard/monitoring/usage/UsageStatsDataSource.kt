package com.familyguard.monitoring.usage

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process

interface UsageStatsDataSource {
    fun hasPermission(): Boolean
    fun queryEvents(startTimeMs: Long, endTimeMs: Long): List<RawUsageEvent>
    fun resolveAppName(packageName: String): String
}

class AndroidUsageStatsDataSource(
    context: Context,
) : UsageStatsDataSource {
    private val appContext = context.applicationContext
    private val usageStatsManager =
        appContext.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
    private val appOpsManager =
        appContext.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
    private val packageManager: PackageManager = appContext.packageManager
    private val appNameCache = mutableMapOf<String, String>()

    override fun hasPermission(): Boolean {
        val ops = appOpsManager ?: return false
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ops.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                appContext.packageName,
            )
        } else {
            @Suppress("DEPRECATION")
            ops.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                appContext.packageName,
            )
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    override fun queryEvents(startTimeMs: Long, endTimeMs: Long): List<RawUsageEvent> {
        val manager = usageStatsManager ?: return emptyList()
        if (!hasPermission() || endTimeMs <= startTimeMs) return emptyList()

        val result = mutableListOf<RawUsageEvent>()
        val usageEvents = runCatching {
            manager.queryEvents(startTimeMs, endTimeMs)
        }.getOrNull() ?: return emptyList()

        val event = UsageEvents.Event()
        while (usageEvents.hasNextEvent()) {
            usageEvents.getNextEvent(event)
            val pkg = event.packageName ?: continue
            val mappedType = when (event.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> RawUsageEventType.ACTIVITY_RESUMED
                UsageEvents.Event.ACTIVITY_PAUSED -> RawUsageEventType.ACTIVITY_PAUSED
                else -> continue
            }
            result.add(RawUsageEvent(pkg, mappedType, event.timeStamp))
        }
        return result
    }

    override fun resolveAppName(packageName: String): String {
        return appNameCache.getOrPut(packageName) {
            runCatching {
                val info = packageManager.getApplicationInfo(packageName, 0)
                packageManager.getApplicationLabel(info).toString()
            }.getOrDefault(packageName)
        }
    }
}
