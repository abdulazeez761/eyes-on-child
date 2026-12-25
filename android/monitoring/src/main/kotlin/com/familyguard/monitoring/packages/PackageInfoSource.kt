package com.familyguard.monitoring.packages

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import com.familyguard.domain.model.InstalledAppInfo

interface PackageInfoSource {
    /** User-relevant apps: user-installed apps and updated system apps (e.g. preinstalled YouTube). */
    fun listTrackedPackages(): List<InstalledAppInfo>

    /** Returns info only when the package exists AND is user-relevant. */
    fun getTrackedPackage(packageName: String): InstalledAppInfo?

    /** True if the package exists on the device at all (including factory system apps). */
    fun isPackagePresent(packageName: String): Boolean
}

/**
 * Reads installed packages through PackageManager.
 *
 * Android 11+ package visibility: without QUERY_ALL_PACKAGES only a filtered set of packages is visible.
 * The app is distributed outside Google Play, declares QUERY_ALL_PACKAGES, and discloses this in onboarding.
 */
class AndroidPackageInfoSource(
    context: Context,
) : PackageInfoSource {
    private val packageManager: PackageManager = context.applicationContext.packageManager

    override fun listTrackedPackages(): List<InstalledAppInfo> {
        val packages: List<PackageInfo> = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getInstalledPackages(PackageManager.PackageInfoFlags.of(0L))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getInstalledPackages(0)
            }
        }.getOrDefault(emptyList())
        return packages.mapNotNull { it.toTrackedInfo() }
    }

    override fun getTrackedPackage(packageName: String): InstalledAppInfo? =
        loadPackageInfo(packageName)?.toTrackedInfo()

    override fun isPackagePresent(packageName: String): Boolean = loadPackageInfo(packageName) != null

    private fun loadPackageInfo(packageName: String): PackageInfo? = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            packageManager.getPackageInfo(packageName, 0)
        }
    } catch (_: PackageManager.NameNotFoundException) {
        null
    }

    private fun PackageInfo.toTrackedInfo(): InstalledAppInfo? {
        val appInfo: ApplicationInfo = applicationInfo ?: return null
        val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
        val isUpdatedSystem = (appInfo.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0
        if (isSystem && !isUpdatedSystem) return null

        val label = runCatching { packageManager.getApplicationLabel(appInfo).toString() }
            .getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: packageName
        return InstalledAppInfo(
            packageName = packageName,
            appName = label.take(255),
            versionName = versionName,
            versionCode = PackageInfoCompat.getLongVersionCode(this),
            firstInstallTime = firstInstallTime,
            lastUpdateTime = lastUpdateTime,
            isSystem = isSystem,
        )
    }
}
