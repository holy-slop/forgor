package expo.modules.forgorcompose

import kotlin.math.abs
import kotlin.math.roundToInt

/** How long a text that is replaced may take to get its height. */
internal const val REPLACE_MS = 1500L

/** What scrolls: how far it is, how far it can go, and the height that is visible of it. In pixels. */
internal data class Scrolled(val to: Int, val max: Int, val visible: Int)

/**
 * Where the focused field stays on the screen while things above it change their height, without any Compose.
 * `top` is the field's place in the content, from the content's start.
 *
 * - Only a field that is visible is held. Otherwise what the user is looking at would move away.
 * - After a tap beside the field ([leave]) it isn't held either: what opens there is what the user looks at.
 * - A text that is replaced is short for a moment, and the content may then be too short for the place. The
 *   place is kept until the text has its height, but not longer than [REPLACE_MS].
 * - The user's own scrolling moves the place with it.
 */
internal class SteadyPlace {
  private var top = 0f
  private var height = 0

  /** From the start of what is visible. */
  private var place = 0f

  /** The scroll position we know of. */
  private var known = 0

  /** Until when to go on putting it there. 0: it is there. */
  private var until = 0L

  private var isLeft = false

  /** Another field has the focus now. */
  fun begin(top: Float, height: Int, scroll: Scrolled) {
    this.top = top
    this.height = height
    known = scroll.to
    place = top - known
    until = 0L
    isLeft = false
  }

  /** The user tapped here, in the content. */
  fun tapped(y: Float) {
    isLeft = y < top || y > top + height
  }

  /** The user goes on typing. */
  fun typed() {
    isLeft = false
  }

  /** After every layout: how far to scroll now. */
  fun laidOut(top: Float, height: Int, scroll: Scrolled, now: Long): Int {
    // Content that became shorter has moved the position to its end. Anything else was the user.
    val isCut = scroll.to < known && scroll.to == scroll.max
    if (!isCut) place -= scroll.to - known
    known = scroll.to
    if (until in 1 until now) {
      place = this.top - known
      until = 0L
    }
    val isMoved = top != this.top
    this.top = top
    val isVisible = place + this.height > 0 && place < scroll.visible
    this.height = height
    if (isLeft || !isVisible || (!isMoved && until == 0L)) {
      place = top - known
      until = 0L
      return 0
    }
    if (!isMoved) return 0
    val wanted = (top - place).roundToInt()
    val target = wanted.coerceIn(0, scroll.max)
    until = if (abs(wanted - target) > 1) now + REPLACE_MS else 0L
    return (target - known).also { known = target }
  }
}
