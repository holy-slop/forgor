package expo.modules.forgorcompose

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** A move JavaScript has to accept or refuse; it answers by raising the revision to [id]. */
internal data class MoveRowEvent(
  @Field val id: Int,
  @Field val key: String,
  @Field val from: Int,
  /** The gap before removal, between the rows [before] and [after]; null: an end of the list. */
  @Field val to: Int,
  @Field val before: String?,
  @Field val after: String?
) : Record {
  /** JavaScript refuses the move once this is false; the same rule is in `ReorderableList.tsx`. */
  fun fits(keys: List<String>) =
    keys.getOrNull(from) == key && keys.getOrNull(to - 1) == before && keys.getOrNull(to) == after
}

/** A row under a finger, or dropped and waiting for JavaScript's answer. */
internal class Drag(val key: String, val from: Int, val section: IntRange, val grab: Float, finger: Float) {
  /** Where the finger is, and with [grab] how far below the row's top it took the row. */
  var finger by mutableFloatStateOf(finger)
  var gap by mutableIntStateOf(from)

  /** Set by the drop. */
  var move by mutableStateOf<MoveRowEvent?>(null)
  val held: Boolean get() = move == null
}

/** What new props did: [reordered] says whether the keys are others than in [before], and [ended] is the drag that is over. */
internal class Change(val before: RowTable, val reordered: Boolean, val ended: Drag?, answered: Boolean) {
  /** JavaScript answered the drop with a new order. Otherwise the row of [ended] goes back to its place. */
  val isConfirmed = answered && reordered
}

/**
 * Which row is dragged and where it would drop, without anything on screen. The list keeps its order
 * during a drag, and after the drop until JavaScript has answered that very move.
 */
internal class Reorder(private val rows: Rows) {
  var drag by mutableStateOf<Drag?>(null)
    private set

  private var sections = emptyList<String?>()
  private var draggable = emptyList<Boolean>()
  private var lastId = 0

  private fun canDrag(row: Int) = draggable.getOrNull(row) == true

  /** Null: this row can't be dragged, or not now. */
  fun start(row: Int, grab: Float, finger: Float): Drag? {
    val section = sectionAround(sections, row)
    if (drag != null || !canDrag(row) || section == null) return null
    return Drag(rows.table.keys[row], row, section, grab, finger).also { drag = it }
  }

  /** Opens the gap for a dragged row whose centre is at [centre] in the content. */
  fun aim(centre: Int) {
    val drag = drag ?: return
    drag.gap = dropGap(rows.table.tops, rows.table.heights, centre, drag.from, drag.section)
  }

  /** Null: the row was dropped on its own place, and the drag is over. */
  fun drop(): MoveRowEvent? {
    val drag = drag ?: return null
    if (drag.gap == drag.from) {
      cancel()
      return null
    }
    return move(drag.from, drag.gap).also { drag.move = it }
  }

  fun cancel() {
    drag = null
  }

  fun move(from: Int, to: Int): MoveRowEvent {
    val keys = rows.table.keys
    return MoveRowEvent(++lastId, keys[from], from, to, keys.getOrNull(to - 1), keys.getOrNull(to))
  }

  /** How far [key] makes room for the dragged row. */
  fun roomFor(key: String): Int {
    val drag = drag ?: return 0
    val row = rows.table.indexes[key] ?: return 0
    return displacement(row, drag.from, drag.gap, rows.table.heights[drag.from])
  }

  fun update(keys: List<String>, sections: List<String?>, draggable: List<Boolean>, revision: Int): Change {
    this.sections = sections
    this.draggable = draggable
    val before = rows.table
    val reordered = keys != before.keys
    if (reordered) rows.replace(keys)

    val drag = drag
    val move = drag?.move
    val answered = move != null && revision >= move.id
    val goesOn = when {
      drag == null || answered -> false
      // Other rows changed first. The dropped order stays, unless the answer can only be a refusal now.
      move != null -> !reordered || move.fits(keys)
      // The row under the finger may be gone or elsewhere, and so may the gap.
      else -> !reordered && canDrag(drag.from) && sectionAround(sections, drag.from) == drag.section
    }
    if (!goesOn) this.drag = null
    return Change(before, reordered, ended = drag.takeUnless { goesOn }, answered)
  }
}
