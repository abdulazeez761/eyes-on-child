package com.familyguard.monitoring.content

/**
 * Remembers hashes of recently reported texts so the same comment or caption is not
 * uploaded again while the user scrolls back and forth.
 * Only hashes are stored, never the text itself.
 */
class EventDeduplicator(
    private val capacity: Int = 500,
    private val ttlMs: Long = 6L * 60L * 60L * 1000L,
) {
    private val seen = object : LinkedHashMap<String, Long>(capacity, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?): Boolean = size > capacity
    }

    /** Returns true if [key] was seen within the TTL; otherwise records it and returns false. */
    @Synchronized
    fun isDuplicate(key: String, nowMs: Long): Boolean {
        val hash = TextHashing.sha256Hex(key)
        val previous = seen[hash]
        if (previous != null && nowMs - previous < ttlMs) return true
        seen[hash] = nowMs
        return false
    }

    @Synchronized
    fun size(): Int = seen.size
}

/**
 * Sliding-window limiter on uploaded content events (protects battery, bandwidth, and AI cost).
 */
class RateLimiter(
    private val maxPerMinute: Int = 3,
    private val maxPerHour: Int = 20,
) {
    private val timestamps = ArrayDeque<Long>()

    @Synchronized
    fun tryAcquire(nowMs: Long): Boolean {
        while (timestamps.isNotEmpty() && nowMs - timestamps.first() >= HOUR_MS) {
            timestamps.removeFirst()
        }
        val lastMinute = timestamps.count { nowMs - it < MINUTE_MS }
        if (lastMinute >= maxPerMinute || timestamps.size >= maxPerHour) return false
        timestamps.addLast(nowMs)
        return true
    }

    companion object {
        private const val MINUTE_MS = 60_000L
        private const val HOUR_MS = 3_600_000L
    }
}
