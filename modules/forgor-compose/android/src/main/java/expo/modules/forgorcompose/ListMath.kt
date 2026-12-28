package expo.modules.forgorcompose

import kotlin.math.min

/*
 * The arithmetic of a drag, without any Compose. Rows are flat indexes; `tops` and `heights` describe
 * the list as it lies while nothing moves, in pixels of content. A gap is an index before removal, as
 * in SwiftUI's `onMove`: `from` and `from + 1` are both the row's own place, reported as `from`.
 */

/**
 * The gap a dragged row would drop into. It passes a neighbour once its centre is past that
 * neighbour's middle, and never leaves [section].
 */
internal fun dropGap(tops: IntArray, heights: IntArray, centre: Int, from: Int, section: IntRange): Int {
  // Doubled, so that odd heights have an exact middle.
  fun middle(row: Int) = 2 * tops[row] + heights[row]
  for (row in section.last downTo from + 1) {
    if (2 * centre > middle(row)) return row + 1
  }
  for (row in section.first until from) {
    if (2 * centre < middle(row)) return row
  }
  return from
}

/** How far [row] makes room for a row of [height] dragged from [from] to [gap]. */
internal fun displacement(row: Int, from: Int, gap: Int, height: Int): Int = when (row) {
  in from + 1 until gap -> -height
  in gap until from -> height
  else -> 0
}

/** Where the dragged row's top comes to lie in [gap], once the others have made room. */
internal fun gapTop(tops: IntArray, heights: IntArray, from: Int, gap: Int): Int =
  if (gap > from) tops[gap - 1] + heights[gap - 1] - heights[from] else tops[gap]

/**
 * The scroll speed while a finger at [y] holds a row: 0 in the middle, growing linearly within [edge]
 * of either end of the viewport up to [max] there and beyond. Negative scrolls towards the top.
 */
internal fun edgeScroll(y: Float, viewport: Float, edge: Float, max: Float): Float {
  val zone = min(edge, viewport / 2)
  if (zone <= 0) return 0f
  return when {
    y < zone -> -max * ((zone - y) / zone).coerceAtMost(1f)
    y > viewport - zone -> max * ((y - viewport + zone) / zone).coerceAtMost(1f)
    else -> 0f
  }
}

/** The run of neighbours sharing [row]'s section, or null for a row without one, which never moves. */
internal fun sectionAround(sections: List<String?>, row: Int): IntRange? {
  val section = sections.getOrNull(row) ?: return null
  var first = row
  while (first > 0 && sections[first - 1] == section) first--
  var last = row
  while (last < sections.lastIndex && sections[last + 1] == section) last++
  return first..last
}
