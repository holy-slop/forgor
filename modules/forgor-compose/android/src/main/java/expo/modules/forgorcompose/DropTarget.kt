package expo.modules.forgorcompose

import kotlin.math.abs

/*
 * Where a dragged row would land, without any Compose. The rules are those of
 * `modules/native-drag/ios/DragLanding.swift`.
 */

/**
 * What takes drops in the list under the finger, as it lies on the screen: a row, or without an [id] something that
 * stands for its whole [collection], the column's title or the placeholder it shows while it is empty.
 */
internal class DropRow(val id: String?, val collection: String, val top: Float, val bottom: Float, val isPlaceholder: Boolean = false) {
  val middle get() = (top + bottom) / 2
  operator fun contains(y: Float) = y >= top && y < bottom
}

/** Where the lifted row would land, and the height of the line that shows it. */
internal data class DropTarget(val collection: String, val landing: Landing, val y: Float)

/**
 * The gap nearest to the finger at [y]. On a title, or near an empty column, it is the collection's start.
 * [lifted] are the row [id] and its subtasks, and [steps] how many levels the finger has moved it sideways.
 */
internal fun findTarget(
  rows: List<DropRow>, outlines: Map<String, Outline>, id: String, lifted: Set<String>, y: Float, steps: Int
): DropTarget? {
  fun rest(collection: String) = outlines[collection]?.without(id)?.ids.orEmpty()

  fun start(zone: DropRow) = DropTarget(
    zone.collection,
    Landing(rest(zone.collection).firstOrNull(), null, 0),
    // The row takes a placeholder's place.
    if (zone.isPlaceholder) zone.top else zone.bottom
  )

  fun beside(row: DropRow): DropTarget? {
    val at = rest(row.collection).indexOf(row.id)
    val outline = outlines[row.collection]
    if (outline == null || at < 0) return null
    val isAbove = y < row.middle
    return DropTarget(row.collection, outline.landing(id, if (isAbove) at else at + 1, steps), if (isAbove) row.top else row.bottom)
  }

  val (zones, all) = rows.partition { it.id == null }
  zones.find { y in it }?.let { return start(it) }
  fun nearest(rows: List<DropRow>) = rows.minByOrNull { abs(it.middle - y) }
  val row = nearest(all.filter { it.id !in lifted })
  val empty = nearest(zones.filter { rest(it.collection).isEmpty() })
  if (empty != null && (row == null || abs(empty.middle - y) < abs(row.middle - y))) return start(empty)
  return row?.let(::beside)
}

/** How many levels a finger that moved [distance] to the right wants to go in. */
internal fun levelSteps(distance: Float, indent: Float, isRtl: Boolean): Int =
  if (indent > 0) ((if (isRtl) -distance else distance) / indent).toInt() else 0

/**
 * Whether a row dropped at [target] stays where it is: that is its place now, or the one it was lifted from ([home]).
 * A sync can have moved it away from there while it was held, and letting go must not undo that.
 */
internal fun stays(id: String, target: DropTarget, home: Place, outlines: Map<String, Outline>): Boolean =
  Place(target.collection, target.landing) == home || outlines[target.collection]?.placeOf(id) == target.landing

/**
 * The top of a dropped row until its new order is there, which then says so exactly. [height] includes its subtasks;
 * [oldTop] is null if it came from another list. The list keeps its scroll position, so whatever is below the old
 * place moves up into it.
 */
internal fun restingTop(line: Float, oldTop: Float?, height: Float, isSameGap: Boolean): Float = when {
  oldTop == null -> line
  isSameGap -> oldTop
  line > oldTop + height / 2 -> line - height
  else -> line
}

/** The first turn comes quickly, further ones leave time to stop. */
private const val FIRST_TURN_MILLIS = 250L
private const val NEXT_TURN_MILLIS = 900L

/** Says when to turn the page while a finger holds a row within [edge] of a side of the screen. */
internal class PageTurner(private val width: Float, private val edge: Float) {
  private var side = 0
  private var since = 0L
  private var hasTurned = false

  /** -1 to turn to the page on the left now, 1 to the one on the right, else 0. */
  fun hold(x: Float, now: Long): Int {
    val next = if (x < edge) -1 else if (x > width - edge) 1 else 0
    if (next != side) {
      side = next
      since = now
      hasTurned = false
    } else if (side != 0 && now - since > if (hasTurned) NEXT_TURN_MILLIS else FIRST_TURN_MILLIS) {
      since = now
      hasTurned = true
      return side
    }
    return 0
  }
}
