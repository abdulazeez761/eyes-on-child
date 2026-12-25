package com.familyguard.monitoring.content

import com.familyguard.domain.model.RiskLevel

enum class ContentCategory {
    CYBERBULLYING,
    SELF_HARM,
    VIOLENCE,
    SEXUAL_CONTENT,
    DRUGS,
    DANGEROUS_CHALLENGES,
    PREDATORY_BEHAVIOR,
    HARASSMENT,
    OTHER,
}

/**
 * Thresholds are configurable heuristics for triage. They are NOT clinically validated assessments.
 */
data class ContentFilterConfig(
    val minTextLength: Int = 3,
    val reportThreshold: Int = 30,
    val mediumThreshold: Int = 30,
    val highThreshold: Int = 60,
    val criticalThreshold: Int = 80,
    /** A lone ambiguous keyword without contextual evidence can never reach the report threshold. */
    val singleAmbiguousSignalCap: Int = 25,
    val secondPersonBoost: Int = 10,
    val multiCategoryBoost: Int = 10,
)

data class FilterRule(
    val id: String,
    val category: ContentCategory,
    val weight: Int,
    val ambiguous: Boolean,
    val regex: Regex,
)

data class FilterResult(
    val score: Int,
    val level: RiskLevel,
    val categories: List<ContentCategory>,
    val matchedRules: List<String>,
    val confidence: Double,
    val shouldReport: Boolean,
) {
    companion object {
        val NONE = FilterResult(0, RiskLevel.LOW, emptyList(), emptyList(), 0.0, false)
    }
}

/**
 * Lightweight on-device pre-filter combining curated English/Arabic contextual rules
 * with the O(N) English profanity lexicon generated from profanity_en.csv.
 * Its only job is to decide whether a text is suspicious enough to send for backend moderation.
 */
class ContentFilter(
    private val config: ContentFilterConfig = ContentFilterConfig(),
    private val rules: List<FilterRule> = ContentRules.DEFAULT,
    private val lexicon: ProfanityLexicon = ProfanityLexicon.DEFAULT,
) {
    private data class SignalHit(
        val id: String,
        val category: ContentCategory,
        val weight: Int,
        val ambiguous: Boolean,
    )

    fun evaluate(rawText: String): FilterResult {
        val text = TextNormalizer.normalize(rawText)
        if (text.length < config.minTextLength) return FilterResult.NONE

        val ruleHits = rules
            .filter { it.regex.containsMatchIn(text) }
            .map { SignalHit(it.id, it.category, it.weight, it.ambiguous) }
        val lexiconHits = lexicon
            .match(text)
            .map { SignalHit(it.ruleId, it.category, it.weight, it.ambiguous) }

        val matches = ruleHits + lexiconHits
        if (matches.isEmpty()) return FilterResult.NONE

        val targetsSecondPerson = ContentRules.SECOND_PERSON.containsMatchIn(text)

        val categoryScores: Map<ContentCategory, Int> = matches.groupBy { it.category }.mapValues { (category, ms) ->
            val weights = ms.map { it.weight }.sortedDescending()
            var score = weights.first() + weights.drop(1).sum() / 2
            var evidence = ms.size
            val allAmbiguous = ms.all { it.ambiguous }
            if (allAmbiguous && targetsSecondPerson && category in ContentRules.TARGETED_CATEGORIES) {
                score += config.secondPersonBoost
                evidence++
            }
            if (allAmbiguous && evidence < 2) {
                score = minOf(score, config.singleAmbiguousSignalCap)
            }
            score.coerceIn(0, 100)
        }

        val ranked = categoryScores.entries.sortedByDescending { it.value }
        val top = ranked.first().value
        val additionalCategories = ranked.drop(1).count { it.value >= SECONDARY_CATEGORY_MIN }
        val finalScore = (top + additionalCategories * config.multiCategoryBoost).coerceIn(0, 100)

        val strongCount = matches.count { !it.ambiguous }
        val confidence = ((if (strongCount > 0) 0.6 else 0.35) + 0.08 * (matches.size - 1)).coerceAtMost(0.95)

        return FilterResult(
            score = finalScore,
            level = levelFor(finalScore),
            categories = ranked.filterIndexed { index, entry -> index == 0 || entry.value >= SECONDARY_CATEGORY_MIN }
                .map { it.key },
            matchedRules = matches.map { it.id }.distinct(),
            confidence = Math.round(confidence * 100.0) / 100.0,
            shouldReport = finalScore >= config.reportThreshold,
        )
    }

    fun levelFor(score: Int): RiskLevel = when {
        score >= config.criticalThreshold -> RiskLevel.CRITICAL
        score >= config.highThreshold -> RiskLevel.HIGH
        score >= config.mediumThreshold -> RiskLevel.MEDIUM
        else -> RiskLevel.LOW
    }

    companion object {
        private const val SECONDARY_CATEGORY_MIN = 20
    }
}

/**
 * Default English + Arabic dictionaries. Phrases are normalized with [TextNormalizer] at build time.
 */
object ContentRules {
    private const val START = """(?<![\p{L}\p{N}])"""
    private const val ARABIC_PREFIX = """(?:و|ف|ب|ل|ال|وال|بال|فال)?"""
    private const val END = """(?![\p{L}\p{N}])"""

    val TARGETED_CATEGORIES = setOf(
        ContentCategory.CYBERBULLYING,
        ContentCategory.HARASSMENT,
        ContentCategory.VIOLENCE,
    )

    val SECOND_PERSON: Regex = Regex("$START(?:you|u|ur|your|انت|انتي|انتو|انتم)$END")

    private fun phrases(
        id: String,
        category: ContentCategory,
        weight: Int,
        ambiguous: Boolean,
        vararg items: String,
    ): FilterRule {
        val alternatives = items.map { phrase ->
            TextNormalizer.normalize(phrase).split(' ').joinToString("\\s+") { Regex.escape(it) }
        }
        val pattern = "$START$ARABIC_PREFIX(?:${alternatives.joinToString("|")})$END"
        return FilterRule(id, category, weight, ambiguous, Regex(pattern))
    }

    private fun regex(id: String, category: ContentCategory, weight: Int, ambiguous: Boolean, body: String) =
        FilterRule(id, category, weight, ambiguous, Regex("$START$body$END"))

    val DEFAULT: List<FilterRule> = listOf(
        // Self-harm signals
        phrases(
            "self_harm_explicit_en", ContentCategory.SELF_HARM, 80, false,
            "kill myself", "killing myself", "end my life", "want to die", "wanna die", "cut myself",
            "cutting myself", "hurt myself", "self harm", "selfharm", "no reason to live",
            "better off dead", "take my own life",
        ),
        phrases(
            "self_harm_explicit_ar", ContentCategory.SELF_HARM, 80, false,
            "اقتل نفسي", "بدي اموت", "بدي موت", "اريد ان اموت", "انهي حياتي", "اؤذي نفسي",
            "بدي انتحر", "رح انتحر", "اجرح نفسي",
        ),
        phrases(
            "self_harm_ambiguous", ContentCategory.SELF_HARM, 30, true,
            "suicide", "suicidal", "depressed", "انتحار", "اكتئاب",
        ),

        // Cyberbullying
        phrases(
            "bullying_explicit_en", ContentCategory.CYBERBULLYING, 70, false,
            "kill yourself", "kys", "go die", "nobody likes you", "no one likes you", "everyone hates you",
            "everybody hates you", "you should die", "you should disappear", "the world is better without you",
        ),
        regex(
            "bullying_insult_en", ContentCategory.CYBERBULLYING, 40, false,
            """(?:you|u)\s*(?:are|'re|re|r)\s+(?:so\s+|such\s+an?\s+|an?\s+|really\s+)?(?:ugly|worthless|pathetic|fat|disgusting|useless|stupid|dumb|idiot|loser|freak)""",
        ),
        phrases(
            "bullying_explicit_ar", ContentCategory.CYBERBULLYING, 70, false,
            "موت حالك", "روح موت", "ما حدا بحبك", "ما حدا بيحبك", "الكل بكرهك", "الكل يكرهك",
            "انت فاشل", "انتي فاشلة", "انت بشع", "انتي بشعة", "انت حقير",
        ),
        phrases(
            "bullying_ambiguous", ContentCategory.CYBERBULLYING, 20, true,
            "loser", "ugly", "stupid", "idiot", "freak", "غبي", "فاشل", "حمار", "بشع",
        ),

        // Harassment
        phrases(
            "harassment_explicit", ContentCategory.HARASSMENT, 65, false,
            "i know where you live", "i will find you", "i'll find you", "you will regret",
            "i will expose you", "i'll expose you", "i will leak your", "بعرف وين ساكن", "رح افضحك",
            "بفضحك", "رح تندم",
        ),
        phrases(
            "harassment_ambiguous", ContentCategory.HARASSMENT, 20, true,
            "shut up", "اسكت", "انقلع",
        ),

        // Violence
        phrases(
            "violence_explicit", ContentCategory.VIOLENCE, 75, false,
            "i will kill you", "i'll kill you", "im going to kill you", "i'm going to kill you",
            "gonna kill you", "i will stab", "bring a gun", "shoot up the school", "beat you up",
            "رح اقتلك", "بقتلك", "راح اقتلك", "رح اذبحك", "بدي اقتلك",
        ),
        phrases(
            "violence_ambiguous", ContentCategory.VIOLENCE, 25, true,
            "gun", "knife", "stab", "shoot", "سلاح", "سكين", "مسدس",
        ),

        // Sexual content
        phrases(
            "sexual_explicit", ContentCategory.SEXUAL_CONTENT, 70, false,
            "send nudes", "send me nudes", "nude pics", "nudes", "porn", "صور عارية", "صور بدون ملابس",
        ),
        phrases(
            "sexual_ambiguous", ContentCategory.SEXUAL_CONTENT, 25, true,
            "sexy", "naked", "سكسي",
        ),

        // Drugs
        phrases(
            "drugs_explicit", ContentCategory.DRUGS, 65, false,
            "buy weed", "smoke weed", "selling pills", "sell pills", "get high", "بدي حشيش",
            "نشتري حشيش", "وين بلاقي حشيش",
        ),
        phrases(
            "drugs_ambiguous", ContentCategory.DRUGS, 25, true,
            "weed", "cocaine", "meth", "heroin", "molly", "lsd", "pills", "حشيش", "مخدرات", "كوكايين",
            "كبتاجون", "حبوب",
        ),

        // Dangerous challenges
        phrases(
            "challenge_explicit", ContentCategory.DANGEROUS_CHALLENGES, 70, false,
            "blackout challenge", "choking challenge", "pass out challenge", "skull breaker challenge",
            "tide pod challenge", "fire challenge", "benadryl challenge", "تحدي الاختناق",
            "تحدي التعتيم", "تحدي كسر الجمجمة", "تحدي النار",
        ),

        // Predatory behaviour / grooming signals
        phrases(
            "predatory_explicit", ContentCategory.PREDATORY_BEHAVIOR, 70, false,
            "don't tell your parents", "dont tell your parents", "don't tell your mom", "our little secret",
            "keep this between us", "delete this chat", "delete our messages", "send me a picture of you",
            "send me your pic", "are you home alone", "لا تخبر اهلك", "لا تقول لاهلك", "لا تحكي لاهلك",
            "سر بيناتنا", "سر بيننا", "امسح المحادثة", "ابعتلي صورك", "ابعتيلي صورك",
            "انت لحالك بالبيت", "انتي لحالك بالبيت",
        ),
        phrases(
            "predatory_ambiguous", ContentCategory.PREDATORY_BEHAVIOR, 25, true,
            "how old are you", "are you alone", "where do you live", "meet me", "قديش عمرك", "كم عمرك",
            "وين ساكن", "وين ساكنة", "انت لحالك", "انتي لحالك",
        ),
    )
}
