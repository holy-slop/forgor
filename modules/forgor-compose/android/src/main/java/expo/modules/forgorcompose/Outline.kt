package expo.modules.forgorcompose

/** Where a row lands: before the row [before] (null: at the end), as a child of [parent] (null: top level). */
internal data class Landing(val before: String?, val parent: String?, val depth: Int)

/** A place among the rows of one of a drag area's collections. */
internal data class Place(val collection: String, val landing: Landing)

/**
 * The rows of one collection, top to bottom, and how deep each one is nested; without [depths] all are on the top
 * level. The rules are those of `modules/native-drag/ios/Outline.swift`: change both, and both tests.
 */
internal class Outline(val ids: List<String>, private val depths: List<Int> = emptyList()) {
  private fun depth(row: Int) = depths.getOrElse(row) { 0 }

  fun depthOf(id: String): Int = depth(ids.indexOf(id))

  /** The row and its subtasks; empty without the row. */
  fun block(id: String): List<String> {
    val at = ids.indexOf(id)
    return if (at < 0) emptyList() else ids.subList(at, end(at))
  }

  /** The outline without the row and its subtasks. */
  fun without(id: String): Outline {
    val at = ids.indexOf(id)
    if (at < 0) return this
    val rest = ids.indices - (at until end(at)).toSet()
    return Outline(rest.map(ids::get), rest.map(::depth))
  }

  /** Where the row is now. */
  fun placeOf(id: String): Landing? {
    val at = ids.indexOf(id)
    return if (at < 0) null else landing(end(at), parentAbove(at, depth(at)), depth(at))
  }

  /**
   * Where the row lands in [gap], counted in the rows [without] it: gap 0 is above the first one.
   *
   * The rows around the gap limit the level: at most one below the row above, and no shallower than the row below,
   * which would otherwise change its parent. Within that the row stays with its siblings, or else takes the
   * shallowest level, moved by [steps] levels.
   */
  fun landing(id: String, gap: Int, steps: Int): Landing {
    val rest = without(id)
    val deepest = if (gap > 0) rest.depth(gap - 1) + 1 else 0
    val shallowest = minOf(if (gap < rest.ids.size) rest.depth(gap) else 0, deepest)
    val now = placeOf(id)
    val isAmongSiblings = now != null && now.depth in shallowest..deepest && rest.parentAbove(gap, now.depth) == now.parent
    val depth = ((if (isAmongSiblings) now.depth else shallowest) + steps).coerceIn(shallowest, deepest)
    return rest.landing(gap, rest.parentAbove(gap, depth), depth)
  }

  /** Past the neighbour with the same parent, above (-1) or below (1); null without one. */
  fun step(id: String, direction: Int): Landing? {
    val at = ids.indexOf(id)
    if (at < 0) return null
    val depth = depth(at)
    val own = parentAbove(at, depth)
    if (direction < 0) {
      val above = (0 until at).lastOrNull { depth(it) <= depth } ?: return null
      return if (depth(above) == depth) landing(above, own, depth) else null
    }
    val below = end(at)
    return if (below < ids.size && depth(below) == depth) landing(end(below), own, depth) else null
  }

  /** The index after the row's last subtask. */
  private fun end(at: Int): Int = (at + 1 until ids.size).firstOrNull { depth(it) <= depth(at) } ?: ids.size

  /** The row that a row at [at] belongs to if it is [depth] deep. */
  private fun parentAbove(at: Int, depth: Int): String? =
    if (depth > 0) (0 until at).lastOrNull { depth(it) == depth - 1 }?.let(ids::get) else null

  private fun landing(at: Int, parent: String?, depth: Int) = Landing(ids.getOrNull(at), parent, depth)
}
