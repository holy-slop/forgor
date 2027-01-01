package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The calls that whole cases of typing make, recorded by titleTyping.android.test.tsx: there the app's own
 * JavaScript runs against a port of [TitleLines], and checks what gets stored. Here the Kotlin must give
 * the same answers and events. After a change to both, run that test with `UPDATE_TITLE_CASES=1`.
 */
class TitleCasesTest {
  /** "uid~title~100": a new row shows right below it, and doesn't stay there; it has no subtasks. "?": more rows. */
  private fun rows(written: String) = written.split(';').filter { it.isNotEmpty() }.map { row ->
    if (row == "?") return@map RowAbove()
    val (uid, title, flags) = row.split('~')
    RowAbove(uid, title, flags[0] == '1', flags[1] == '1', flags[2] == '1')
  }

  @Test
  fun `the Kotlin answers as the port in the JavaScript test does`() {
    val recorded = javaClass.getResource("/titleCases.txt")!!.readText().trimEnd('\n').lines()
    val played = mutableListOf<String>()
    val events = mutableListOf<String>()
    var now = 0L
    var lines = TitleLines({ now }) {}
    var holds = ""

    for (call in recorded) {
      val words = call.split('\t')
      if (words[0] == "=" || words[0] == ">") continue
      played += call
      if (words[0] == "case") continue
      if (words[0] == "field") {
        lines = TitleLines({ now }) { events += listOf(">", it.n, it.move, it.line, it.kind, it.row ?: "-", it.text, it.to ?: "-").joinToString("\t") }
        holds = ""
        continue
      }
      when (words[0]) {
        "raw", "go" -> now += 300
        "held" -> now += 50
      }
      when (words[0]) {
        "name" -> lines.name(words[1].toInt(), words[2].toInt(), words[3], words[4], rows(words[5]), rows(words[6]), rows(words[7]), words[8] == "1", words[9])
        "focus" -> null.also { lines.focused(true) }
        "go" -> lines.go()
        else -> words[1].replace(".", ZWSP).replace("\\r", "\r").replace("\\n", "\n").let { holds = it; lines.edited(it) }
      }?.let { holds = it }
      played += listOf("=", holds.replace(ZWSP, "."), lines.shown ?: "-").joinToString("\t")
      played += events
      events.clear()
    }
    assertTrue(recorded.size > 500)
    assertEquals(recorded.joinToString("\n"), played.joinToString("\n"))
  }
}
