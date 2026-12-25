package com.familyguard.monitoring.content

import java.security.MessageDigest
import java.util.Locale

/**
 * Normalizes English and Arabic text so that dictionary rules match common spelling variants.
 */
object TextNormalizer {
    private val arabicDiacritics = Regex("[\\u064B-\\u065F\\u0670\\u0640]")
    private val repeatedChars = Regex("(.)\\1{2,}")
    private val whitespace = Regex("\\s+")

    fun normalize(input: String): String {
        var s = input.lowercase(Locale.ROOT)
        s = s.replace('\u2019', '\'').replace('\u2018', '\'').replace('\u02BC', '\'')
        s = arabicDiacritics.replace(s, "")
        s = s.replace('أ', 'ا')
            .replace('إ', 'ا')
            .replace('آ', 'ا')
            .replace('ٱ', 'ا')
            .replace('ة', 'ه')
            .replace('ى', 'ي')
            .replace('ؤ', 'و')
            .replace('ئ', 'ي')
        // "loooser" -> "loser", "diiie" -> "die"; doubled letters such as "kill" are preserved.
        s = repeatedChars.replace(s, "\$1")
        s = whitespace.replace(s, " ").trim()
        return s
    }
}

object TextHashing {
    fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }
}
