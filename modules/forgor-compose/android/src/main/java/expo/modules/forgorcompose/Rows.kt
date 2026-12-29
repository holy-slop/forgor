package expo.modules.forgorcompose

/** Where every row lies in the content while nothing moves, in pixels. */
internal class RowTable(val keys: List<String>, val heights: IntArray) {
  val tops = IntArray(heights.size)
  val indexes = HashMap<String, Int>(keys.size)

  init {
    var top = 0
    for (row in heights.indices) {
      tops[row] = top
      top += heights[row]
      indexes[keys[row]] = row
    }
  }

  /** Where [row] shows while the one at [from] is in [gap]. */
  fun shownTop(row: Int, from: Int, gap: Int): Int =
    if (row == from) gapTop(tops, heights, from, gap) else tops[row] + displacement(row, from, gap, heights[from])
}

/** The rows JavaScript asked for, with the height each last had, or [estimatedHeight] until it has been measured. */
internal class Rows(private val estimatedHeight: () -> Int) {
  private val measured = HashMap<String, Int>()
  private var width = 0
  private var isStale = false

  var table = RowTable(emptyList(), IntArray(0))
    get() {
      if (isStale) replace(field.keys)
      return field
    }
    private set

  fun heightOf(key: String) = measured[key] ?: estimatedHeight()

  fun replace(keys: List<String>) {
    isStale = false
    table = RowTable(keys, IntArray(keys.size) { heightOf(keys[it]) })
    measured.keys.retainAll(table.indexes.keys)
  }

  fun measured(key: String, height: Int) {
    // A row whose content is still to come has no height; a placeholder without one would never fill the screen.
    if (height > 0 && measured.put(key, height) != height) isStale = true
  }

  /** Text wraps differently in another width. */
  fun forgetHeights(width: Int) {
    if (width == this.width) return
    if (this.width > 0) {
      measured.clear()
      isStale = true
    }
    this.width = width
  }
}
