package com.familyguard.domain.repository

import com.familyguard.domain.model.InstalledAppInfo

/**
 * Local snapshot of the last known installed-app inventory.
 * Used to deduplicate broadcast events and to reconcile changes missed while the app process was not running.
 */
interface IInstalledAppSnapshotStore {
    suspend fun getAll(): List<InstalledAppInfo>
    suspend fun get(packageName: String): InstalledAppInfo?
    suspend fun upsert(info: InstalledAppInfo)
    suspend fun delete(packageName: String)
    suspend fun replaceAll(apps: List<InstalledAppInfo>)
    suspend fun clear()
}
