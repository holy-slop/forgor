package expo.modules.forgorcompose

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.OptimizedRecord

/** Stands in an otherwise empty field, where Backspace deletes it. Without it the keyboard would report nothing. */
internal const val ZWSP = "\u200B"

/** One press of Return may arrive as the keyboard's action and as a newline, but not this far apart. */
internal const val ONE_PRESS_MILLIS = 30L

/** A row that Backspace can reach. */
@OptimizedRecord
data class RowAbove(
  /** None: there are more rows, which the field isn't told of. */
  @Field val uid: String? = null,
  @Field val title: String = "",
  /** A new row made with Return here shows right below this one, not below its subtasks. */
  @Field val isNextHere: Boolean = false,
  /** And it is still there once it has been left. */
  @Field val staysHere: Boolean = false,
  /** Backspace doesn't delete it once it is empty: it has subtasks. */
  @Field val isKept: Boolean = false
) : Record

internal data class TitleEvent(
  /** Counts the events. */
  @Field val n: Int,
  @Field val move: Int,
  @Field val line: Int,
  /**
   * `text`: something was typed. `return`, `up` and `moved` (by JavaScript) leave the row. `ask`: may it be
   * deleted? Or `focus`, `blur`.
   */
  @Field val kind: String,
  /** The row it was typed in: its uid, or "+move.line" of a new one JavaScript hasn't named yet. */
  @Field val row: String?,
  /** Its whole title now. */
  @Field val text: String,
  /** The row that `up` went to. */
  @Field val to: String?
) : Record

/**
 * The titles typed into one field that goes from row to row. The user doesn't wait for JavaScript, so the
 * field runs ahead and JavaScript (titleLines.ts) follows. The rules:
 *
 * - The field guesses nothing. With every row JavaScript tells what the screen has above it ([name]): where
 *   Backspace leads from there, from a new row made there, and from that one's place once it is left.
 * - Return goes to a new row, Backspace in a blank one to the row above, in the same callback. So whatever
 *   the keyboard sends next is already the next title. Each raises `line`.
 * - Backspace in an emptied row that has a title stored deletes it, and goes up as from a new one. Not while the
 *   key is held ([DeletePace]), nor if it [RowAbove.isKept]: then nothing happens. A card stays, too, and
 *   JavaScript [asks].
 * - Several pasted lines are the same: each is a title, with a Return behind it but for the last one. The user
 *   ends up at the end of that one. ([brokenText] tells a paste from a Return.)
 * - An event names its row and gives the whole title. JavaScript stores it in that row or in none.
 * - Backspace into a row the field wasn't told of does nothing until JavaScript has answered. The user
 *   may not have noticed, so Return doesn't end editing then: an emptied title comes back and is followed
 *   by a new row, as if Backspace had left it, and a new row stays.
 * - The field can end up in no row: Return on a blank title ends editing. What is typed there is dropped,
 *   as it would be if the field had gone at once.
 * - JavaScript's own moves (a tap, the add button) are no answer to an event. They raise `move`, and the
 *   lines start at 0 again. Events of the move before still count for the rows they were typed in.
 *
 * The functions return what the field must hold instead of what it holds, or null.
 */
internal class TitleLines(private val now: () -> Long, private val report: (TitleEvent) -> Unit) {
  private data class Place(val move: Int, val line: Int)

  /** `null` in a list: rows the field knows nothing about. */
  private class Row(var id: String, var title: String, val isNextHere: Boolean = true, val staysHere: Boolean = true, var isKept: Boolean = false) {
    /** The title it has stored. None: it is new. */
    var saved = title

    /** The rows above, nearest last; those above a new row made here; and the same once that one has been left. */
    var above: List<Row?> = emptyList()
    var next: List<Row?>? = null
    var kept: List<Row?>? = null
  }

  private val pace = DeletePace(now)

  /** Backspace in an emptied row asks before it deletes. */
  var asks = false

  private var count = 0

  /** Where the user is. */
  private var place = Place(-1, 0)
  private var row: Row? = null

  /** The title the row had then. */
  private var arrived = ""

  /** Backspace should have left the row, but the field didn't know where to. */
  private var isStuck = false

  /** The row that shows the field. */
  private var named = place

  /** The events that left a row and that JavaScript may not know of. */
  private val left = ArrayList<TitleEvent>()

  private var isFocused = false

  private var returnedBy: Return? = null
  private var returnedAt = 0L

  private enum class Return { Action, Newline }

  private val text get() = row?.title ?: ""

  private val held get() = text.ifEmpty { ZWSP }

  val move get() = place.move

  val isBlank get() = text.isEmpty()

  /** What the row that has the field shows instead of it: its own title, when the user is already past it. */
  val shown: String?
    get() = if (place == named) null else left.find { it.move == named.move && it.line == named.line }?.text ?: ""

  /** What JavaScript may not know yet, for reading it without waiting for the events. */
  fun pending(): List<TitleEvent> = left + event(count, "text")

  private fun event(n: Int, kind: String, to: String? = null) =
    TitleEvent(n, place.move, place.line, kind, row?.id, text, to)

  private fun tell(kind: String, to: String? = null) {
    val event = event(++count, kind, to)
    if (kind == "return" || kind == "up" || kind == "moved") left += event
    report(event)
  }

  private fun goTo(at: Place, row: Row?) {
    place = at
    this.row = row
    arrived = text
    isStuck = false
  }

  /** JavaScript shows the field in this row. [stored]: its title there, which [title] isn't if the user had begun to change it. */
  fun name(move: Int, line: Int, uid: String, title: String, above: List<RowAbove>, next: List<RowAbove>, kept: List<RowAbove>, isKept: Boolean = false, stored: String = title): String? {
    val at = Place(move, line)
    val isNew = at != named
    val isMove = move > place.move
    if (isMove && place.move >= 0) tell("moved")
    named = at
    left.removeAll { if (it.move == move) it.line < line else it.move != move - 1 }
    if (!isMove && at != place) return null

    val before = text
    val current = row
    if (isMove) returnedBy = null
    val target = if (isMove || current == null || (current.id != uid && !current.id.startsWith("+"))) {
      Row(uid, title).also { it.saved = stored; goTo(at, it) }
    } else {
      if (isNew) {
        // Right after Return, what is typed belongs behind the title. Any other row has its whole title here.
        if (current.id == newId(at)) current.title = title + current.title
        else if (current.title == arrived) current.title = title
        current.id = uid
        current.saved = stored
        arrived = title
      }
      current
    }
    target.isKept = isKept
    val known = hashMapOf(uid to target)
    fun rowsOf(list: List<RowAbove>) = list.map { told ->
      told.uid?.let { known.getOrPut(it) { Row(it, told.title, told.isNextHere, told.staysHere, told.isKept) } }
    }
    target.above = rowsOf(above)
    target.next = rowsOf(next)
    target.kept = rowsOf(kept)
    return held.takeIf { isMove || text != before }
  }

  private fun newId(at: Place) = "+${at.move}.${at.line}"

  /**
   * The user changed the field, which now holds [raw]. Before, [selected] was selected in its text. [isRepeat]: a
   * real keyboard's key is held.
   */
  fun edited(raw: String, selected: Selected? = null, isRepeat: Boolean = false): String? {
    val plain = raw.filterNot { it == ZWSP[0] }
    val broken = brokenText(text, plain, selected)
    if (row != null && broken != null && broken.lines.size > 1) return pasted(broken.lines)
    val typed = (broken?.joined ?: plain).filterNot { it == '\n' }
    if (broken != null || '\n' in raw) return returned(Return.Newline, typed)
    val row = row ?: return held.takeIf { raw != ZWSP }
    if (raw.isEmpty() && row.title.isEmpty()) return backspace(row, pace.deleted(0, isRepeat))
    if (typed.length < text.length) pace.deleted(text.characters() - typed.characters(), isRepeat) else pace.stop()
    if (typed != row.title) {
      row.title = typed
      tell("text")
    }
    return if (raw.isEmpty()) held else null
  }

  /** Several lines at once: each goes on to the next as if the user had typed it and Return, only faster. */
  private fun pasted(lines: List<String>): String {
    for (line in lines.dropLast(1)) returned(Return.Newline, line)
    row?.title = lines.last()
    tell("text")
    return held
  }

  /** Backspace in a blank row. */
  private fun backspace(from: Row, isHeld: Boolean): String {
    if (from.saved.isBlank()) return up(from)
    if (isHeld || from.isKept) return held
    if (!asks) return up(from)
    tell("ask")
    return held
  }

  private fun up(from: Row): String {
    val to = from.above.lastOrNull()
    if (to == null && from.above.isNotEmpty() && place != named) {
      isStuck = true
      return held
    }
    tell("up", to?.id)
    from.title = from.saved
    if (to != null) {
      to.above = from.above.dropLast(1)
      if (to.next == null) to.next = if (to.isNextHere) to.above + to else listOf(null)
      if (to.kept == null) to.kept = if (to.staysHere) to.above + to else listOf(null)
    }
    goTo(place.copy(line = place.line + 1), to)
    return held
  }

  /** The keyboard's Return key, which is an action and puts nothing into the text. */
  fun go(): String = returned(Return.Action, text)

  private fun returned(by: Return, typed: String): String {
    pace.stop()
    val at = now()
    val isSamePress = typed.isEmpty() && returnedBy != null && returnedBy != by && at - returnedAt < ONE_PRESS_MILLIS
    returnedBy = by
    returnedAt = at
    val from = row
    if (isSamePress || from == null) return held
    from.title = typed
    if (isStuck && typed.isBlank()) {
      isStuck = false
      from.title = from.saved
      if (from.title.isBlank()) return held
    }
    tell("return")
    val next = place.copy(line = place.line + 1)
    goTo(next, if (from.title.isBlank()) null else rowBelow(from, newId(next)))
    return held
  }

  private fun rowBelow(from: Row, id: String): Row {
    from.saved = from.title
    val kept = from.kept.orEmpty()
    // The row itself, if it is a new one, goes to its own place now.
    if (kept.lastOrNull() === from) from.above = kept.dropLast(1)
    // What these had below them has changed.
    for (above in from.above) {
      above?.next = null
      above?.kept = null
    }
    return Row(id, "").also {
      it.above = from.next.orEmpty()
      it.next = kept + it
      it.kept = it.next
    }
  }

  /** JavaScript changed the title of this row. */
  fun write(move: Int, line: Int, title: String): String? {
    if (Place(move, line) != place) return null
    row?.title = title
    return held
  }

  /** Compose reports "unfocused" before the field first has the focus. That is no blur. */
  fun focused(isFocused: Boolean) {
    if (isFocused == this.isFocused) return
    this.isFocused = isFocused
    tell(if (isFocused) "focus" else "blur")
  }
}

private fun String.characters() = codePointCount(0, length)
