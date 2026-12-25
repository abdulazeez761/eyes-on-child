package com.familyguard.workers

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.familyguard.data.remote.HeartbeatRequestDto
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.domain.repository.IUsageStatsRepository
import com.familyguard.monitoring.content.AccessibilityStatus
import java.io.IOException

/**
 * Sends periodic device health & permission snapshots to POST /api/v1/devices/heartbeat.
 */
class HeartbeatWorker(
    appContext: Context,
    params: WorkerParameters,
    private val tokenStore: ITokenStore,
    private val usageStatsRepository: IUsageStatsRepository,
    private val apiProvider: (String) -> MonitoringApiService,
    private val appVersion: String,
    private val isMediaProjectionActive: () -> Boolean = { false },
    private val eventRepository: IEventRepository? = null,
    private val pendingScreenshotRepository: IPendingScreenshotRepository? = null,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val creds = tokenStore.getCredentials() ?: return Result.success()
        val (batteryPercent, isCharging) = readBatteryState()
        val notificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                applicationContext,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }

        val api = apiProvider(creds.serverBaseUrl)
        return try {
            val response = api.sendHeartbeat(
                HeartbeatRequestDto(
                    appVersion = appVersion,
                    androidVersion = Build.VERSION.SDK_INT,
                    batteryPercent = batteryPercent,
                    isCharging = isCharging,
                    networkType = readNetworkType(),
                    lastSyncAt = tokenStore.getLastSyncAtIso(),
                    monitoringActive = true,
                    permissions = mapOf(
                        "usage_stats" to usageStatsRepository.hasUsageStatsPermission(),
                        "notifications" to notificationsGranted,
                        "accessibility" to AccessibilityStatus.isContentServiceEnabled(applicationContext),
                        "media_projection" to isMediaProjectionActive(),
                    ),
                ),
            )
            if (response.isSuccessful) {
                val hasCachedEvents = (eventRepository?.pendingCount() ?: 0) > 0
                val hasCachedScreenshots = (pendingScreenshotRepository?.pendingCount() ?: 0) > 0
                if (hasCachedEvents || hasCachedScreenshots) {
                    Log.i(TAG, "Backend reachable with cached content; triggering immediate sync")
                    WorkScheduler.enqueueImmediateSync(applicationContext)
                }
                Result.success()
            } else if (response.code() >= 500 || response.code() == 429) {
                Result.retry()
            } else {
                Log.w(TAG, "Heartbeat rejected with HTTP ${response.code()}")
                Result.success()
            }
        } catch (io: IOException) {
            Log.w(TAG, "Heartbeat network failure: ${io.message}")
            Result.retry()
        }
    }

    private fun readBatteryState(): Pair<Int?, Boolean?> {
        val intent = applicationContext.registerReceiver(
            null,
            IntentFilter(Intent.ACTION_BATTERY_CHANGED),
        ) ?: return null to null
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val pct = if (level >= 0 && scale > 0) (level * 100) / scale else null
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val charging =
            status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
        return pct to charging
    }

    private fun readNetworkType(): String {
        val cm = applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return "UNKNOWN"
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return "NONE"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "WIFI"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "CELLULAR"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ETHERNET"
            else -> "OTHER"
        }
    }

    companion object {
        private const val TAG = "HeartbeatWorker"
    }
}
