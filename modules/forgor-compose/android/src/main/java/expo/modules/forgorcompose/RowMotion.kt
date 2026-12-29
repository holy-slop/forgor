package expo.modules.forgorcompose

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Rows making room, settling, and coming or going. */
internal const val MOVE_MILLIS = 200

/** The distance between where the list lays a row out and where it shows, while a drag moves rows. */
internal class RowMotion(target: Float) {
  /** Where it belongs: the room it makes for the dragged row. */
  var target by mutableFloatStateOf(target)

  /** What is left of the way there. */
  var rest by mutableFloatStateOf(0f)

  /** Its top in the list as laid out. */
  var placed by mutableFloatStateOf(0f)

  /** Raised above the others: held by a finger, or still settling after it. */
  var raised by mutableStateOf(false)

  /** How many compositions show the row. */
  var users = 0

  private var gliding: Job? = null

  /** A finger takes it; it may still be settling from an earlier drag. */
  fun raise() {
    gliding?.cancel()
    rest = 0f
    raised = true
  }

  /** Changes [target] without a jump and glides the rest of the way. */
  fun moveTo(target: Float, scope: CoroutineScope?) {
    if (target == this.target) return
    rest += this.target - target
    this.target = target
    glide(scope)
  }

  fun glide(scope: CoroutineScope?) {
    gliding?.cancel()
    gliding = scope?.launch {
      animate(rest, 0f, animationSpec = tween(MOVE_MILLIS, easing = FastOutSlowInEasing)) { value, _ -> rest = value }
      raised = false
    }
    if (scope == null) rest = 0f
  }
}
