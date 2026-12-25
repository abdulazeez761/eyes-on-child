package com.familyguard.data.local

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "installed_app_snapshot")
data class InstalledAppEntity(
    @PrimaryKey
    @ColumnInfo(name = "package_name")
    val packageName: String,
    @ColumnInfo(name = "app_name")
    val appName: String,
    @ColumnInfo(name = "version_name")
    val versionName: String?,
    @ColumnInfo(name = "version_code")
    val versionCode: Long,
    @ColumnInfo(name = "first_install_time")
    val firstInstallTime: Long,
    @ColumnInfo(name = "last_update_time")
    val lastUpdateTime: Long,
    @ColumnInfo(name = "is_system")
    val isSystem: Boolean,
)
