package com.familyguard.monitoring.content

enum class SkipReason {
    /** A password field is on screen (login / sign-up). The whole window is skipped. */
    PASSWORD_FIELD_PRESENT,

    /** The window looks like a private messaging surface. Skipped by design. */
    PRIVATE_SURFACE,
}

data class ExtractionResult(
    val texts: List<String>,
    val skipReason: SkipReason?,
    val nodesVisited: Int,
) {
    companion object {
        val EMPTY = ExtractionResult(emptyList(), null, 0)
    }
}

/**
 * Walks the visible accessibility tree and collects short text strings.
 *
 * Accessibility APIs do not guarantee access to all content: custom-rendered views, video surfaces,
 * FLAG_SECURE windows and some WebViews expose no text. In those cases this simply returns fewer
 * (or zero) strings. Nothing is bypassed.
 *
 * The full hierarchy is never stored. Only de-duplicated strings live in memory for one filter pass.
 */
class TextExtractor(
    private val config: ContentMonitoringConfig = ContentMonitoringConfig(),
) {
    fun extract(root: NodeView): ExtractionResult {
        val collected = LinkedHashSet<String>()
        val stack = ArrayDeque<Pair<NodeView, Int>>()
        stack.addLast(root to 0)
        var visited = 0

        while (stack.isNotEmpty()) {
            val (node, depth) = stack.removeLast()
            visited++
            if (visited > config.maxNodesPerWindow) break

            if (node.isPassword) {
                return ExtractionResult(emptyList(), SkipReason.PASSWORD_FIELD_PRESENT, visited)
            }
            val viewId = node.viewIdResourceName
            if (viewId != null && config.privateSurfaceIdPatterns.any { viewId.contains(it, ignoreCase = true) }) {
                return ExtractionResult(emptyList(), SkipReason.PRIVATE_SURFACE, visited)
            }
            if (!node.isVisibleToUser) continue

            if (collected.size < config.maxCollectedTexts) {
                addCandidate(collected, node.text)
                addCandidate(collected, node.contentDescription)
            }

            if (depth < config.maxTreeDepth) {
                // Push children in reverse so they are visited in on-screen order.
                for (i in node.childCount - 1 downTo 0) {
                    node.child(i)?.let { stack.addLast(it to depth + 1) }
                }
            }
        }
        return ExtractionResult(collected.toList(), null, visited)
    }

    private fun addCandidate(out: MutableSet<String>, raw: CharSequence?) {
        if (raw.isNullOrBlank()) return
        val cleaned = WHITESPACE.replace(raw.toString(), " ").trim()
        if (cleaned.length < config.minExtractLength) return
        if (LETTER.findAll(cleaned).take(2).count() < 2) return
        if (cleaned.lowercase() in UI_CHROME) return
        out.add(cleaned.take(config.maxTextLength))
    }

    companion object {
        private val WHITESPACE = Regex("\\s+")
        private val LETTER = Regex("\\p{L}")

        /** Common UI labels that carry no user content. */
        private val UI_CHROME = setOf(
            "like", "liked", "reply", "share", "send", "follow", "following", "comment", "comments",
            "more", "see translation", "subscribe", "subscribed", "home", "search", "reels", "profile",
            "notifications", "shorts", "library", "save", "saved", "back", "close", "menu", "settings",
            "view replies", "hide replies", "add a comment…", "add a comment...", "write a comment…",
            "إعجاب", "رد", "مشاركة", "متابعة", "تعليق", "إرسال", "المزيد", "اشتراك", "بحث", "الرئيسية",
        )
    }
}
