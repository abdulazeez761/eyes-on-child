package com.familyguard.monitoring.packages

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import com.familyguard.monitoring.MonitoringDependencies
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Receives package lifecycle broadcasts.
 *
 * Android 8.0+ restriction: ACTION_PACKAGE_ADDED / REMOVED / REPLACED are NOT delivered to
 * manifest-declared receivers for apps targeting API 26+. Therefore:
 *  - This receiver is registered at runtime by the Application (delivered while the process is alive).
 *  - It is also declared in the manifest for ACTION_PACKAGE_FULLY_REMOVED, which is on the
 *    implicit-broadcast exemption list.
 *  - PackageInventoryWorker periodically reconciles anything missed in between.
 */
class PackageEventReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val packageName = intent.data?.schemeSpecificPart ?: return
        val deps = context.applicationContext as? MonitoringDependencies ?: return
        val isReplacing = intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)
        val action = intent.action ?: return

        val pending = goAsync()
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val repo = deps.packageEventRepository
                val queued = when (action) {
                    Intent.ACTION_PACKAGE_ADDED ->
                        // Updates also emit ADDED with EXTRA_REPLACING; REPLACED handles those.
                        if (isReplacing) false else repo.onPackageAdded(packageName, isReplacing = false)
                    Intent.ACTION_PACKAGE_REPLACED -> repo.onPackageAdded(packageName, isReplacing = true)
                    Intent.ACTION_PACKAGE_REMOVED,
                    Intent.ACTION_PACKAGE_FULLY_REMOVED,
                    -> repo.onPackageRemoved(packageName, isReplacing)
                    else -> false
                }
                if (queued) deps.requestSync()
            } catch (e: Exception) {
                Log.w(TAG, "Failed to process package event $action for $packageName", e)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private const val TAG = "PackageEventReceiver"

        fun runtimeIntentFilter(): IntentFilter = IntentFilter().apply {
            addAction(Intent.ACTION_PACKAGE_ADDED)
            addAction(Intent.ACTION_PACKAGE_REMOVED)
            addAction(Intent.ACTION_PACKAGE_REPLACED)
            addAction(Intent.ACTION_PACKAGE_FULLY_REMOVED)
            addDataScheme("package")
        }
    }
}
