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
import androidx.compose.runtime.SideEffect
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
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.Remeasurement
import androidx.compose.ui.layout.RemeasurementModifier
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

  /** Where the cursor was when the field last asked for it to be shown. None without the focus. */
  var cursor: Rect? = null

  var isFocused = false
    set(value) {
      field = value
      if (!value) cursor = null
    }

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
 * with the focus, it shows the cursor again when the keyboard has opened. All fields of a sheet see the keyboard
 * open; only the one with the focus may answer.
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
      if (!tap.isFocused) return@collectLatest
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

private class FollowTapNode(var tap: LastTap) : Modifier.Node(), BringIntoViewModifierNode, FocusEventModifierNode {
  override fun onFocusEvent(focusState: FocusState) {
    tap.isFocused = focusState.hasFocus
  }

  override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
    val tapped = tap.recent(with(requireDensity()) { TAP_REACH.toPx() })
    val asked = { boundsProvider()?.translate(requireLayoutCoordinates().localPositionOf(childCoordinates, Offset.Zero)) }
    if (tap.isFocused) tap.cursor = asked()
    bringIntoView { tapped ?: asked() }
  }
}

/**
 * Scrolls a column vertically and keeps the field that is typed in where it is on the screen when something
 * above it changes its height. [SteadyPlace] has the rules.
 */
@Composable
internal fun Modifier.steadyScroll(): Modifier {
  val state = rememberScrollState()
  val taps = LocalSheetTaps.current
  SideEffect { taps?.scrolling = state }
  val steady = remember { SteadyPlace() }
  val layout = remember { LayoutAgain() }
  return verticalScroll(state).then(layout).then(SteadyElement(state, steady, layout)).pointerInput(steady) {
    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial).position
      while (true) {
        val finger = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull() ?: break
        if ((finger.position - down).getDistance() > viewConfiguration.touchSlop) break
        if (finger.changedToUpIgnoreConsumed()) {
          steady.tapped(down.y)
          break
        }
      }
    }
  }
}

private class LayoutAgain : RemeasurementModifier {
  var again: Remeasurement? = null

  override fun onRemeasurementAvailable(remeasurement: Remeasurement) {
    again = remeasurement
  }
}

private data class SteadyElement(val state: ScrollState, val steady: SteadyPlace, val layout: LayoutAgain) : ModifierNodeElement<SteadyNode>() {
  override fun create() = SteadyNode(state, steady, layout)
  override fun update(node: SteadyNode) {
    node.state = state
    node.steady = steady
    node.layout = layout
  }

  override fun InspectorInfo.inspectableProperties() {
    name = "steadyScroll"
  }
}

private class SteadyNode(var state: ScrollState, var steady: SteadyPlace, var layout: LayoutAgain) :
  Modifier.Node(), BringIntoViewModifierNode, FocusEventModifierNode, GlobalPositionAwareModifierNode {
  private var content: LayoutCoordinates? = null

  /** What last asked to be shown: the focused field, or its cursor. */
  private var field: LayoutCoordinates? = null

  private val scrolled get() = Scrolled(state.value, state.maxValue, state.viewportSize)

  private fun top(of: LayoutCoordinates) = content?.takeIf { it.isAttached }?.localPositionOf(of, Offset.Zero)?.y

  override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
    if (field !== childCoordinates) {
      field = childCoordinates
      steady.begin(top(childCoordinates) ?: 0f, childCoordinates.size.height, scrolled)
    } else {
      steady.typed()
    }
    bringIntoView { boundsProvider()?.translate(requireLayoutCoordinates().localPositionOf(childCoordinates, Offset.Zero)) }
  }

  override fun onFocusEvent(focusState: FocusState) {
    if (!focusState.hasFocus) field = null
  }

  override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
    content = coordinates
    val field = field?.takeIf { it.isAttached } ?: return
    val by = steady.laidOut(top(field) ?: return, field.size.height, scrolled, SystemClock.uptimeMillis())
    if (by == 0) return
    state.dispatchRawDelta(by.toFloat())
    // Now, because this may already be the frame that is drawn: the field would be seen once where it doesn't belong.
    layout.again?.forceRemeasure()
  }
}
