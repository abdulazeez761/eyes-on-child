package com.familyguard.monitoring.content

/**
 * Configuration for accessibility-based content screening.
 * All limits exist to bound CPU, battery, and the amount of text ever held in memory.
 */
data class ContentMonitoringConfig(
    val targetPackages: Set<String> = DEFAULT_TARGET_PACKAGES,
    /** Quiet period after the last accessibility event before the screen is read. */
    val debounceMs: Long = 250L,
    /** Minimum time between two screen reads for the same app. */
    val minExtractionIntervalMs: Long = 800L,
    val maxNodesPerWindow: Int = 400,
    val maxTreeDepth: Int = 30,
    val maxCollectedTexts: Int = 150,
    val minExtractLength: Int = 3,
    val maxTextLength: Int = 1_000,
    val maxExcerptLength: Int = 500,
    val maxDetectionsPerWindow: Int = 3,
    /**
     * Best-effort view-ID fragments for private messaging surfaces (e.g. Instagram Direct threads).
     * When any node matches, the whole window is skipped: private messages are out of scope by design.
     */
    val privateSurfaceIdPatterns: List<String> = DEFAULT_PRIVATE_SURFACE_ID_PATTERNS,
    /** Suspicious excerpts expire from the offline queue if they cannot be uploaded in time. */
    val sensitiveEventTtlMs: Long = 48L * 60L * 60L * 1000L,
) {
    fun appNameFor(packageName: String): String = APP_NAMES[packageName] ?: packageName

    companion object {
        const val INSTAGRAM = "com.instagram.android"
        const val FACEBOOK = "com.facebook.katana"
        const val YOUTUBE = "com.google.android.youtube"

        val DEFAULT_TARGET_PACKAGES: Set<String> = setOf(INSTAGRAM, FACEBOOK, YOUTUBE)

        val APP_NAMES: Map<String, String> = mapOf(
            INSTAGRAM to "Instagram",
            FACEBOOK to "Facebook",
            YOUTUBE to "YouTube",
        )

        val DEFAULT_PRIVATE_SURFACE_ID_PATTERNS: List<String> = listOf(
            "direct_thread",
            "thread_composer",
            "message_list",
            "row_thread",
        )
    }
}
