package expo.modules.forgorcompose

import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import kotlinx.coroutines.delay

/** Compose tells TalkBack of changes about every 100 ms, and TalkBack then chooses a place of its own. */
private const val TALKBACK_SETTLES_MS = 400L

/**
 * Moves TalkBack to the field that has the cursor. The title that was tapped is gone once its field is there,
 * and TalkBack would go on from a neighbour, such as New Reminder. Does nothing unless TalkBack is in use.
 * Compose has no call for this: the semantics tree is only reachable through [RootForTest].
 */
internal suspend fun View.bringSpokenFocus() {
  val manager = context.getSystemService(AccessibilityManager::class.java)
  if (manager?.isTouchExplorationEnabled != true) return
  delay(TALKBACK_SETTLES_MS)
  val field = (this as? RootForTest)?.semanticsOwner?.rootSemanticsNode?.focused() ?: return
  accessibilityNodeProvider?.performAction(field.id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
}

private fun SemanticsNode.focused(): SemanticsNode? =
  if (config.getOrNull(SemanticsProperties.Focused) == true && config.contains(SemanticsProperties.EditableText)) this
  else children.firstNotNullOfOrNull { it.focused() }
