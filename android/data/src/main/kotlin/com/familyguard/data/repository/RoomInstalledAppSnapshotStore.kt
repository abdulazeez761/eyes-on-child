package com.familyguard.data.repository

import com.familyguard.data.local.InstalledAppDao
import com.familyguard.data.local.InstalledAppEntity
import com.familyguard.domain.model.InstalledAppInfo
import com.familyguard.domain.repository.IInstalledAppSnapshotStore

class RoomInstalledAppSnapshotStore(
    private val dao: InstalledAppDao,
) : IInstalledAppSnapshotStore {
    override suspend fun getAll(): List<InstalledAppInfo> = dao.getAll().map { it.toDomain() }

    override suspend fun get(packageName: String): InstalledAppInfo? = dao.get(packageName)?.toDomain()

    override suspend fun upsert(info: InstalledAppInfo) = dao.upsert(info.toEntity())

    override suspend fun delete(packageName: String) = dao.delete(packageName)

    override suspend fun replaceAll(apps: List<InstalledAppInfo>) = dao.replaceAll(apps.map { it.toEntity() })

    override suspend fun clear() = dao.clear()

    private fun InstalledAppEntity.toDomain() = InstalledAppInfo(
        packageName = packageName,
        appName = appName,
        versionName = versionName,
        versionCode = versionCode,
        firstInstallTime = firstInstallTime,
        lastUpdateTime = lastUpdateTime,
        isSystem = isSystem,
    )

    private fun InstalledAppInfo.toEntity() = InstalledAppEntity(
        packageName = packageName,
        appName = appName,
        versionName = versionName,
        versionCode = versionCode,
        firstInstallTime = firstInstallTime,
        lastUpdateTime = lastUpdateTime,
        isSystem = isSystem,
    )
}
