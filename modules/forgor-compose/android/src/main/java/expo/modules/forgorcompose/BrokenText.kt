package expo.modules.forgorcompose

/** An edit that put line breaks into a text. */
internal class BrokenText(
  /** The whole text without them, as after Return. */
  val joined: String,
  /** What the breaks make of it, trimmed and without the blank ones: a paste, if there are several. */
  val lines: List<String>
)

internal val BREAK = Regex("\r\n|[\n\u000B\u000C\r\u0085\u2028\u2029]")

/**
 * What an edit from [old] to [now] broke into lines, or null if it put no line break in. Only what it put in
 * counts: a title from elsewhere may have a line break of its own. A Return is one line, wherever in the text,
 * and so is a word with one behind it, as dictation and some keyboards send it: the breaks at the end of what
 * was put in part nothing, and the text behind the caret goes to the last line. lineEdit.ts has the same rule.
 */
internal fun brokenText(old: String, now: String): BrokenText? {
  val start = old.commonPrefixWith(now).length
  val end = old.substring(start).commonSuffixWith(now.substring(start)).length
  val head = now.substring(0, start)
  val tail = now.substring(now.length - end)
  val parts = now.substring(start, now.length - end).split(BREAK).toMutableList()
  if (parts.size == 1) return null
  val joined = head + parts.joinToString("") + tail
  while (parts.size > 1 && parts.last().isBlank()) parts.removeAt(parts.lastIndex)
  parts[0] = head + parts[0]
  parts[parts.lastIndex] += tail
  return BrokenText(joined, parts.map { it.trim() }.filter { it.isNotEmpty() })
}
