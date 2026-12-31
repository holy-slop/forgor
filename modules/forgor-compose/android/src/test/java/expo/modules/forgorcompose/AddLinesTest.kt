package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddLinesTest {
  private val events = ArrayList<AddEvent>()
  private var now = 0L
  private val lines = AddLines({ now }) { events += it }

  /** What the field holds after each letter, as the keyboard sends it: "\n" is the action, "|" a newline in the text. */
  private var held = ""
  private fun type(keys: String) = keys.forEach {
    now += 40
    when (it) {
      '\n' -> { lines.go(); held = lines.text }
      '|' -> edit(held + "\n")
      '<' -> edit(held.dropLast(1))
      else -> edit(held + it)
    }
  }

  private fun edit(raw: String) {
    held = lines.edited(raw) ?: raw
  }

  private val added get() = events.filter { it.kind == "return" }.map { it.text }

  @Test
  fun `each Return is a line, and the letters after it are the next`() {
    type("sub a\nsub b\nsu")
    assertEquals(listOf("sub a", "sub b"), added)
    assertEquals("su", held)
    assertEquals(events.indices.map { it + 1 }, events.map { it.n })
    assertEquals(listOf(0, 1), events.filter { it.kind == "return" }.map { it.line })
  }

  @Test
  fun `Return as a newline`() {
    type("a b|c|")
    assertEquals(listOf("a b", "c"), added)
    assertEquals("", held)
  }

  @Test
  fun `letters in one batch with the newline`() {
    type("sub a")
    edit("sub a\ns")
    assertEquals("s", held)
    type("ub b\n")
    assertEquals(listOf("sub a", "sub b"), added)
  }

  @Test
  fun `each line of pasted text is one, and the field is empty again`() {
    type("a")
    edit("a\nb\nc")
    assertEquals(listOf("a", "b", "c"), added)
    assertEquals("", held)
    edit("milk\r\n and eggs\n\n - ham\u2028")
    assertEquals(listOf("milk", "and eggs", "- ham"), added.drop(3))
    assertEquals("", held)
    assertEquals(listOf(0, 1, 2, 3, 4, 5), events.filter { it.kind == "return" }.map { it.line })
  }

  @Test
  fun `one pasted line with a line break is added, as with Return`() {
    edit("milk\r\n")
    assertEquals(listOf("milk"), added)
    assertEquals("", held)
    type("x")
    edit("x\ny\n")
    assertEquals(listOf("x", "y"), added.drop(1))
    assertEquals("", held)
  }

  @Test
  fun `one press as action and newline is one Return`() {
    type("a\n")
    now += 5
    edit("\n")
    assertEquals(listOf("a"), added)
    assertEquals("", held)
    now += 100
    edit("\n")
    assertEquals(listOf("a", ""), added)
  }

  @Test
  fun `what JavaScript hasn't heard can be read`() {
    type("a\nb\nc")
    assertEquals(listOf("a", "b", "c"), lines.pending().map { it.text })
    lines.heard(events.first { it.kind == "return" }.n)
    assertEquals(listOf("b", "c"), lines.pending().map { it.text })
    lines.heard(events.last().n)
    assertEquals(listOf("text"), lines.pending().map { it.kind })
  }

  @Test
  fun `a suggestion takes only what it was chosen for`() {
    type("worx")
    held = lines.use(0, "wor") ?: held
    assertEquals("x", held)
    type("y")
    assertEquals(AddEvent(events.size, 0, 1, "text", "xy"), events.last())
  }

  @Test
  fun `a suggestion after Backspace, after another text and after Return`() {
    type("wor<")
    assertEquals("", lines.use(0, "wor"))
    held = ""
    type("new")
    assertNull(lines.use(0, "wor"))
    type("\nwor")
    assertNull(lines.use(0, "wor"))
    assertEquals("wor", lines.text)
    assertEquals(3, lines.pending().last().uses)
  }

  @Test
  fun `focus is told when it changes`() {
    lines.focused(false)
    lines.focused(true)
    lines.focused(true)
    lines.focused(false)
    assertEquals(listOf("focus", "blur"), events.map { it.kind })
  }
}
