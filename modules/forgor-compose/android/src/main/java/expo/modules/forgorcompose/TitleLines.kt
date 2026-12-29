package expo.modules.forgorcompose

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** Stands in an otherwise empty field, where Backspace deletes it. Without it the keyboard would report nothing. */
internal const val ZWSP = "\u200B"

/** One press of Return may arrive as the keyboard's action and as a newline, but not this far apart. */
private const val ONE_PRESS_MILLIS = 30L

internal data class TitleEvent(
  /** Counts the events. */
  @Field val n: Int,
  @Field val move: Int,
  @Field val line: Int,
  /** `text`: something was typed. `return` and `moved` (by JavaScript) end the line. Or `focus`, `blur`. */
  @Field val kind: String,
  /** What was typed since the line began: so many letters deleted from the end, then these added. */
  @Field val deleted: Int,
  @Field val added: String
) : Record

/**
 * The titles typed into one field that goes from row to row. The user doesn't wait for JavaScript, so the
 * field runs ahead and JavaScript (titleLines.ts) follows. The rules:
 *
 * - The field counts the lines. Return ends one and starts the next in the same callback, so whatever the
 *   keyboard sends next is already the next title.
 * - An event tells what was typed in the line, never the title that makes: the field may only have guessed
 *   what was there. A blank row counts as one more letter to delete. After that the letters of the row
 *   above follow, in the same line.
 * - JavaScript replays the events in order on the real rows, as if each had come at once. Only it says
 *   which row is where: [name] gives the row at a line, after `used` deleted letters, and the title it had
 *   there. The field puts what was typed since on top of that.
 * - Lines can end up without a row: Return on a blank title ends editing. What is typed there is dropped,
 *   as it would be if the field had gone at once.
 * - JavaScript's own moves (a tap, the add button) are no answer to a Return. They raise `move`, and the
 *   lines start at 0 again. Events of the move before still count for the rows they were typed in.
 *
 * The functions return what the field must hold instead of what it holds, or null.
 */
internal class TitleLines(private val now: () -> Long, private val report: (TitleEvent) -> Unit) {
  private data class Place(val move: Int, val line: Int, val used: Int)

  private var count = 0

  /** Where the user is, and the title that was there, as far as the field knows. */
  private var place = Place(-1, 0, 0)
  private var title = ""

  /** So many of its letters nobody has touched. */
  private var kept = 0
  private var text = ""

  /** The titles above, the nearest last: JavaScript tells one with the row, and Return adds the title it ends. */
  private val above = ArrayList<String>()

  /** The row that shows the field. */
  private var named = place
  private var namedTitle = ""

  /** The ends of lines JavaScript may not know of. */
  private val ends = ArrayList<TitleEvent>()

  private var isFocused = false

  private var returnedBy: Return? = null
  private var returnedAt = 0L

  private enum class Return { Action, Newline }

  val move get() = place.move

  val isBlank get() = text.isEmpty()

  /** What the row that has the field shows instead of it: its own title, when the user is already past it. */
  val shown: String?
    get() {
      if (place == named) return null
      val end = ends.find { it.move == named.move && it.line == named.line } ?: return ""
      val deleted = end.deleted - named.used
      return if (deleted > namedTitle.length) "" else namedTitle.take(cut(namedTitle, deleted)) + end.added
    }

  /** What JavaScript may not know yet, for reading it without waiting for the events. */
  fun pending(): List<TitleEvent> = ends + event(count, "text")

  private val held get() = text.ifEmpty { ZWSP }

  private fun event(n: Int, kind: String) =
    TitleEvent(n, place.move, place.line, kind, place.used + title.length - kept, text.substring(kept))

  private fun tell(kind: String) {
    val event = event(++count, kind)
    if (kind == "return" || kind == "moved") ends += event
    report(event)
  }

  private fun start(at: Place, title: String) {
    place = at
    this.title = title
    kept = title.length
    text = title
  }

  private fun passBlank() = start(place.copy(used = place.used + title.length + 1), above.removeLastOrNull() ?: "")

  /** How much of a title is left without [deleted] letters. Half a surrogate pair is no letter. */
  private fun cut(title: String, deleted: Int): Int {
    val end = title.length - deleted
    return if (end > 0 && title[end - 1].isHighSurrogate()) end - 1 else end
  }

  /** JavaScript shows the field in this row. */
  fun name(move: Int, line: Int, used: Int, title: String, above: String?): String? {
    val row = Place(move, line, used)
    val isNew = row != named
    val isMove = move > place.move
    if (isMove && place.move >= 0) tell("moved")
    if (isNew) {
      named = row
      namedTitle = title
    }
    ends.removeAll { if (it.move == move) it.line < line else it.move != move - 1 }
    if (!isMove && line != place.line) return null
    if (isNew || row == place) {
      this.above.clear()
      above?.let { this.above += it }
    }
    if (!isNew) return null
    val before = text
    var deleted = 0
    var added = ""
    if (isMove) {
      returnedBy = null
    } else {
      deleted = place.used + this.title.length - kept - used
      added = text.substring(kept)
    }
    start(row, title)
    while (deleted > this.title.length) {
      deleted -= this.title.length + 1
      passBlank()
    }
    kept = cut(this.title, deleted)
    text = this.title.take(kept) + added
    return held.takeIf { isMove || text != before }
  }

  /** The user changed the field, which now holds [raw]. */
  fun edited(raw: String): String? {
    val typed = raw.filterNot { it == '\n' || it == ZWSP[0] }
    if (raw.contains('\n')) return returned(Return.Newline, typed)
    if (raw.isEmpty() && text.isEmpty()) {
      passBlank()
      tell("text")
      return held
    }
    if (typed != text) {
      change(typed)
      tell("text")
    }
    return if (raw.isEmpty()) held else null
  }

  private fun change(next: String) {
    kept = minOf(kept, text.commonPrefixWith(next).length)
    text = next
  }

  /** The keyboard's Return key, which is an action and puts nothing into the text. */
  fun go(): String = returned(Return.Action, text)

  private fun returned(by: Return, typed: String): String {
    val at = now()
    val isSamePress = typed.isEmpty() && returnedBy != null && returnedBy != by && at - returnedAt < ONE_PRESS_MILLIS
    returnedBy = by
    returnedAt = at
    if (isSamePress) return held
    change(typed)
    tell("return")
    above += text
    start(Place(place.move, place.line + 1, 0), "")
    return held
  }

  /** JavaScript changed the title of this row. */
  fun write(move: Int, line: Int, used: Int, title: String): String? {
    if (Place(move, line, used) != place) return null
    change(title)
    return held
  }

  /** Compose reports "unfocused" before the field first has the focus. That is no blur. */
  fun focused(isFocused: Boolean) {
    if (isFocused == this.isFocused) return
    this.isFocused = isFocused
    tell(if (isFocused) "focus" else "blur")
  }
}
