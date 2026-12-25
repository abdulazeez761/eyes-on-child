package com.familyguard.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Database(
    entities = [EventEntity::class, InstalledAppEntity::class, PendingScreenshotEntity::class],
    version = 3,
    exportSchema = false,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun eventDao(): EventDao
    abstract fun installedAppDao(): InstalledAppDao
    abstract fun pendingScreenshotDao(): PendingScreenshotDao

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

        /** Offline cache: adds persistent pending_screenshots queue when parent backend is offline. */
        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS pending_screenshots (
                        source_event_id TEXT NOT NULL,
                        authorized_session_id TEXT NOT NULL,
                        file_path TEXT NOT NULL,
                        content_type TEXT NOT NULL,
                        width INTEGER NOT NULL,
                        height INTEGER NOT NULL,
                        sha256 TEXT NOT NULL,
                        package_name TEXT NOT NULL,
                        app_name TEXT NOT NULL,
                        detected_at_ms INTEGER NOT NULL,
                        is_text_linked INTEGER NOT NULL,
                        visual_hint_category TEXT,
                        visual_hint_score INTEGER,
                        visual_hint_label TEXT,
                        visual_hint_engine TEXT,
                        visual_hint_suspicious INTEGER NOT NULL,
                        retry_count INTEGER NOT NULL,
                        created_at_ms INTEGER NOT NULL,
                        expires_at_ms INTEGER NOT NULL,
                        PRIMARY KEY(source_event_id)
                    )
                    """.trimIndent(),
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_pending_screenshots_created_at_ms ON pending_screenshots(created_at_ms)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_pending_screenshots_expires_at_ms ON pending_screenshots(expires_at_ms)")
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
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3)
                    .fallbackToDestructiveMigration()
                    .build()
                    .also { instance = it }
            }
        }
    }
}
