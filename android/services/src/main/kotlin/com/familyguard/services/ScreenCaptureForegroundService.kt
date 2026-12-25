package com.familyguard.services

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.familyguard.monitoring.MonitoringDependencies

/**
 * User-visible foreground service required by Android 10–15 to hold an explicitly authorized
 * MediaProjection session. Never started silently or from AccessibilityService.
 *
 * Displays a persistent notification explaining that on-demand safety screenshot capture is active,
 * with a one-tap "Stop" action so the device user stays in full control.
 */
class ScreenCaptureForegroundService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val deps = applicationContext as? MonitoringDependencies
        if (deps == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_STOP) {
            deps.screenCaptureManager.stopSession()
            deps.onScreenCaptureStateChanged(false)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val grant = deps.projectionPermissionManager.consumePendingGrant()
        if (grant == null) {
            Log.w(TAG, "No pending MediaProjection consent grant; refusing to start service")
            stopSelf()
            return START_NOT_STICKY
        }

        ensureNotificationChannel()
        val notification = buildNotification()

        // Android 14+ requires calling startForeground with FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        // BEFORE acquiring the MediaProjection instance.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val started = deps.screenCaptureManager.startSession(grant) {
            deps.onScreenCaptureStateChanged(false)
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
            stopSelf()
        }
        if (!started) {
            deps.onScreenCaptureStateChanged(false)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        deps.onScreenCaptureStateChanged(true)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        val deps = applicationContext as? MonitoringDependencies
        deps?.screenCaptureManager?.stopSession()
        deps?.onScreenCaptureStateChanged(false)
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "Authorized Safety Capture",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Visible while user-authorized on-demand screenshot capture is active."
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun buildNotification(): Notification {
        val stopIntent = Intent(this, ScreenCaptureForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            1001,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("FamilyGuard Safety Capture Active")
            .setContentText("Captures a single frame only when suspicious content is flagged.")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Capture", stopPending)
            .build()
    }

    companion object {
        private const val TAG = "ScreenCaptureFgs"
        private const val CHANNEL_ID = "fg_media_projection_channel"
        private const val NOTIFICATION_ID = 4201
        const val ACTION_START = "com.familyguard.action.START_AUTHORIZED_CAPTURE"
        const val ACTION_STOP = "com.familyguard.action.STOP_AUTHORIZED_CAPTURE"

        fun start(context: Context) {
            val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
                action = ACTION_START
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }
    }
}
