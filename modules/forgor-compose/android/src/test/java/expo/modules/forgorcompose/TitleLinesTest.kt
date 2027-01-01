package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private val Unknown = RowAbove()

/** "Milk" is the title and, in lower case, the uid. */
private fun row(title: String, isNextHere: Boolean = true, staysHere: Boolean = true, isKept: Boolean = false) =
  RowAbove(title.lowercase(), title, isNextHere, staysHere, isKept)

/** A field as the keyboard sees it, with the caret always at the end. */
private class Field(title: String = "", vararg above: RowAbove) {
  val events = mutableListOf<String>()
  var now = 1000L
  val lines = TitleLines(now = { now }) { events += show(it) }
  var holds = ""

  init {
    name(0, 0, title, *above)
  }

  private fun show(event: TitleEvent) = event.run { "$move.$line $kind $row '$text'" + (to?.let { " to $it" } ?: "") }

  fun pending() = lines.pending().map(::show)

  private fun write(text: String?) {
    if (text != null) holds = text
  }

  /** JavaScript names the row that has the field. A new one made there goes right below it. */
  fun name(move: Int, line: Int, title: String, vararg above: RowAbove, uid: String = title.lowercase().ifEmpty { "new" }): String? {
    val kept = above.toList() + RowAbove(uid, title, isNextHere = true, staysHere = true)
    return lines.name(move, line, uid, title, above.toList(), kept, kept).also(::write)
  }

  fun raw(text: String) {
    holds = text
    write(lines.edited(text))
  }

  /** [pause]: between the keys. */
  fun type(keys: String, pause: Long = 300) = keys.forEach {
    now += pause
    when (it) {
      '<' -> raw(holds.dropLast(1))
      '|' -> go()
      else -> raw(holds + it)
    }
  }

  fun go() = write(lines.go())

  fun take() = events.toList().also { events.clear() }
}

/** The rules one by one. Whole cases of typing, with JavaScript's part, are in [TitleCasesTest]. */
class TitleLinesTest {
  @Test
  fun `a blank title is held as the placeholder character, which is never reported`() {
    val field = Field()
    assertEquals(ZWSP, field.holds)
    field.type("ab<<")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0.0 text new 'a'", "0.0 text new 'ab'", "0.0 text new 'a'", "0.0 text new ''"), field.take())
  }

  @Test
  fun `an event tells the row and its whole title, however it was changed`() {
    val field = Field("Milk")
    field.type("s")
    // In the middle, as an autocorrection or a moved caret does it.
    field.raw("Mink")
    // An emoji that the keyboard deletes as a whole.
    field.raw("Mink \uD83C\uDF89")
    field.raw("Mink ")
    field.raw("")
    assertEquals(
      listOf("Milks", "Mink", "Mink \uD83C\uDF89", "Mink ", "").map { "0.0 text milk '$it'" },
      field.take()
    )
  }

  @Test
  fun `Return ends the line in the same callback, and what is typed next belongs to the new row`() {
    val field = Field("Milk")
    field.go()
    assertEquals(ZWSP, field.holds)
    assertEquals("Milk", field.lines.shown)
    field.type("eg")
    assertEquals(listOf("0.0 return milk 'Milk'", "0.1 text +0.1 'e'", "0.1 text +0.1 'eg'"), field.take())
    // JavaScript comes with the new row: nothing to write, so the keyboard notices nothing.
    assertNull(field.name(0, 1, "", row("Milk")))
    assertNull(field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
    field.type("g")
    assertEquals(listOf("0.1 text new 'egg'"), field.take())
  }

  @Test
  fun `a whole word and its Return before JavaScript has answered make a row of their own`() {
    val field = Field("Milk")
    field.type("|egg|ham")
    assertEquals("Milk", field.lines.shown)
    field.name(0, 1, "", row("Milk"), uid = "e")
    assertEquals("egg", field.lines.shown)
    field.name(0, 2, "", row("Milk"), row("egg"), uid = "h")
    assertNull(field.lines.shown)
    assertEquals(ZWSP + "ham", field.holds)
  }

  @Test
  fun `a newline from a hardware keyboard is a Return and never part of the title, wherever the caret is`() {
    val field = Field("Milk")
    field.type("\n")
    assertEquals(ZWSP, field.holds)
    field.raw("oatmeal")
    field.raw("oat\nmeal")
    assertEquals(listOf("0.0 return milk 'Milk'", "0.1 text +0.1 'oatmeal'", "0.1 return +0.1 'oatmeal'"), field.take())
  }

  @Test
  fun `each pasted line is a title, and the user ends up in the last one`() {
    val field = Field("Milk")
    field.raw("Milk, 2\n\n oat\r\nham\n")
    assertEquals("ham", field.holds)
    val told = listOf("0.0 return milk 'Milk, 2'", "0.1 return +0.1 'oat'")
    assertEquals(told + "0.2 text +0.2 'ham'", field.take())
    assertEquals(told + "0.2 text +0.2 'ham'", field.pending())
    assertEquals("Milk, 2", field.lines.shown)
    // Backspace goes on up through them, as through typed ones.
    field.type("<<<<")
    assertEquals("oat", field.holds)
    field.name(0, 3, "oat", row("Milk, 2"), uid = "new")
    assertEquals("oat", field.holds)
  }

  @Test
  fun `pasted lines after the end of editing go nowhere`() {
    val field = Field("Milk")
    field.type("||")
    field.take()
    field.raw(ZWSP + "a\nb")
    assertEquals(ZWSP, field.holds)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `a line break that a title has from elsewhere is not taken for a paste`() {
    val field = Field("Milk\nBread")
    field.raw("Milk\nBreads")
    assertEquals(listOf("0.0 return milk\nbread 'MilkBreads'"), field.take())
  }

  @Test
  fun `a word that comes with its Return`() {
    val field = Field("Milk")
    field.raw("Milk and\n")
    field.raw(ZWSP + "oat\n")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0.0 return milk 'Milk and'", "0.1 return +0.1 'oat'"), field.take())
  }

  @Test
  fun `the action and the newline of one Return are one`() {
    val field = Field("Milk")
    field.go()
    field.raw(field.holds + "\n")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0.0 return milk 'Milk'"), field.take())
    field.type("egg\n")
    field.take()
    field.go()
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `two presses of Return are two, on whichever keyboard`() {
    val ends = listOf("0.0 return milk 'Milk'", "0.1 return +0.1 ''")
    val field = Field("Milk")
    field.type("||")
    assertEquals(ends, field.take())
    val other = Field("Milk")
    other.go()
    other.now += 200
    other.raw(other.holds + "\n")
    assertEquals(ends, other.take())
  }

  @Test
  fun `Backspace on a blank row goes to the row above at once, and says so`() {
    val field = Field("", row("Call"))
    field.type("<")
    assertEquals("Call", field.holds)
    assertEquals("", field.lines.shown)
    field.type("<m")
    assertEquals(listOf("0.0 up new '' to call", "0.1 text call 'Cal'", "0.1 text call 'Calm'"), field.take())
    assertNull(field.name(0, 1, "Call"))
    assertNull(field.lines.shown)
    assertEquals("Calm", field.holds)
  }

  @Test
  fun `on through the rows above, as many as it knows`() {
    val field = Field("", Unknown, row("A"), row("Bc"))
    field.type("<<<<<")
    assertEquals(ZWSP, field.holds)
    assertEquals("0.2 text a ''", field.take().last())
    // It doesn't guess what is above "A", so the Backspace does nothing until JavaScript has named that.
    field.type("<")
    assertEquals(ZWSP, field.holds)
    field.type("x")
    assertEquals(listOf("0.2 text a 'x'"), field.take())
    field.type("<")
    field.name(0, 2, "A", row("Z"))
    field.type("<")
    assertEquals("Z", field.holds)
  }

  @Test
  fun `Return after a Backspace that did nothing goes on from the row, with its title again`() {
    val field = Field("", Unknown, row("A"))
    field.type("<<<")
    field.take()
    field.type("|x")
    assertEquals(listOf("0.1 return a 'A'", "0.2 text +0.2 'x'"), field.take())
  }

  @Test
  fun `also when something was typed and deleted in between, and JavaScript has answered`() {
    val field = Field("", Unknown, row("A"))
    field.type("<<<x<")
    field.name(0, 1, "A", row("Z"))
    field.take()
    field.type("|")
    assertEquals(listOf("0.1 return a 'A'"), field.take())
  }

  @Test
  fun `in a new row the first Return does nothing then, and the second ends editing`() {
    val field = Field("", row("A", isNextHere = false))
    field.type("<|<")
    field.take()
    field.type("|x")
    assertEquals(listOf("0.2 text +0.2 'x'"), field.take())
    field.type("<||y")
    assertEquals(listOf("0.2 text +0.2 ''", "0.2 return +0.2 ''"), field.take())
  }

  @Test
  fun `a new row is where the screen shows it`() {
    // Below the subtasks, as in a list.
    val list = Field()
    val parent = row("Parent", isNextHere = false, staysHere = false)
    val below = listOf(parent, row("Sub"))
    list.lines.name(1, 0, "parent", "Parent", emptyList(), below, below)
    list.type("|<")
    assertEquals("Sub", list.holds)

    // Right below its row, as in "All", but below the subtasks once it has been left.
    fun all(keys: String) = Field().apply {
      lines.name(1, 0, "parent", "Parent", emptyList(), listOf(parent), below)
      type(keys)
    }
    assertEquals("Parent", all("|<").holds)
    assertEquals("x", all("|x|<").holds)
    assertEquals("Sub", all("|x|<<<").holds)
  }

  @Test
  fun `Backspace deletes an emptied row, and goes up from it as from a new one`() {
    val field = Field("Ab", row("Call"))
    field.type("<<<|")
    assertEquals(listOf("0.0 up ab '' to call", "0.1 return call 'Call'"), field.take().takeLast(2))
    // Up into the new row, "Call" and no further than that is known.
    field.type("<")
    assertEquals("Call", field.holds)
  }

  @Test
  fun `but not one with subtasks, and Return there ends editing`() {
    val field = Field("", row("Call"), row("Ab", isKept = true))
    field.type("<<<<<")
    assertEquals(listOf("0.0 up new '' to ab", "0.1 text ab 'A'", "0.1 text ab ''"), field.take())
    assertEquals(ZWSP, field.holds)
    field.type("x<|")
    assertEquals("0.1 return ab ''", field.take().last())
    // JavaScript says so of the row it names.
    field.lines.name(1, 0, "ab", "Ab", listOf(row("Call")), emptyList(), emptyList(), isKept = true)
    field.take()
    field.type("<<<")
    assertEquals("1.0 text ab ''", field.take().last())
    field.lines.name(1, 0, "ab", "Ab", listOf(row("Call")), emptyList(), emptyList(), isKept = false)
    field.type("<")
    assertEquals("Call", field.holds)
  }

  @Test
  fun `a held Backspace stops in the emptied row, and the next press deletes it`() {
    val field = Field("", row("Call"), row("Ab"))
    field.type("<<<<<<<<", pause = 50)
    assertEquals(listOf("0.0 up new '' to ab", "0.1 text ab 'A'", "0.1 text ab ''"), field.take())
    // One that comes late is still part of it.
    field.type("<", pause = 200)
    assertEquals(emptyList<String>(), field.take())
    field.type("<")
    assertEquals(listOf("0.1 up ab '' to call"), field.take())
    assertEquals("Call", field.holds)
  }

  @Test
  fun `a key that a real keyboard says is held deletes nothing either`() {
    val field = Field("A", row("Call"))
    field.type("<")
    field.now += 500
    assertEquals(ZWSP, field.lines.edited("", isRepeat = true))
    assertEquals(listOf("0.0 text a ''"), field.take())
  }

  @Test
  fun `a field that starts in an emptied row knows that it isn't new`() {
    val field = Field()
    field.lines.name(1, 0, "ab", "", listOf(row("Call")), emptyList(), emptyList(), isKept = true, stored = "Ab")
    field.take()
    field.type("<")
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `a card stays, and JavaScript asks`() {
    val field = Field("Ab", row("Call"))
    field.lines.asks = true
    field.type("<<<")
    assertEquals(ZWSP, field.holds)
    assertEquals("0.0 ask ab ''", field.take().last())
    // A new one goes at once.
    val new = Field("", row("Call"))
    new.lines.asks = true
    new.type("<")
    assertEquals("Call", new.holds)
  }

  @Test
  fun `Return on a blank title and Backspace at the top end editing, and what is typed then has no row`() {
    val field = Field("Milk")
    field.type("||x")
    assertEquals(ZWSP, field.holds)
    assertEquals(listOf("0.0 return milk 'Milk'", "0.1 return +0.1 ''"), field.take())
    val top = Field("")
    top.type("<x")
    assertEquals(ZWSP, top.holds)
    assertEquals(listOf("0.0 up new ''"), top.take())
    // JavaScript has found it another row.
    assertEquals("Call", top.name(0, 1, "Call"))
  }

  @Test
  fun `Return can be taken back before JavaScript has made the row`() {
    val field = Field("Milk", row("Bread"))
    field.type("|<s")
    assertEquals("Milks", field.holds)
    field.name(0, 1, "", row("Bread"), row("Milk"))
    field.name(0, 2, "Milk", row("Bread"))
    assertEquals("Milks", field.holds)
    field.type("<<<<<<")
    assertEquals("Bread", field.holds)
  }

  @Test
  fun `a refused Return leaves the row, and what was typed goes behind its title`() {
    val field = Field("Milk")
    field.type("|s")
    assertEquals("Milks", field.name(0, 1, "Milk"))
  }

  @Test
  fun `a new row that the field has come back to has its whole title in it when JavaScript names it`() {
    val field = Field("Milk")
    field.type("|fi|<<")
    field.name(0, 1, "", row("Milk"))
    assertNull(field.name(0, 3, "fi", row("Milk"), uid = "new"))
    assertEquals("f", field.holds)
  }

  @Test
  fun `a move by JavaScript starts afresh, whatever the field has counted by itself`() {
    val field = Field("Milk")
    field.type("|x")
    field.take()
    // The user tapped "Call". The number is not the one the field gave to the line of "x".
    field.name(1, 0, "Call", row("Milk"))
    assertEquals("Call", field.holds)
    assertNull(field.lines.shown)
    assertEquals(listOf("0.1 moved +0.1 'x'"), field.take())
    field.type("s")
    assertEquals(listOf("1.0 text call 'Calls'"), field.take())
    field.name(2, 0, "")
    assertEquals(ZWSP, field.holds)
  }

  @Test
  fun `props that say the same again change nothing, and typed text stays`() {
    val field = Field("Milk")
    field.type("s")
    field.take()
    assertNull(field.name(0, 0, "Milk", row("Above")))
    assertEquals("Milks", field.holds)
    field.type("|")
    field.take()
    // Still the old row, rendered for another reason.
    assertNull(field.name(0, 0, "Milk", row("Above")))
    assertEquals("Milks", field.lines.shown)
    assertEquals(emptyList<String>(), field.take())
  }

  @Test
  fun `rows that a sync adds above are known at once`() {
    val field = Field("", row("Call"))
    field.name(0, 0, "", row("Call"), row("Egg"))
    field.type("<")
    assertEquals("Egg", field.holds)
  }

  @Test
  fun `JavaScript can read what it has not been told yet, and what it has asked for no more`() {
    val field = Field("Milk")
    field.type("s|egg|h")
    assertEquals(listOf("0.0 return milk 'Milks'", "0.1 return +0.1 'egg'", "0.2 text +0.2 'h'"), field.pending())
    field.name(0, 1, "", row("Milks"))
    assertEquals(listOf("0.1 return +0.1 'egg'", "0.2 text +0.2 'h'"), field.pending())
    field.name(1, 0, "Call")
    // Until the next move, as JavaScript may not have heard of these.
    assertEquals(listOf("0.1 return +0.1 'egg'", "0.2 moved +0.2 'h'", "1.0 text call 'Call'"), field.pending())
    field.name(2, 0, "Bread")
    assertEquals(listOf("1.0 moved call 'Call'", "2.0 text bread 'Bread'"), field.pending())
  }

  @Test
  fun `JavaScript writes the title of the row the user is in only`() {
    val field = Field("Call tomorrow")
    field.type("!")
    assertEquals("Call", field.lines.write(0, 0, "Call"))
    field.holds = "Call"
    field.take()
    field.type("s")
    assertEquals(listOf("0.0 text call tomorrow 'Calls'"), field.take())
    assertEquals(ZWSP, field.lines.write(0, 0, ""))
    field.type("x|x")
    assertNull(field.lines.write(0, 0, "Late"))
    assertNull(field.lines.write(1, 1, "Late"))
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
    assertEquals(listOf("0.0 focus milk 'Milk'", "0.0 blur milk 'Milk'"), field.take())
  }
}
