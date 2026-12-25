package com.familyguard.monitoring.content

import com.familyguard.domain.model.RiskLevel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeNode(
    override val text: CharSequence? = null,
    override val contentDescription: CharSequence? = null,
    override val isPassword: Boolean = false,
    override val isEditable: Boolean = false,
    override val isVisibleToUser: Boolean = true,
    override val viewIdResourceName: String? = null,
    override val packageName: CharSequence? = ContentMonitoringConfig.INSTAGRAM,
    private val children: List<FakeNode> = emptyList(),
) : NodeView {
    override val childCount: Int get() = children.size
    override fun child(index: Int): NodeView? = children.getOrNull(index)
}

class ContentMonitoringTest {
    @Test
    fun `ContentFilter flags English and Arabic risks while avoiding single ambiguous false positives`() {
        val filter = ContentFilter()

        // Benign text -> LOW, not reported
        val benign = filter.evaluate("Looking forward to soccer practice after school today!")
        assertFalse(benign.shouldReport)
        assertEquals(RiskLevel.LOW, benign.level)

        // Lone ambiguous keyword without contextual evidence -> capped below report threshold (30)
        val singleAmbiguous = filter.evaluate("that movie was kinda stupid honestly")
        assertFalse(singleAmbiguous.shouldReport)
        assertTrue(singleAmbiguous.score < 30)

        // Targeted English cyberbullying -> reported
        val bullying = filter.evaluate("nobody likes you, go die right now")
        assertTrue(bullying.shouldReport)
        assertTrue(bullying.score >= 60)
        assertTrue(ContentCategory.CYBERBULLYING in bullying.categories)

        // Arabic self-harm signal -> CRITICAL
        val selfHarmAr = filter.evaluate("ما عاد اتحمل بدي انتحر اليوم")
        assertTrue(selfHarmAr.shouldReport)
        assertEquals(RiskLevel.CRITICAL, selfHarmAr.level)
        assertTrue(ContentCategory.SELF_HARM in selfHarmAr.categories)

        // Arabic predatory grooming signal -> HIGH
        val predatoryAr = filter.evaluate("لا تخبر أهلك ابعتلي صورك خليها سر بيناتنا")
        assertTrue(predatoryAr.shouldReport)
        assertTrue(ContentCategory.PREDATORY_BEHAVIOR in predatoryAr.categories)

        // Short explicit search terms (3-7 chars, e.g. Instagram/YouTube search bar) ARE caught
        val shortExplicit = filter.evaluate("nudes")
        assertTrue(shortExplicit.shouldReport)
        assertTrue(ContentCategory.SEXUAL_CONTENT in shortExplicit.categories)

        // Short benign search terms are NOT flagged
        assertFalse(filter.evaluate("cats").shouldReport)
    }

    @Test
    fun `ProfanityLexicon loads profanity_en dataset and applies severity tiers cleanly`() {
        val lexicon = ProfanityLexicon.DEFAULT
        assertTrue("Expected >1500 entries loaded from profanity_en.tsv", lexicon.size > 1500)

        // Custom mini-lexicon tests exact Mild (ambiguous) vs Severe (explicit) scoring behavior
        val mini = ProfanityLexicon(
            mapOf(
                "mildterm" to LexiconEntry("mildterm", ContentCategory.CYBERBULLYING, 20, true, "mild"),
                "severeterm" to LexiconEntry("severeterm", ContentCategory.HARASSMENT, 65, false, "severe"),
            ),
        )
        val filter = ContentFilter(rules = emptyList(), lexicon = mini)

        val benign = filter.evaluate("we played football at the park today")
        assertFalse(benign.shouldReport)

        // Single mild entry without targeting -> capped below report threshold (30)
        val mildAlone = filter.evaluate("that game was really mildterm today")
        assertFalse(mildAlone.shouldReport)
        assertTrue(mildAlone.score < 30)

        // Mild entry targeted at second person -> boosted to report threshold
        val mildTargeted = filter.evaluate("you are such a mildterm person")
        assertTrue(mildTargeted.shouldReport)

        // Severe entry -> reported immediately as HIGH
        val severe = filter.evaluate("this message contains severeterm inside")
        assertTrue(severe.shouldReport)
        assertEquals(RiskLevel.HIGH, severe.level)
        assertTrue(ContentCategory.HARASSMENT in severe.categories)
    }

    @Test
    fun `TextExtractor skips password screens, private DM surfaces, and UI chrome`() {
        val extractor = TextExtractor()

        // Password screen skipped completely
        val loginRoot = FakeNode(
            children = listOf(
                FakeNode(text = "Username"),
                FakeNode(text = "secret123", isPassword = true),
            ),
        )
        val loginRes = extractor.extract(loginRoot)
        assertEquals(SkipReason.PASSWORD_FIELD_PRESENT, loginRes.skipReason)
        assertTrue(loginRes.texts.isEmpty())

        // Instagram Direct thread skipped completely
        val dmRoot = FakeNode(
            children = listOf(
                FakeNode(viewIdResourceName = "com.instagram.android:id/direct_thread_recycler"),
                FakeNode(text = "Private chat message"),
            ),
        )
        val dmRes = extractor.extract(dmRoot)
        assertEquals(SkipReason.PRIVATE_SURFACE, dmRes.skipReason)
        assertTrue(dmRes.texts.isEmpty())

        // Public feed extracts visible text & contentDescription while skipping UI chrome
        val feedRoot = FakeNode(
            children = listOf(
                FakeNode(text = "Like"),
                FakeNode(text = "Share"),
                FakeNode(text = "123"),
                FakeNode(text = "Check out this video caption"),
                FakeNode(contentDescription = "Comment by user: everyone hates you"),
            ),
        )
        val feedRes = extractor.extract(feedRoot)
        assertNull(feedRes.skipReason)
        assertEquals(2, feedRes.texts.size)
        assertTrue(feedRes.texts.any { it.contains("everyone hates you") })
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `AccessibilityEventProcessor filters target packages, debounces, deduplicates, and rate limits`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val emitted = mutableListOf<ContentDetection>()
        val config = ContentMonitoringConfig(debounceMs = 1_000L, minExtractionIntervalMs = 2_000L)
        val processor = AccessibilityEventProcessor(
            config = config,
            textExtractor = TextExtractor(config),
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(maxPerMinute = 2, maxPerHour = 5),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {
                    emitted.add(detection)
                }
            },
            scope = this,
            workDispatcher = dispatcher,
            clockMs = { testScheduler.currentTime },
        )

        val igRoot = FakeNode(
            packageName = ContentMonitoringConfig.INSTAGRAM,
            children = listOf(FakeNode(text = "you are so ugly nobody likes you")),
        )

        // Non-target package (e.g. Settings) is completely ignored
        processor.onEvent(
            packageName = "com.android.settings",
            kind = ContentEventKind.WINDOW_CONTENT_CHANGED,
            typedText = emptyList(),
            isPassword = false,
            rootProvider = { igRoot },
        )
        advanceTimeBy(2_000L)
        runCurrent()
        assertEquals(0, emitted.size)

        // Burst of 3 rapid events in Instagram -> scheduled once without starving on continuous ticks
        repeat(3) {
            processor.onEvent(
                packageName = ContentMonitoringConfig.INSTAGRAM,
                kind = ContentEventKind.WINDOW_CONTENT_CHANGED,
                typedText = emptyList(),
                isPassword = false,
                rootProvider = { igRoot },
            )
            advanceTimeBy(300L)
        }
        advanceTimeBy(1_500L)
        runCurrent()
        assertTrue(processor.stats.extractions >= 1)
        assertEquals(1, emitted.size)

        // Same content re-triggered later -> skipped as unchanged / duplicate
        advanceTimeBy(3_000L)
        processor.onEvent(
            packageName = ContentMonitoringConfig.INSTAGRAM,
            kind = ContentEventKind.WINDOW_CONTENT_CHANGED,
            typedText = emptyList(),
            isPassword = false,
            rootProvider = { igRoot },
        )
        advanceTimeBy(2_500L)
        runCurrent()
        assertEquals(1, emitted.size)

        // 2 more distinct suspicious texts hit maxPerMinute=2 rate limit (only 1 more emitted)
        val root2 = FakeNode(
            packageName = ContentMonitoringConfig.INSTAGRAM,
            children = listOf(
                FakeNode(text = "i will kill you after school"),
                FakeNode(text = "don't tell your parents our little secret"),
            ),
        )
        advanceTimeBy(3_000L)
        processor.onEvent(
            packageName = ContentMonitoringConfig.INSTAGRAM,
            kind = ContentEventKind.WINDOW_CONTENT_CHANGED,
            typedText = emptyList(),
            isPassword = false,
            rootProvider = { root2 },
        )
        advanceTimeBy(2_500L)
        runCurrent()
        assertEquals(2, emitted.size)
        assertEquals(1, processor.stats.rateLimited)

        processor.shutdown()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `continuous animation ticks do not starve Instagram search typing detection`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val emitted = mutableListOf<ContentDetection>()
        val config = ContentMonitoringConfig(debounceMs = 250L, minExtractionIntervalMs = 800L)
        val processor = AccessibilityEventProcessor(
            config = config,
            textExtractor = TextExtractor(config),
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(maxPerMinute = 5, maxPerHour = 20),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {
                    emitted.add(detection)
                }
            },
            scope = this,
            workDispatcher = dispatcher,
            clockMs = { testScheduler.currentTime },
        )

        val emptyRoot = FakeNode(packageName = ContentMonitoringConfig.INSTAGRAM)
        // User types "nudes" in Instagram search while blinking cursor fires content events every 100ms
        processor.onEvent(
            packageName = ContentMonitoringConfig.INSTAGRAM,
            kind = ContentEventKind.VIEW_TEXT_CHANGED,
            typedText = listOf("nudes"),
            isPassword = false,
            rootProvider = { emptyRoot },
        )
        repeat(6) {
            advanceTimeBy(100L)
            processor.onEvent(
                packageName = ContentMonitoringConfig.INSTAGRAM,
                kind = ContentEventKind.WINDOW_CONTENT_CHANGED,
                typedText = emptyList(),
                isPassword = false,
                rootProvider = { emptyRoot },
            )
        }
        runCurrent()
        assertEquals(1, emitted.size)
        assertEquals("nudes", emitted[0].text)
        processor.shutdown()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `AccessibilityEventProcessor screens newly viewed content on VIEW_SCROLLED`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val emitted = mutableListOf<ContentDetection>()
        val config = ContentMonitoringConfig(debounceMs = 600L, minExtractionIntervalMs = 1_500L)
        val processor = AccessibilityEventProcessor(
            config = config,
            textExtractor = TextExtractor(config),
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(maxPerMinute = 5, maxPerHour = 20),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {
                    emitted.add(detection)
                }
            },
            scope = this,
            workDispatcher = dispatcher,
            clockMs = { testScheduler.currentTime },
        )

        val ytVideoRoot = FakeNode(
            packageName = ContentMonitoringConfig.YOUTUBE,
            children = listOf(
                FakeNode(
                    packageName = ContentMonitoringConfig.YOUTUBE,
                    text = "Extreme blackout challenge viral video",
                ),
            ),
        )

        processor.onEvent(
            packageName = ContentMonitoringConfig.YOUTUBE,
            kind = ContentEventKind.VIEW_SCROLLED,
            typedText = emptyList(),
            isPassword = false,
            rootProvider = { ytVideoRoot },
        )
        advanceTimeBy(700L)
        runCurrent()

        assertEquals(1, emitted.size)
        assertEquals(ContentMonitoringConfig.YOUTUBE, emitted[0].packageName)
        assertEquals(CandidateSource.VISIBLE_CONTENT, emitted[0].source)
        assertTrue(ContentCategory.DANGEROUS_CHALLENGES in emitted[0].result.categories)
        processor.shutdown()
    }
}
