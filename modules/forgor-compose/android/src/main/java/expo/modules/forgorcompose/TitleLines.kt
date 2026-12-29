package expo.modules.forgorcompose

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** Stands in an otherwise empty field, where Backspace deletes it. Without it the keyboard would report nothing. */
internal const val ZWSP = "\u200B"

/** One press of Return may arrive as the keyboard's action and as a newline, but not this far apart. */
private const val ONE_PRESS_MILLIS = 30L

internal data class TitleEvent(
  @Field val line: Int,
  /** `text`: it changed. The others end the line: `return`, `backspace` (it was blank), `moved` (by JavaScript). */
  @Field val kind: String,
  /** What the line started with. */
  @Field val base: String,
  @Field val text: String
) : Record

/**
 * The titles typed into one field, one after the other. Return ends a line and starts the next one in the
 * same callback, so whatever the keyboard sends next is already the next title. JavaScript follows: it
 * makes the new row and assigns it the next line, by number. By then the user may be lines ahead.
 *
 * The functions return what the field must hold instead of what it holds, or null.
 */
internal class TitleLines(private val now: () -> Long, private val report: (TitleEvent) -> Unit) {
  /** The line being typed, and the one whose row shows the field. */
  var line = -1
    private set
  private var assigned = -1

  var base = ""
    private set
  var text = ""
    private set

  /** The title above [line], if it is known: JavaScript tells it with the row, and after a Return it is the title just ended. */
  private var above: String? = null
  private val ended = HashMap<Int, String>()

  private var returnedBy: Return? = null
  private var returnedAt = 0L

  private enum class Return { Action, Newline }

  /** What the row that has the field shows instead of it: its own title, when the user is already past it. */
  val shown: String? get() = ended[assigned]

  private val held get() = text.ifEmpty { ZWSP }

  private fun tell(kind: String) = report(TitleEvent(line, kind, base, text))

  private fun start(line: Int, title: String, above: String?): String {
    this.line = line
    this.above = above
    base = title
    text = title
    return held
  }

  private fun end(kind: String, next: String, above: String?): String {
    tell(kind)
    ended[line] = text
    return start(line + 1, next, above)
  }

  /** JavaScript shows the field in the row of this line. */
  fun assign(line: Int, title: String, above: String?): String? {
    if (line == this.line) this.above = above
    if (line == assigned) return null
    assigned = line
    ended.keys.removeAll { it < line }
    if (line < this.line) return null
    if (line > this.line) {
      if (this.line >= 0) tell("moved")
      returnedBy = null
      return start(line, title, above)
    }
    if (title == base) return null
    val typed = text != base
    val before = text
    if (text.startsWith(base)) text = title + text.substring(base.length)
    base = title
    if (typed) tell("text")
    return held.takeIf { text != before }
  }

  /** The user changed the field, which now holds [raw]. */
  fun edited(raw: String): String? {
    val typed = raw.filterNot { it == '\n' || it == ZWSP[0] }
    if (raw.contains('\n')) return returned(Return.Newline, typed)
    if (raw.isEmpty() && text.isEmpty()) {
      val next = above
      // Of a row JavaScript has yet to answer for, only the title just ended is known.
      return if (next != null || line == assigned) end("backspace", next ?: "", above = null) else held
    }
    if (typed != text) {
      text = typed
      tell("text")
    }
    return if (raw.isEmpty()) held else null
  }

  /** The keyboard's Return key, which is an action and puts nothing into the text. */
  fun go(): String? = returned(Return.Action, text)

  private fun returned(by: Return, title: String): String {
    val at = now()
    val isSamePress = title.isEmpty() && returnedBy != null && returnedBy != by && at - returnedAt < ONE_PRESS_MILLIS
    returnedBy = by
    returnedAt = at
    if (isSamePress) return held
    text = title
    return end("return", next = "", above = title)
  }

  /** JavaScript changed the title it knows as [line]. */
  fun write(line: Int, title: String): String? {
    if (line != this.line) return null
    text = title
    return held
  }
}
