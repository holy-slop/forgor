package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A field as the keyboard sees it, with the caret always at the end. */
private class Field(title: String = "", above: String? = null) {
  val events = mutableListOf<String>()
  var now = 1000L
  val lines = TitleLines(now = { now }) { events += "${it.line} ${it.kind} [${it.base}] ${it.text}" }
  var holds = ""

  init {
    assign(0, title, above)
  }

  private fun write(text: String?) {
    if (text != null) holds = text
  }

  fun assign(line: Int, title: String, above: String? = null) = write(lines.assign(line, title, above))

  fun raw(text: String) {
    holds = text
    write(lines.edited(text))
  }

  fun type(keys: String) = keys.forEach {
    now += 60
    when (it) {
      '<' -> raw(holds.dropLast(1))
      '|' -> go()
      '\n' -> raw(holds + it)
      else -> raw(holds + it)
    }
  }

  fun go() = write(lines.go())

  fun take() = events.toList().also { events.clear() }
}

class TitleLinesTest {
  @Test
  fun `a blank title is held as the placeholder character, which is never reported`() {
    val field = Field()
    assertEquals(ZWSP, field.holds)
    field.type("ab<<")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0 text [] a", "0 text [] ab", "0 text [] a", "0 text [] "), field.take())
  }

  @Test
  fun `Return ends the line in the same callback, and what is typed next belongs to the next one`() {
    val field = Field("Milk")
    field.go()
    assertEquals(ZWSP, field.holds)
    assertEquals("Milk", field.lines.shown)
    field.type("eg")
    assertEquals(listOf("0 return [Milk] Milk", "1 text [] e", "1 text [] eg"), field.take())
    // JavaScript comes with the new row: nothing to write, so the keyboard notices nothing.
    val held = field.holds
    assertNull(field.lines.assign(1, "", "Milk"))
    assertEquals(held, field.holds)
    assertNull(field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `a whole word and its Return before JavaScript has answered end a line of their own`() {
    val field = Field("Milk")
    field.type("|egg|ham")
    assertEquals("Milk", field.lines.shown)
    field.take()
    field.assign(1, "", "Milk")
    assertEquals("egg", field.lines.shown)
    field.assign(2, "", "egg")
    assertNull(field.lines.shown)
    assertEquals(ZWSP + "ham", field.holds)
  }

  @Test
  fun `a newline from a hardware keyboard or the clipboard is a Return and never part of the title`() {
    val field = Field("Milk")
    field.type("\n")
    assertEquals(ZWSP, field.holds)
    field.raw("oat\nmeal")
    assertEquals(listOf("0 return [Milk] Milk", "1 return [] oatmeal"), field.take())
  }

  @Test
  fun `the action and the newline of one Return end one line`() {
    val field = Field("Milk")
    field.go()
    field.raw(field.holds + "\n")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0 return [Milk] Milk"), field.take())
    field.type("egg\n")
    field.take()
    field.go()
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `two presses of Return are two, on whichever keyboard`() {
    val field = Field("Milk")
    field.type("||")
    assertEquals(listOf("0 return [Milk] Milk", "1 return [] "), field.take())
    val other = Field("Milk")
    other.go()
    other.now += 200
    other.raw(other.holds + "\n")
    assertEquals(listOf("0 return [Milk] Milk", "1 return [] "), other.take())
  }

  @Test
  fun `Backspace on a blank line continues the title above at once`() {
    val field = Field("", above = "Call")
    field.type("<")
    assertEquals("Call", field.holds)
    assertEquals("", field.lines.shown)
    field.type("<m")
    assertEquals(listOf("0 backspace [] ", "1 text [Call] Cal", "1 text [Call] Calm"), field.take())
    assertNull(field.lines.assign(1, "Call", null))
    assertEquals("Calm", field.holds)
  }

  @Test
  fun `a title above that JavaScript knew better is put right, with the letters typed meanwhile`() {
    val field = Field("", above = "Call")
    field.type("<x")
    field.take()
    field.assign(1, "Phone")
    assertEquals("Phonex", field.holds)
    assertEquals(listOf("1 text [Phone] Phonex"), field.take())

    val unknown = Field("")
    unknown.type("<x")
    unknown.assign(1, "Phone")
    assertEquals("Phonex", unknown.holds)
    // Untouched: only the field changes.
    val untouched = Field("")
    untouched.type("<")
    untouched.take()
    untouched.assign(1, "Phone")
    assertEquals("Phone", untouched.holds)
    assertEquals(emptyList<String>(), untouched.take())
  }

  @Test
  fun `Backspace in a line JavaScript has not assigned yet stops at its start`() {
    val field = Field("", above = "a")
    field.type("<<<<")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0 backspace [] ", "1 text [a] "), field.take())
  }

  @Test
  fun `Return can be taken back before JavaScript has made the row`() {
    val field = Field("Milk", above = "Bread")
    field.type("|<")
    assertEquals("Milk", field.holds)
    field.type("s")
    assertEquals(listOf("0 return [Milk] Milk", "1 backspace [] ", "2 text [Milk] Milks"), field.take())
    field.assign(1, "", "Milk")
    field.assign(2, "Milk", "Bread")
    assertEquals("Milks", field.holds)
    assertEquals(emptyList<String>(), field.take())
    // The title above is the assigned row's again.
    field.type("<<<<<<")
    assertEquals("Bread", field.holds)
  }

  @Test
  fun `JavaScript moves the field to another row`() {
    val field = Field("Milk")
    field.type("s")
    field.take()
    field.assign(1, "Call")
    assertEquals("Call", field.holds)
    assertEquals(listOf("0 moved [Milk] Milks"), field.take())
    assertNull(field.lines.shown)
    field.assign(2, "")
    assertEquals(ZWSP, field.holds)
  }

  @Test
  fun `props that say the same again change nothing, and typed text stays`() {
    val field = Field("Milk")
    field.type("s")
    field.take()
    assertNull(field.lines.assign(0, "Milk", "above"))
    assertEquals("Milks", field.holds)
    field.type("|")
    field.take()
    // Still the old row, rendered for another reason.
    assertNull(field.lines.assign(0, "Milk", "above"))
    assertEquals("Milks", field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `JavaScript writes the title of its own line only`() {
    val field = Field("Call tomorrow")
    assertEquals("Call", field.lines.write(0, "Call"))
    assertEquals(ZWSP, field.lines.write(0, ""))
    field.type("|x")
    assertNull(field.lines.write(0, "Late"))
  }
}
