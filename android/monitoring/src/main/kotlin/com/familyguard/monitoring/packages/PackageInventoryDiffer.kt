package com.familyguard.monitoring.packages

import com.familyguard.domain.model.InstalledAppInfo

/**
 * Pure diff between the last known inventory snapshot and the current device inventory.
 */
object PackageInventoryDiffer {
    sealed class Change {
        data class Installed(val app: InstalledAppInfo) : Change()
        data class Updated(val previous: InstalledAppInfo, val current: InstalledAppInfo) : Change()
        data class Removed(val previous: InstalledAppInfo) : Change()
    }

    fun diff(previous: List<InstalledAppInfo>, current: List<InstalledAppInfo>): List<Change> {
        val previousByPkg = previous.associateBy { it.packageName }
        val currentByPkg = current.associateBy { it.packageName }
        val changes = mutableListOf<Change>()

        for ((pkg, now) in currentByPkg) {
            val before = previousByPkg[pkg]
            when {
                before == null -> changes.add(Change.Installed(now))
                // A different first-install time means the app was removed and installed again.
                before.firstInstallTime != now.firstInstallTime -> changes.add(Change.Installed(now))
                before.versionCode != now.versionCode || now.lastUpdateTime > before.lastUpdateTime ->
                    changes.add(Change.Updated(before, now))
            }
        }
        for ((pkg, before) in previousByPkg) {
            if (pkg !in currentByPkg) changes.add(Change.Removed(before))
        }
        return changes
    }
}
