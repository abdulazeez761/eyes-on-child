package com.familyguard.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction

@Dao
abstract class InstalledAppDao {
    @Query("SELECT * FROM installed_app_snapshot")
    abstract suspend fun getAll(): List<InstalledAppEntity>

    @Query("SELECT * FROM installed_app_snapshot WHERE package_name = :packageName LIMIT 1")
    abstract suspend fun get(packageName: String): InstalledAppEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun upsert(entity: InstalledAppEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun upsertAll(entities: List<InstalledAppEntity>)

    @Query("DELETE FROM installed_app_snapshot WHERE package_name = :packageName")
    abstract suspend fun delete(packageName: String)

    @Query("DELETE FROM installed_app_snapshot")
    abstract suspend fun clear()

    @Transaction
    open suspend fun replaceAll(entities: List<InstalledAppEntity>) {
        clear()
        upsertAll(entities)
    }
}
