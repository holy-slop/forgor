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
        lines = TitleLines({ now }) { events += listOf(">", it.n, it.move, it.line, it.kind, it.deleted, it.added).joinToString("\t") }
        holds = ""
        continue
      }
      now += 60
      when (words[0]) {
        "name" -> lines.name(words[1].toInt(), words[2].toInt(), words[3].toInt(), words[4], words[5].takeIf { it != "-" })
        "focus" -> null.also { lines.focused(true) }
        else -> when (words[1]) {
          "|" -> lines.go()
          "<" -> holds.dropLast(1).let { holds = it; lines.edited(it) }
          else -> (holds + words[1]).let { holds = it; lines.edited(it) }
        }
      }?.let { holds = it }
      played += listOf("=", holds.replace(ZWSP, "."), lines.shown ?: "-").joinToString("\t")
      played += events
      events.clear()
    }
    assertTrue(recorded.size > 500)
    assertEquals(recorded.joinToString("\n"), played.joinToString("\n"))
  }
}
