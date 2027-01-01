package expo.modules.forgorcompose

import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize

/** A touch this near the text is still meant for it. */
private val REACH = 10.dp

/** The taps in a [SheetView], wherever they are. It only watches: what was tapped has had the tap by then. */
internal class SheetTaps {
  private val listeners = LinkedHashSet<(Offset) -> Unit>()
  private var sheet: LayoutCoordinates? = null

  /** What scrolls in the sheet. A touch that stops it is no tap. */
  var scrolling: ScrollableState? = null

  fun listen(listener: (Offset) -> Unit): () -> Unit {
    listeners += listener
    return { listeners -= listener }
  }

  fun watch(): Modifier = Modifier
    .onPlaced { sheet = it }
    .pointerInput(this) {
      awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val stops = scrolling?.isScrollInProgress == true
        if (!awaitTap(down) || stops) return@awaitEachGesture
        val tap = sheet?.takeIf { it.isAttached }?.localToRoot(down.position) ?: return@awaitEachGesture
        listeners.toList().forEach { it(tap) }
      }
    }
}

internal val LocalSheetTaps = staticCompositionLocalOf<SheetTaps?> { null }

/** True once this finger, and no other, has lifted near where it came down, and everything else has handled that. */
private suspend fun AwaitPointerEventScope.awaitTap(down: PointerInputChange): Boolean {
  while (true) {
    val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull()?.takeIf { it.id == down.id } ?: return false
    if (change.isCancelled() || (change.position - down.position).getDistance() > viewConfiguration.touchSlop) return false
    if (!change.pressed) {
      awaitPointerEvent(PointerEventPass.Final)
      return true
    }
  }
}

/** Whether a tap isn't meant for the [field], of which [shown] can be seen. */
internal fun isOutside(tap: Offset, field: Rect, shown: Rect, reach: Float): Boolean {
  if (shown.isEmpty) return true
  // Not beyond an edge that it is scrolled behind: what is there was meant.
  return !Rect(
    shown.left - reach,
    if (shown.top > field.top) shown.top else shown.top - reach,
    shown.right + reach,
    if (shown.bottom < field.bottom) shown.bottom else shown.bottom + reach
  ).contains(tap)
}

/**
 * On a text field in a [SheetView]: while it is edited, a tap outside it in the sheet ends its editing. Compose
 * leaves the focus with a field until something else takes it, and most of what can be tapped doesn't. Another
 * text field has taken it by now, so the keyboard stays for that.
 */
@Composable
internal fun Modifier.endEditingOnTapOutside(): Modifier {
  val taps = LocalSheetTaps.current ?: return this
  val focus = LocalFocusManager.current
  val reach = with(LocalDensity.current) { REACH.toPx() }
  val field = remember { object { var place: LayoutCoordinates? = null; var isFocused = false } }
  DisposableEffect(taps, focus, reach) {
    val stop = taps.listen { tap ->
      val place = field.place?.takeIf { it.isAttached && field.isFocused } ?: return@listen
      if (isOutside(tap, Rect(place.positionInRoot(), place.size.toSize()), place.boundsInRoot(), reach)) focus.clearFocus()
    }
    onDispose(stop)
  }
  return onPlaced { field.place = it }.onFocusChanged { field.isFocused = it.hasFocus }
}
