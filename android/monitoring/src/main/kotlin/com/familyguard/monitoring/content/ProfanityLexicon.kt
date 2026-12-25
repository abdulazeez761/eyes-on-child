package com.familyguard.monitoring.content

import java.io.BufferedReader
import java.io.InputStreamReader

data class LexiconEntry(
    val term: String,
    val category: ContentCategory,
    val weight: Int,
    val ambiguous: Boolean,
    val tier: String,
)

data class LexiconMatch(
    val ruleId: String,
    val category: ContentCategory,
    val weight: Int,
    val ambiguous: Boolean,
)

/**
 * Fast O(N) 1..4-gram lexicon matcher backed by profanity_en.tsv (generated from profanity_en.csv).
 * Avoids regex backtracking and keeps memory footprint small (~50 KB).
 */
class ProfanityLexicon(
    private val entries: Map<String, LexiconEntry>,
    private val maxNgram: Int = 4,
) {
    val size: Int get() = entries.size

    fun match(normalizedText: String): List<LexiconMatch> {
        if (entries.isEmpty() || normalizedText.length < 3) return emptyList()
        val tokens = TOKEN_REGEX.findAll(normalizedText).map { it.value }.toList()
        if (tokens.isEmpty()) return emptyList()

        val matchedTerms = HashSet<String>()
        val results = mutableListOf<LexiconMatch>()
        val sb = StringBuilder()

        for (i in tokens.indices) {
            sb.setLength(0)
            val limit = minOf(maxNgram, tokens.size - i)
            for (len in 1..limit) {
                if (len > 1) sb.append(' ')
                sb.append(tokens[i + len - 1])
                val candidate = sb.toString()
                val entry = entries[candidate]
                if (entry != null && matchedTerms.add(candidate)) {
                    results.add(
                        LexiconMatch(
                            ruleId = "lexicon_en_${entry.tier}_${entry.category.name.lowercase()}",
                            category = entry.category,
                            weight = entry.weight,
                            ambiguous = entry.ambiguous,
                        ),
                    )
                }
            }
        }
        return results
    }

    companion object {
        private const val DEFAULT_RESOURCE = "lexicons/profanity_en.tsv"
        private val TOKEN_REGEX = Regex("[a-z0-9']+")

        val EMPTY = ProfanityLexicon(emptyMap())

        val DEFAULT: ProfanityLexicon by lazy { loadFromResource(DEFAULT_RESOURCE) }

        fun loadFromResource(resourcePath: String): ProfanityLexicon {
            val stream = ProfanityLexicon::class.java.classLoader?.getResourceAsStream(resourcePath)
                ?: return EMPTY
            val map = HashMap<String, LexiconEntry>(2048)
            var maxWords = 1
            stream.use { input ->
                BufferedReader(InputStreamReader(input, Charsets.UTF_8)).useLines { lines ->
                    lines.forEach { rawLine ->
                        val line = rawLine.trim()
                        if (line.isEmpty() || line.startsWith("#")) return@forEach
                        val parts = line.split('\t')
                        if (parts.size < 5) return@forEach
                        val term = parts[0]
                        val category = runCatching { ContentCategory.valueOf(parts[1]) }
                            .getOrDefault(ContentCategory.OTHER)
                        val weight = parts[2].toIntOrNull() ?: return@forEach
                        val ambiguous = parts[3] == "1"
                        val tier = parts[4]
                        val wordCount = term.count { it == ' ' } + 1
                        if (wordCount > maxWords) maxWords = wordCount
                        map[term] = LexiconEntry(term, category, weight, ambiguous, tier)
                    }
                }
            }
            return ProfanityLexicon(map, maxNgram = maxWords.coerceIn(1, 4))
        }
    }
}
