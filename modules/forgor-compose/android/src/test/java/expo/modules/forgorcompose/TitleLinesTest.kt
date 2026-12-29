package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A field as the keyboard sees it, with the caret always at the end. */
private class Field(title: String = "", above: String? = null) {
  val events = mutableListOf<String>()
  var now = 1000L
  val lines = TitleLines(now = { now }) { events += "${it.move}.${it.line} ${it.kind} -${it.deleted} +${it.added}" }
  var holds = ""

  init {
    name(0, 0, 0, title, above)
  }

  private fun write(text: String?) {
    if (text != null) holds = text
  }

  /** JavaScript names the row that has the field. */
  fun name(move: Int, line: Int, used: Int, title: String, above: String? = null) = write(lines.name(move, line, used, title, above))

  fun raw(text: String) {
    holds = text
    write(lines.edited(text))
  }

  fun type(keys: String) = keys.forEach {
    now += 60
    when (it) {
      '<' -> raw(holds.dropLast(1))
      '|' -> go()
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
    assertEquals(listOf("0.0 text -0 +a", "0.0 text -0 +ab", "0.0 text -0 +a", "0.0 text -0 +"), field.take())
  }

  @Test
  fun `an event tells what was typed since the line began, not the title`() {
    val field = Field("Milk")
    field.type("s")
    field.type("<<")
    field.type("k")
    // In the middle, as an autocorrection or a moved caret does it.
    field.raw("Mink")
    field.raw("")
    assertEquals(
      listOf("0.0 text -0 +s", "0.0 text -0 +", "0.0 text -1 +", "0.0 text -1 +k", "0.0 text -2 +nk", "0.0 text -4 +"),
      field.take()
    )
  }

  @Test
  fun `Return ends the line in the same callback, and what is typed next belongs to the next one`() {
    val field = Field("Milk")
    field.go()
    assertEquals(ZWSP, field.holds)
    assertEquals("Milk", field.lines.shown)
    field.type("eg")
    assertEquals(listOf("0.0 return -0 +", "0.1 text -0 +e", "0.1 text -0 +eg"), field.take())
    // JavaScript comes with the new row: nothing to write, so the keyboard notices nothing.
    val held = field.holds
    assertNull(field.lines.name(0, 1, 0, "", "Milk"))
    assertEquals(held, field.holds)
    assertNull(field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `a whole word and its Return before JavaScript has answered end a line of their own`() {
    val field = Field("Milk")
    field.type("|egg|ham")
    assertEquals("Milk", field.lines.shown)
    field.name(0, 1, 0, "", "Milk")
    assertEquals("egg", field.lines.shown)
    field.name(0, 2, 0, "", "egg")
    assertNull(field.lines.shown)
    assertEquals(ZWSP + "ham", field.holds)
  }

  @Test
  fun `a newline from a hardware keyboard or the clipboard is a Return and never part of the title`() {
    val field = Field("Milk")
    field.type("\n")
    assertEquals(ZWSP, field.holds)
    field.raw("oat\nmeal")
    assertEquals(listOf("0.0 return -0 +", "0.1 return -0 +oatmeal"), field.take())
  }

  @Test
  fun `the action and the newline of one Return end one line`() {
    val field = Field("Milk")
    field.go()
    field.raw(field.holds + "\n")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0.0 return -0 +"), field.take())
    field.type("egg\n")
    field.take()
    field.go()
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `two presses of Return are two, on whichever keyboard`() {
    val field = Field("Milk")
    field.type("||")
    assertEquals(listOf("0.0 return -0 +", "0.1 return -0 +"), field.take())
    val other = Field("Milk")
    other.go()
    other.now += 200
    other.raw(other.holds + "\n")
    assertEquals(listOf("0.0 return -0 +", "0.1 return -0 +"), other.take())
  }

  @Test
  fun `Backspace on a blank row goes on in the title above at once, as one more letter deleted`() {
    val field = Field("", above = "Call")
    field.type("<")
    assertEquals("Call", field.holds)
    assertEquals("", field.lines.shown)
    field.type("<m")
    assertEquals(listOf("0.0 text -1 +", "0.0 text -2 +", "0.0 text -2 +m"), field.take())
    assertNull(field.lines.name(0, 0, 1, "Call", null))
    assertNull(field.lines.shown)
    assertEquals("Calm", field.holds)
  }

  @Test
  fun `a wrong guess followed by deletions costs the real title as many letters`() {
    // The new row is below the subtasks of "Parent", so the title above it is "Sub".
    fun stalled(keys: String) = Field("Parent").apply {
      type("|<$keys")
      take()
      name(0, 1, 1, "Sub", "Parent")
    }
    assertEquals("Sub", stalled("").holds)
    assertEquals("Su", stalled("<").holds)
    assertEquals("S", stalled("<<").holds)
    assertEquals("Sux", stalled("<x").holds)
    assertEquals("Suby", stalled("x<y").holds)
    // Back on the letter the guess has there.
    assertEquals("Sut", stalled("<t").holds)
    assertEquals(ZWSP, stalled("<<<").holds)
    assertEquals("Parent", stalled("<<<<").holds)
    assertEquals("Pareny", stalled("<<<<<y").holds)
    // It has reported what was typed, so there is nothing to put right.
    assertEquals(emptyList<String>(), stalled("<x").take())
  }

  @Test
  fun `a guess shorter than the real title swallows no Backspace`() {
    val field = Field("a")
    field.type("|<<<<")
    assertEquals(ZWSP, field.holds)
    assertEquals("0.1 text -4 +", field.take().last())
    field.name(0, 1, 1, "Water", "a")
    assertEquals("Wa", field.holds)

    // And without any guess.
    val unknown = Field("")
    unknown.type("<<x")
    unknown.name(0, 0, 1, "Phone")
    assertEquals("Phonx", unknown.holds)
  }

  @Test
  fun `the row that was left shows its own title, also one the field had guessed wrong`() {
    val field = Field("Parent")
    field.type("|<<y|z")
    assertEquals("Parent", field.lines.shown)
    field.name(0, 1, 0, "", "Sub")
    assertEquals("", field.lines.shown)
    field.name(0, 1, 1, "Sub", "Parent")
    assertEquals("Suy", field.lines.shown)
    field.name(0, 2, 0, "", "Suy")
    assertNull(field.lines.shown)
    assertEquals(ZWSP + "z", field.holds)
  }

  @Test
  fun `deleting never splits a pair of surrogates`() {
    val field = Field("a\uD83D\uDE00")
    field.raw("a\uD83D\uDE01")
    assertEquals(listOf("0.0 text -2 +\uD83D\uDE01"), field.take())
    val guess = Field("ab")
    guess.type("|<<")
    guess.name(0, 1, 1, "x\uD83D\uDE00")
    assertEquals("x", guess.holds)
  }

  @Test
  fun `Return can be taken back before JavaScript has made the row`() {
    val field = Field("Milk", above = "Bread")
    field.type("|<s")
    assertEquals("Milks", field.holds)
    field.name(0, 1, 0, "", "Milk")
    field.name(0, 1, 1, "Milk", "Bread")
    assertEquals("Milks", field.holds)
    field.type("<<<<<<")
    assertEquals("Bread", field.holds)
  }

  @Test
  fun `a move by JavaScript starts afresh, whatever the field has counted by itself`() {
    val field = Field("Milk")
    field.type("|x")
    field.take()
    // The user tapped "Call". The number is not the one the field gave to the line of "x".
    field.name(1, 0, 0, "Call", "Milk")
    assertEquals("Call", field.holds)
    assertNull(field.lines.shown)
    assertEquals(listOf("0.1 moved -0 +x"), field.take())
    field.type("s")
    assertEquals(listOf("1.0 text -0 +s"), field.take())
    field.name(2, 0, 0, "")
    assertEquals(ZWSP, field.holds)
  }

  @Test
  fun `props that say the same again change nothing, and typed text stays`() {
    val field = Field("Milk")
    field.type("s")
    field.take()
    assertNull(field.lines.name(0, 0, 0, "Milk", "above"))
    assertEquals("Milks", field.holds)
    field.type("|")
    field.take()
    // Still the old row, rendered for another reason.
    assertNull(field.lines.name(0, 0, 0, "Milk", "above"))
    assertEquals("Milks", field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `JavaScript can read what it has not been told yet, and what it has asked for no more`() {
    fun Field.pending() = lines.pending().map { "${it.move}.${it.line} ${it.kind} -${it.deleted} +${it.added}" }
    val field = Field("Milk")
    field.type("s|egg|h")
    assertEquals(listOf("0.0 return -0 +s", "0.1 return -0 +egg", "0.2 text -0 +h"), field.pending())
    field.name(0, 1, 0, "", "Milks")
    assertEquals(listOf("0.1 return -0 +egg", "0.2 text -0 +h"), field.pending())
    field.name(1, 0, 0, "Call")
    // Until the next move, as JavaScript may not have heard of these.
    assertEquals(listOf("0.1 return -0 +egg", "0.2 moved -0 +h", "1.0 text -0 +"), field.pending())
    field.name(2, 0, 0, "Bread")
    assertEquals(listOf("1.0 moved -0 +", "2.0 text -0 +"), field.pending())
  }

  @Test
  fun `JavaScript writes the title of the row the user is in only`() {
    val field = Field("Call tomorrow")
    field.type("!")
    assertEquals("Call", field.lines.write(0, 0, 0, "Call"))
    field.holds = "Call"
    field.take()
    field.type("s")
    assertEquals(listOf("0.0 text -9 +s"), field.take())
    assertEquals(ZWSP, field.lines.write(0, 0, 0, ""))
    field.type("|x")
    assertNull(field.lines.write(0, 0, 0, "Late"))
    assertNull(field.lines.write(1, 1, 0, "Late"))
  }

  @Test
  fun `being unfocused before the first focus is no blur`() {
    val field = Field("Milk")
    field.lines.focused(false)
    assertEquals(emptyList<String>(), field.take())
    field.lines.focused(true)
    field.lines.focused(true)
    field.lines.focused(false)
    field.lines.focused(false)
    assertEquals(listOf("0.0 focus -0 +", "0.0 blur -0 +"), field.take())
  }
}
