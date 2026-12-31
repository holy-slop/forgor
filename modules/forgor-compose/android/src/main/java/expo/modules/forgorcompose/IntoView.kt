package expo.modules.forgorcompose

import android.os.SystemClock
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusEventModifierNode
import androidx.compose.ui.focus.FocusState
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.requireDensity
import androidx.compose.ui.node.requireLayoutCoordinates
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.relocation.BringIntoViewModifierNode
import androidx.compose.ui.relocation.bringIntoView
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlin.math.abs

/** The keyboard's animation passes many heights; the last one is that which stays this long. */
private const val SETTLE_MS = 80L

/** How long after a tap the keyboard may take to open. */
private const val TAP_MS = 1500L

/** How long a text that is replaced may take to get its height. */
private const val REPLACE_MS = 1500L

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

/** Ends the focus inside when the keyboard, once open, has been closed. */
@Composable
internal fun Modifier.endFocusWithKeyboard(): Modifier {
  val focus = LocalFocusManager.current
  val isFocused = remember { mutableStateOf(false) }
  val keyboard = WindowInsets.ime
  val density = LocalDensity.current
  LaunchedEffect(focus, keyboard, density) {
    var wasOpen = false
    snapshotFlow { keyboard.getBottom(density) > 0 }.collect { isOpen ->
      if (wasOpen && !isOpen && isFocused.value) focus.clearFocus()
      wasOpen = isOpen
    }
  }
  return onFocusChanged { isFocused.value = it.hasFocus }
}

internal class LastTap {
  private var at = Offset.Zero
  private var time = -TAP_MS

  /** Where the cursor was when the field last asked for it to be shown. */
  var cursor: Rect? = null

  fun set(position: Offset) {
    at = position
    time = SystemClock.uptimeMillis()
  }

  /** Not above the field: what can't be scrolled there would pull down the sheet it is in. */
  fun recent(reach: Float): Rect? =
    if (SystemClock.uptimeMillis() - time < TAP_MS) Rect(at.x, maxOf(0f, at.y - reach), at.x, at.y + reach) else null
}

/**
 * Around a text field in something that scrolls. A `BasicTextField` that gets the focus from a tap scrolls to
 * where its cursor was before, which in a long text is far away, and the keyboard then covers the place that was
 * tapped. This shows that place instead, as the cursor is there now. Without a tap, as for a field that starts
 * with the focus, it shows the cursor again when the keyboard has opened.
 */
@Composable
internal fun Modifier.followTap(): Modifier {
  val tap = remember { LastTap() }
  val requester = remember { BringIntoViewRequester() }
  val keyboard = WindowInsets.ime
  val density = LocalDensity.current
  LaunchedEffect(keyboard, density) {
    snapshotFlow { keyboard.getBottom(density) }.collectLatest { height ->
      delay(SETTLE_MS)
      val place = tap.recent(with(density) { TAP_REACH.toPx() }) ?: tap.cursor.takeIf { height > 0 }
      place?.let { requester.bringIntoView(it) }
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
    val asked = { boundsProvider()?.translate(requireLayoutCoordinates().localPositionOf(childCoordinates, Offset.Zero)) }
    tap.cursor = asked()
    bringIntoView { tapped ?: asked() }
  }
}

/**
 * Scrolls a column vertically and keeps the field that is typed in where it is on the screen when something
 * above it changes its height.
 */
@Composable
internal fun Modifier.steadyScroll(): Modifier {
  val state = rememberScrollState()
  return verticalScroll(state).then(SteadyElement(state))
}

private data class SteadyElement(val state: ScrollState) : ModifierNodeElement<SteadyNode>() {
  override fun create() = SteadyNode(state)
  override fun update(node: SteadyNode) {
    node.state = state
  }

  override fun InspectorInfo.inspectableProperties() {
    name = "steadyScroll"
  }
}

private class SteadyNode(var state: ScrollState) :
  Modifier.Node(), BringIntoViewModifierNode, FocusEventModifierNode, GlobalPositionAwareModifierNode {
  private var content: LayoutCoordinates? = null

  /** What last asked to be shown: the focused field, or its cursor. */
  private var field: LayoutCoordinates? = null
  private var fieldTop = 0f

  /** Where the field is on the screen, from the top of what is visible. */
  private var place = 0f

  /** Until when to go on putting it there: a text that is replaced is short for a moment, and the end is nearer. */
  private var until = 0L

  private fun top(of: LayoutCoordinates) = content?.takeIf { it.isAttached }?.localPositionOf(of, Offset.Zero)?.y

  override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
    if (field !== childCoordinates) {
      field = childCoordinates
      fieldTop = top(childCoordinates) ?: 0f
      place = fieldTop - state.value
      until = 0L
    }
    bringIntoView { boundsProvider()?.translate(requireLayoutCoordinates().localPositionOf(childCoordinates, Offset.Zero)) }
  }

  override fun onFocusEvent(focusState: FocusState) {
    if (!focusState.hasFocus) field = null
  }

  override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
    content = coordinates
    val top = field?.takeIf { it.isAttached }?.let(::top) ?: return
    val now = SystemClock.uptimeMillis()
    // A change of height may have moved the scroll position already, so `place` is from before it.
    if (now > until && (top == fieldTop || until > 0)) {
      place = fieldTop - state.value
      until = 0L
    }
    if (top == fieldTop) return
    fieldTop = top
    val missing = top - place - state.value
    until = if (abs(missing - state.dispatchRawDelta(missing)) > 1) now + REPLACE_MS else 0L
  }
}
