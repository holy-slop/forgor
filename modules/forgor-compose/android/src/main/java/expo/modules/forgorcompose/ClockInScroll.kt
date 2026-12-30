package expo.modules.forgorcompose

import android.text.format.DateFormat
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollDispatcher
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Velocity
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2

/** What Material's clock has besides the dial, in dp: the time above it with its gap, and the margin below. */
private const val AROUND_DIAL = 140f
private const val BELOW_DIAL = 24f

/** A finger beside a hand still means it. */
private const val HAND_DEGREES = 22f

/** Nearer to the middle there is no number, in neither ring. */
private const val HAND_FROM = 44f

private const val FULL_TURN = 360f
private const val DEGREES_PER_HOUR = 30f
private const val DEGREES_PER_MINUTE = 6f

/** The middle of the colon with AM and PM beside the time; without them it is in the middle of all. */
private const val COLON = 108f
private const val AM_PM = 222f

/** The boxes with the hour and the minute. */
private const val TIME_HEIGHT = 80f

/**
 * Follows what a vertical Material clock shows, by its touches: it doesn't tell which of its two hands is there.
 * The hour's is first; after a touch of the dial, or of the minute's box, it is the minute's. All in dp.
 */
internal class ClockHand(private val is24Hour: Boolean) {
  private var isMinute = false

  private fun fromMiddle(x: Float, y: Float, width: Float, height: Float) =
    Offset(x - width / 2, y - (height - BELOW_DIAL - (height - AROUND_DIAL) / 2))

  /** Whether the place is on the hand, set to this time. */
  fun isAt(x: Float, y: Float, width: Float, height: Float, hour: Int, minute: Int): Boolean {
    val at = fromMiddle(x, y, width, height)
    if (at.getDistance() < HAND_FROM) return false
    val angle = (atan2(at.x, -at.y) * 180 / PI.toFloat() + FULL_TURN) % FULL_TURN
    val apart = abs(angle - if (isMinute) minute * DEGREES_PER_MINUTE else hour % 12 * DEGREES_PER_HOUR)
    return minOf(apart, FULL_TURN - apart) <= HAND_DEGREES
  }

  /** The clock got a tap, or a drag of its hand, that began here. */
  fun touched(x: Float, y: Float, width: Float, height: Float) {
    if (y <= TIME_HEIGHT) {
      if (is24Hour) isMinute = x > width / 2
      else if (x < AM_PM) isMinute = x > COLON
    } else if (fromMiddle(x, y, width, height).getDistance() <= (height - AROUND_DIAL) / 2) {
      isMinute = true
    }
  }
}

/**
 * Around a Material clock in something that scrolls. The dial takes every drag that begins on it, so whoever
 * only wants to scroll on sets another time and never gets past it. With this only a drag of the hand turns it;
 * any other one scrolls. Taps are the dial's as before.
 */
@Composable
internal fun Modifier.clockInScroll(hour: Int, minute: Int): Modifier {
  val time by rememberUpdatedState(hour to minute)
  val dispatcher = remember { NestedScrollDispatcher() }
  val scope = rememberCoroutineScope()
  val context = LocalContext.current
  val hand = remember { ClockHand(DateFormat.is24HourFormat(context)) }
  return nestedScroll(remember { object : NestedScrollConnection {} }, dispatcher).pointerInput(dispatcher) {
    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      val (x, y) = down.position / density
      val width = size.width / density
      val height = size.height / density
      val isTurning = hand.isAt(x, y, width, height, time.first, time.second)
      val velocity = VelocityTracker()
      velocity.addPointerInputChange(down)
      var moved = Offset.Zero
      var isScrolling = false
      while (true) {
        val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
        velocity.addPointerInputChange(change)
        val step = change.positionChange()
        moved += step
        if (!isTurning && !isScrolling && moved.getDistance() > viewConfiguration.touchSlop) isScrolling = true
        if (isScrolling) {
          // Before the dial sees it, which then gives up.
          change.consume()
          val by = Offset(0f, step.y)
          val taken = dispatcher.dispatchPreScroll(by, NestedScrollSource.UserInput)
          dispatcher.dispatchPostScroll(taken, by - taken, NestedScrollSource.UserInput)
        }
        if (!change.pressed) break
      }
      if (isScrolling) {
        val end = Velocity(0f, velocity.calculateVelocity().y)
        scope.launch {
          val taken = dispatcher.dispatchPreFling(end)
          dispatcher.dispatchPostFling(taken, end - taken)
        }
      } else {
        hand.touched(x, y, width, height)
      }
    }
  }
}
