package expo.modules.forgorcompose

import android.os.SystemClock
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.requireDensity
import androidx.compose.ui.node.requireLayoutCoordinates
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.relocation.BringIntoViewModifierNode
import androidx.compose.ui.relocation.bringIntoView
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/** The keyboard's animation passes many heights; the last one is that which stays this long. */
private const val SETTLE_MS = 80L

/** How long after a tap the keyboard may take to open. */
private const val TAP_MS = 1500L

/** Half the height that has to be visible around a tap: a line of text and some air. */
private val TAP_REACH = 28.dp

/** Scrolls all of the content into view when it has grown, when the keyboard has opened and for every new [key]. */
@Composable
internal fun Modifier.keepVisible(active: Boolean, key: Int): Modifier {
  val requester = remember { BringIntoViewRequester() }
  val height = remember { mutableIntStateOf(0) }
  val keyboard = WindowInsets.ime
  val density = LocalDensity.current
  LaunchedEffect(active, key, keyboard, density) {
    if (!active) return@LaunchedEffect
    snapshotFlow { height.intValue to keyboard.getBottom(density) }.collectLatest {
      delay(SETTLE_MS)
      requester.bringIntoView()
    }
  }
  return bringIntoViewRequester(requester).onSizeChanged { height.intValue = it.height }
}

internal class LastTap {
  private var at = Offset.Zero
  private var time = -TAP_MS

  fun set(position: Offset) {
    at = position
    time = SystemClock.uptimeMillis()
  }

  fun recent(reach: Float): Rect? =
    if (SystemClock.uptimeMillis() - time < TAP_MS) Rect(at.x, at.y - reach, at.x, at.y + reach) else null
}

/**
 * Around a text field in something that scrolls. A `BasicTextField` that gets the focus from a tap scrolls to
 * where its cursor was before, which in a long text is far away, and the keyboard then covers the place that was
 * tapped. This shows that place instead, as the cursor is there now.
 */
@Composable
internal fun Modifier.followTap(): Modifier {
  val tap = remember { LastTap() }
  val requester = remember { BringIntoViewRequester() }
  val keyboard = WindowInsets.ime
  val density = LocalDensity.current
  LaunchedEffect(keyboard, density) {
    snapshotFlow { keyboard.getBottom(density) }.collectLatest {
      delay(SETTLE_MS)
      tap.recent(with(density) { TAP_REACH.toPx() })?.let { requester.bringIntoView(it) }
    }
  }
  return bringIntoViewRequester(requester)
    .then(FollowTapElement(tap))
    .pointerInput(tap) {
      awaitEachGesture {
        tap.set(awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial).position)
      }
    }
}

private data class FollowTapElement(val tap: LastTap) : ModifierNodeElement<FollowTapNode>() {
  override fun create() = FollowTapNode(tap)
  override fun update(node: FollowTapNode) {
    node.tap = tap
  }

  override fun InspectorInfo.inspectableProperties() {
    name = "followTap"
  }
}

private class FollowTapNode(var tap: LastTap) : Modifier.Node(), BringIntoViewModifierNode {
  override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
    val tapped = tap.recent(with(requireDensity()) { TAP_REACH.toPx() })
    bringIntoView {
      tapped ?: boundsProvider()?.translate(requireLayoutCoordinates().localPositionOf(childCoordinates, Offset.Zero))
    }
  }
}
