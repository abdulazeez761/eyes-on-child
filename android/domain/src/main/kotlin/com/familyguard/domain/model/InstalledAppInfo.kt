package com.familyguard.domain.model

/**
 * Minimal metadata about an installed, user-relevant application.
 * Used for local inventory snapshots and APP_INSTALLED / APP_UNINSTALLED events.
 */
data class InstalledAppInfo(
    val packageName: String,
    val appName: String,
    val versionName: String?,
    val versionCode: Long,
    val firstInstallTime: Long,
    val lastUpdateTime: Long,
    val isSystem: Boolean,
)
