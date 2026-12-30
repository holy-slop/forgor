package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TimePickerDefaults
import androidx.compose.material3.TimePickerLayoutType
import androidx.compose.material3.TimePickerSelectionMode
import androidx.compose.material3.TimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollDispatcher
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.unit.Velocity
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.composeOrNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2

/** What Material's vertical clock has besides the dial, in dp: the time above it with its gap, and the margin below. */
private const val AROUND_DIAL = 140f
private const val BELOW_DIAL = 24f

/** A finger beside the hand still means it. */
private const val HAND_DEGREES = 22f

/** Nearer to the middle there is no number, in neither ring. */
private const val HAND_FROM = 44f

private const val FULL_TURN = 360f
private const val DEGREES_PER_HOUR = 30f
private const val DEGREES_PER_MINUTE = 6f
private const val MINUTES_PER_HOUR = 60

/** Where a hand points, in degrees from twelve. */
internal fun hourHand(hour: Int) = hour % 12 * DEGREES_PER_HOUR
internal fun minuteHand(minute: Int) = minute * DEGREES_PER_MINUTE

/** Whether [x] and [y] are on the hand that points to [hand], in a clock of this size. All lengths are in dp. */
internal fun isOnHand(x: Float, y: Float, width: Float, height: Float, hand: Float): Boolean {
  val radius = (height - AROUND_DIAL) / 2
  val at = Offset(x - width / 2, y - (height - BELOW_DIAL - radius))
  if (at.getDistance() !in HAND_FROM..radius) return false
  val angle = (atan2(at.x, -at.y) * 180 / PI.toFloat() + FULL_TURN) % FULL_TURN
  val apart = abs(angle - hand)
  return minOf(apart, FULL_TURN - apart) <= HAND_DEGREES
}

@OptimizedComposeProps
data class ClockFieldProps(
  val hour: MutableState<Int> = mutableStateOf(0),
  val minute: MutableState<Int> = mutableStateOf(0),
  val is24Hour: MutableState<Boolean> = mutableStateOf(false),
  val enabled: MutableState<Boolean> = mutableStateOf(true),
  /** The `count` of the last event that JavaScript has heard. */
  val heard: MutableState<Int> = mutableStateOf(0),
  val color: MutableState<android.graphics.Color?> = mutableStateOf(null),
  /** On `color`. */
  val contentColor: MutableState<android.graphics.Color?> = mutableStateOf(null)
) : ComposeProps

internal data class ClockEvent(@Field val hour: Int, @Field val minute: Int, @Field val count: Int) : Record

@OptIn(ExperimentalMaterial3Api::class)
private val TimePickerState.inMinutes get() = hour * MINUTES_PER_HOUR + minute

@OptIn(ExperimentalMaterial3Api::class)
private fun clockAt(time: Int, is24Hour: Boolean, hand: TimePickerSelectionMode) =
  TimePickerState(time / MINUTES_PER_HOUR, time % MINUTES_PER_HOUR, is24Hour, hand)

/**
 * Material's clock, for something that scrolls. The dial takes every drag that begins on it, so whoever only
 * wants to scroll on would set another time and never get past it. Here only a drag of the hand turns it; any
 * other one scrolls. It owns the clock's state, which knows the hand that is shown.
 */
@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("ViewConstructor")
class ClockFieldView(context: Context, appContext: AppContext) : ExpoComposeView<ClockFieldProps>(context, appContext) {
  override val props = ClockFieldProps()
  private val onPick by EventDispatcher<ClockEvent>()

  private var clock by mutableStateOf<TimePickerState?>(null)
  private var isHeld by mutableStateOf(false)

  /** The state before `clock`. */
  private var replaced: TimePickerState? = null

  /** The time, in minutes, that JavaScript gave or was told last. */
  private var told = 0
  private var sent = 0

  /**
   * The state to show. Material's hands don't follow a state that is changed from outside, so another time or
   * another kind of clock is another state, with the same hand; not under a finger, whose drag it would end.
   */
  private fun current(): TimePickerState {
    val now = clock
    val given = props.hour.value * MINUTES_PER_HOUR + props.minute.value
    val is24Hour = props.is24Hour.value
    val isOther = now == null || !isHeld && isNews(given, props.heard.value, now.inMinutes, sent)
    if (now != null && !isOther && now.is24hour == is24Hour) return now
    val time = if (now == null || isOther) given.also { told = it } else now.inMinutes
    replaced = now
    return clockAt(time, is24Hour, now?.selection ?: TimePickerSelectionMode.Hour).also { clock = it }
  }

  @Composable
  override fun ComposableScope.Content() {
    val state = current()
    LaunchedEffect(state) {
      snapshotFlow { state.inMinutes }.collect {
        if (it == told) return@collect
        told = it
        onPick(ClockEvent(it / MINUTES_PER_HOUR, it % MINUTES_PER_HOUR, ++sent))
      }
    }
    LaunchedEffect(state) {
      // Material goes on to the minutes a moment after a tap on an hour, in the state that was tapped. An hour that
      // the clocks skip has been answered with the next one by then, in this state.
      val before = replaced ?: return@LaunchedEffect
      val hand = state.selection
      val next = snapshotFlow { before.selection }.first { it != hand }
      if (state.selection == hand) clock = clockAt(state.inMinutes, state.is24hour, next)
    }
    val color = props.color.value.composeOrNull ?: Color.Unspecified
    val contentColor = props.contentColor.value.composeOrNull ?: Color.Unspecified
    TimePicker(
      state = state,
      modifier = Modifier.scrollsOffTheHand(),
      colors = TimePickerDefaults.colors(
        selectorColor = color,
        clockDialSelectedContentColor = contentColor,
        timeSelectorSelectedContainerColor = color,
        timeSelectorSelectedContentColor = contentColor,
        periodSelectorSelectedContainerColor = color,
        periodSelectorSelectedContentColor = contentColor
      ),
      layoutType = TimePickerLayoutType.Vertical
    )
  }

  private fun isTurning(x: Float, y: Float, width: Float, height: Float): Boolean {
    val state = clock ?: return false
    val hand = if (state.selection == TimePickerSelectionMode.Minute) minuteHand(state.minute) else hourHand(state.hour)
    return props.enabled.value && isOnHand(x, y, width, height, hand)
  }

  @Composable
  private fun Modifier.scrollsOffTheHand(): Modifier {
    val dispatcher = remember { NestedScrollDispatcher() }
    val scope = rememberCoroutineScope()
    return nestedScroll(remember { object : NestedScrollConnection {} }, dispatcher).pointerInput(dispatcher) {
      awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val (x, y) = down.position / density
        val isTurning = isTurning(x, y, size.width / density, size.height / density)
        val velocity = VelocityTracker()
        velocity.addPointerInputChange(down)
        var moved = Offset.Zero
        var isScrolling = false
        isHeld = true
        try {
          while (true) {
            val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
            velocity.addPointerInputChange(change)
            val step = change.positionChange()
            moved += step
            if (!isTurning && moved.getDistance() > viewConfiguration.touchSlop) isScrolling = true
            if (isScrolling) {
              // Before the dial sees it, which then gives up.
              change.consume()
              val by = Offset(0f, step.y)
              val taken = dispatcher.dispatchPreScroll(by, NestedScrollSource.UserInput)
              dispatcher.dispatchPostScroll(taken, by - taken, NestedScrollSource.UserInput)
            }
            if (!change.pressed) break
          }
        } finally {
          isHeld = false
        }
        if (isScrolling) {
          val end = Velocity(0f, velocity.calculateVelocity().y)
          scope.launch {
            val taken = dispatcher.dispatchPreFling(end)
            dispatcher.dispatchPostFling(taken, end - taken)
          }
        }
      }
    }
  }
}
