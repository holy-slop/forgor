package expo.modules.forgorcompose

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.abs
import kotlin.math.hypot

/**
 * What a finger has done with the row [id] since it lifted it at [startX], [startY] from its [home], and so what
 * comes of it: whether the page turns, whether letting go is a drop, and when the row is put back instead. The layout
 * and the drawing are [DragArea]'s.
 */
internal class Carry(
  private val id: String,
  private val home: Place,
  private val startX: Float,
  private val startY: Float,
  /** A finger that stayed nearer than this only held the row. */
  private val still: Float,
  private val pages: PageTurner
) {
  /** Until the row is dropped or put back. What is drawn follows it. */
  var isHeld by mutableStateOf(true)
    private set
  var hasScrolled = false
  private var hasTurned = false

  /** False: put it back. Its row has gone, or may not be dragged any more. */
  fun goesOn(isEnabled: Boolean, outlines: Map<String, Outline>): Boolean =
    isEnabled && outlines.values.any { id in it.ids }

  /** How many pages to turn now: -1, 1 or none. */
  fun turn(x: Float, now: Long, isRtl: Boolean): Int {
    // Lifting a row beside the edge doesn't turn the page yet.
    if (abs(x - startX) <= still) return 0
    val side = pages.hold(x, now)
    if (side != 0) hasTurned = true
    return if (isRtl) -side else side
  }

  /** Whether letting go at [x], [y] moves the row to [target]. If not, it is put back, and so is the page. */
  fun isDrop(target: DropTarget?, x: Float, y: Float, outlines: Map<String, Outline>): Boolean {
    if (target == null) return false
    // Only JavaScript knows whether there was a page to turn to, but another page is another collection.
    val isElsewhere = hasTurned && target.collection != home.collection
    // What is under a finger that only held the row can be other rows, which a sync moved there.
    val isStill = !hasScrolled && !isElsewhere && hypot(x - startX, y - startY) < still
    return !isStill && !stays(id, target, home, outlines)
  }

  /** False: it had ended before. A dropped row is on its way, and isn't put back. */
  fun end(): Boolean = isHeld.also { isHeld = false }
}
