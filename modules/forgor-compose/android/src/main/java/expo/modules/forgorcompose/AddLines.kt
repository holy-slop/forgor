package expo.modules.forgorcompose

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal data class AddEvent(
  /** Counts the events. */
  @Field val n: Int,
  /** Counts the lines. */
  @Field val line: Int,
  /** How many [AddLines.use] had been done. */
  @Field val uses: Int,
  /** `text`: something was typed. `return`: the line is done, and the field is on the next. Or `focus`, `blur`. */
  @Field val kind: String,
  /** The whole line now. */
  @Field val text: String
) : Record

/**
 * What is typed into a field that adds something with Return (a tag, a subtask) and is empty again at once.
 * The user doesn't wait for JavaScript (addLines.ts), so the field empties itself in the callback of Return,
 * and whatever the keyboard sends next is already the next line.
 *
 * The functions return what the field must hold instead of what it holds, or null.
 */
internal class AddLines(private val now: () -> Long, private val report: (AddEvent) -> Unit) {
  private var count = 0
  private var line = 0
  private var uses = 0

  var text = ""
    private set

  /** The lines that JavaScript may not know of. */
  private val left = ArrayList<AddEvent>()

  private var isFocused = false

  private var returnedBy: Return? = null
  private var returnedAt = 0L

  private enum class Return { Action, Newline }

  private fun event(n: Int, kind: String) = AddEvent(n, line, uses, kind, text)

  /** For JavaScript to read without waiting for the events. The last one is the line that is still typed. */
  fun pending(): List<AddEvent> = left + event(count, "text")

  /** JavaScript knows of the events up to this one. */
  fun heard(n: Int) {
    left.removeAll { it.n <= n }
  }

  /** The user changed the field, which now holds [raw]. Before, [selected] was selected in its text. */
  fun edited(raw: String, selected: Selected? = null): String? {
    val broken = brokenText(text, raw, selected)
    if (broken == null) {
      type(raw)
      return null
    }
    // A keyboard that sends Return as a newline, and what followed it in the same batch: that is the next line.
    val next = if (text.isNotBlank() && raw.startsWith(text)) raw.substring(text.length) else ""
    val rest = BREAK.matchAt(next, 0)?.let { next.substring(it.value.length) }
    if (rest != null && (brokenText("", rest)?.lines.orEmpty().size < 2)) {
      done(Return.Newline)
      return if (rest.isEmpty()) text else edited(rest) ?: rest
    }
    // Every other line is from pasted text. Each is added, and the field is empty again.
    for (line in if (broken.lines.size > 1) broken.lines else listOf(broken.joined)) {
      type(line, isTold = false)
      done(Return.Newline)
    }
    return text
  }

  private fun type(typed: String, isTold: Boolean = true) {
    if (typed == text) return
    text = typed
    if (isTold) report(event(++count, "text"))
  }

  /** The keyboard's Return key, which is an action and puts nothing into the text. */
  fun go() = done(Return.Action)

  private fun done(by: Return) {
    val at = now()
    val isSamePress = text.isEmpty() && returnedBy != null && returnedBy != by && at - returnedAt < ONE_PRESS_MILLIS
    returnedBy = by
    returnedAt = at
    if (isSamePress) return
    val event = event(++count, "return")
    left += event
    line++
    text = ""
    report(event)
  }

  /** JavaScript used [used], the beginning of this line, for something else: a suggestion was chosen. What was typed since stays. */
  fun use(line: Int, used: String): String? {
    uses++
    if (line != this.line) return null
    val rest = when {
      text.startsWith(used) -> text.substring(used.length)
      used.startsWith(text) -> ""
      else -> text
    }
    return rest.takeIf { it != text }?.also { text = it }
  }

  /** Compose reports "unfocused" before the field first has the focus. That is no blur. */
  fun focused(isFocused: Boolean) {
    if (isFocused == this.isFocused) return
    this.isFocused = isFocused
    report(event(++count, if (isFocused) "focus" else "blur"))
  }
}
