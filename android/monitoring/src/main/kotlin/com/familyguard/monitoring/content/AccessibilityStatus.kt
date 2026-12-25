package com.familyguard.monitoring.content

import android.content.ComponentName
import android.content.Context
import android.provider.Settings

object AccessibilityStatus {
    const val CONTENT_SERVICE_CLASS = "com.familyguard.services.ContentAccessibilityService"

    /** True when the user has enabled FamilyGuard's content safety service in Accessibility settings. */
    fun isContentServiceEnabled(context: Context): Boolean {
        val enabled = Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
        val expected = ComponentName(context.packageName, CONTENT_SERVICE_CLASS)
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == expected }
    }
}
