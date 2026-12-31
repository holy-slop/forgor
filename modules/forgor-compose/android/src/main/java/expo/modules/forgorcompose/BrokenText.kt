package expo.modules.forgorcompose

/** An edit that put line breaks into a text. */
internal class BrokenText(
  /** The whole text without them, as after Return. */
  val joined: String,
  /** What the breaks make of it, trimmed and without the blank ones: a paste, if there are several. */
  val lines: List<String>
)

internal val BREAK = Regex("\r\n|[\n\u000B\u000C\r\u0085\u2028\u2029]")

/** What was selected before an edit. */
internal data class Selected(val start: Int, val end: Int)

/** The same in the text without [ZWSP], which [TitleLines] goes by. */
internal fun selectedIn(text: CharSequence, start: Int, end: Int): Selected {
  fun plain(at: Int) = at - text.subSequence(0, at).count { it == ZWSP[0] }
  return Selected(plain(start), plain(end))
}

/**
 * What an edit from [old] to [now] broke into lines, or null if it put no line break in. Only what it put in
 * counts: a title from elsewhere may have a line break of its own. A Return is one line, wherever in the text,
 * and so is a word with one behind it, as dictation and some keyboards send it: there the breaks at the end of
 * what was put in part nothing. Behind several lines they do: whole lines were pasted in front of the text behind
 * the caret, or over a text that ends like them. lineEdit.ts has the same rule.
 *
 * What was put in is the difference. If it replaced something [selected], that says it exactly, also when the
 * pasted text ends like the old one.
 */
internal fun brokenText(old: String, now: String, selected: Selected? = null): BrokenText? {
  val replaced = selected?.takeIf {
    it.start < it.end && it.end <= old.length && now.length >= old.length - (it.end - it.start) &&
      now.startsWith(old.substring(0, it.start)) && now.endsWith(old.substring(it.end))
  }
  val start = replaced?.start ?: old.commonPrefixWith(now).length
  val end = if (replaced != null) old.length - replaced.end else old.substring(start).commonSuffixWith(now.substring(start)).length
  val head = now.substring(0, start)
  val tail = now.substring(now.length - end)
  val parts = now.substring(start, now.length - end).split(BREAK).toMutableList()
  if (parts.size == 1) return null
  val joined = head + parts.joinToString("") + tail
  val count = parts.size
  while (parts.size > 1 && parts.last().isBlank()) parts.removeAt(parts.lastIndex)
  parts[0] = head + parts[0]
  if (parts.size < count && parts.count { it.isNotBlank() } > 1) parts += tail else parts[parts.lastIndex] += tail
  return BrokenText(joined, parts.map { it.trim() }.filter { it.isNotEmpty() })
}
