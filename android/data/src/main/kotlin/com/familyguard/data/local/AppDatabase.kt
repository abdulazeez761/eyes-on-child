package com.familyguard.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Database(
    entities = [EventEntity::class, InstalledAppEntity::class],
    version = 2,
    exportSchema = false,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun eventDao(): EventDao
    abstract fun installedAppDao(): InstalledAppDao

    companion object {
        private const val DB_NAME = "familyguard_child.db"

        /** Phase 2: adds the local installed-app inventory snapshot without wiping the offline event queue. */
        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS installed_app_snapshot (
                        package_name TEXT NOT NULL,
                        app_name TEXT NOT NULL,
                        version_name TEXT,
                        version_code INTEGER NOT NULL,
                        first_install_time INTEGER NOT NULL,
                        last_update_time INTEGER NOT NULL,
                        is_system INTEGER NOT NULL,
                        PRIMARY KEY(package_name)
                    )
                    """.trimIndent(),
                )
            }
        }

        @Volatile
        private var instance: AppDatabase? = null

        fun getInstance(context: Context): AppDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    AppDatabase::class.java,
                    DB_NAME,
                )
                    .addMigrations(MIGRATION_1_2)
                    .fallbackToDestructiveMigration()
                    .build()
                    .also { instance = it }
            }
        }
    }
}
