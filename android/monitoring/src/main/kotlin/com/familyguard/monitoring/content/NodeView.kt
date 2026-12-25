package com.familyguard.monitoring.content

import android.view.accessibility.AccessibilityNodeInfo

/**
 * Minimal read-only view of an accessibility node.
 * Abstracting AccessibilityNodeInfo keeps TextExtractor unit-testable on the JVM.
 */
interface NodeView {
    val text: CharSequence?
    val contentDescription: CharSequence?
    val isPassword: Boolean
    val isEditable: Boolean
    val isVisibleToUser: Boolean
    val viewIdResourceName: String?
    val packageName: CharSequence?
    val childCount: Int
    fun child(index: Int): NodeView?
}

class AccessibilityNodeView(
    private val node: AccessibilityNodeInfo,
) : NodeView {
    override val text: CharSequence? get() = node.text
    override val contentDescription: CharSequence? get() = node.contentDescription
    override val isPassword: Boolean get() = node.isPassword
    override val isEditable: Boolean get() = node.isEditable
    override val isVisibleToUser: Boolean get() = node.isVisibleToUser
    override val viewIdResourceName: String? get() = node.viewIdResourceName
    override val packageName: CharSequence? get() = node.packageName
    override val childCount: Int get() = node.childCount

    override fun child(index: Int): NodeView? =
        runCatching { node.getChild(index) }.getOrNull()?.let { AccessibilityNodeView(it) }
}
