package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Lists of rows 10 high from 0 down: a capital is the title of the column of that name, a small letter a card in it,
 * `-` its placeholder, and a space something that takes no drops.
 */
private class Board(private val shown: String) {
  val columns = HashMap<String, MutableList<String>>()
  private val rows = ArrayList<DropRow>()

  init {
    var column = ""
    shown.forEachIndexed { index, char ->
      if (char.isUpperCase()) column = char.toString()
      val cards = columns.getOrPut(column) { ArrayList() }
      val id = char.toString().takeIf { char.isLowerCase() }?.also(cards::add)
      if (char != ' ') rows += DropRow(id, column, index * 10f, index * 10f + 10, isPlaceholder = char == '-')
    }
  }

  val outlines get() = columns.mapValues { Outline(it.value) }

  /** `column:before @line` for card [id] held at [y]. */
  fun at(y: Float, id: String = "a"): String? =
    findTarget(rows, outlines, id, setOf(id), y, steps = 0)?.run { "$collection:${landing.before ?: "end"} @${this.y.toInt()}" }
}

class DropTargetTest {
  @Test
  fun `a card lands in the gap nearest to the finger, in whatever column that is`() {
    val board = Board("TabcDxyz")
    assertEquals("T:c @30", board.at(28f))
    assertEquals("T:end @40", board.at(38f))
    assertEquals("D:x @50", board.at(51f))
    assertEquals("D:y @60", board.at(58f))
    assertEquals("D:end @80", board.at(78f))
  }

  @Test
  fun `above and below everything it is the first and the last place`() {
    assertEquals("T:b @10", Board("Tbca").at(-100f))
    assertEquals("T:end @40", Board("Tabc").at(900f))
  }

  @Test
  fun `on a title it becomes the column's first`() {
    assertEquals("D:x @40", Board("TabDx").at(35f))
    assertEquals("T:b @10", Board("TabDx").at(5f))
  }

  @Test
  fun `an empty column takes it on its title, its placeholder and near them`() {
    val board = Board("TabD-Ex")
    assertEquals("D:end @40", board.at(35f))
    assertEquals("D:end @40", board.at(45f))
    assertEquals("E:x @60", board.at(55f))
  }

  @Test
  fun `a page with nothing but a placeholder takes it anywhere`() {
    assertEquals(":end @0", Board("-").at(700f))
    assertNull(Board(" ").at(5f))
  }

  @Test
  fun `a column that only holds the card itself counts as empty`() {
    assertEquals("D:end @20", Board("TDaEx").at(23f))
  }

  @Test
  fun `sideways one step is one indent, towards the end of the line`() {
    assertEquals(0, levelSteps(29f, 30f, isRtl = false))
    assertEquals(1, levelSteps(30f, 30f, isRtl = false))
    assertEquals(0, levelSteps(-29f, 30f, isRtl = false))
    assertEquals(-2, levelSteps(-65f, 30f, isRtl = false))
    assertEquals(2, levelSteps(-65f, 30f, isRtl = true))
  }

  @Test
  fun `the level follows the finger within what the neighbours allow`() {
    val tasks = mapOf("list" to Outline(listOf("a", "b", "c", "d"), listOf(0, 1, 0, 0)))
    val rows = listOf("a", "b", "c", "d").mapIndexed { i, id -> DropRow(id, "list", i * 10f, i * 10f + 10) }
    fun at(y: Float, steps: Int) = findTarget(rows, tasks, "d", setOf("d"), y, steps)!!.landing
    assertEquals(Landing("c", null, 0), at(19f, 0))
    assertEquals(Landing("c", "a", 1), at(19f, 1))
    assertEquals(Landing("c", "b", 2), at(21f, 2))
    assertEquals("the first subtask", Landing("b", "a", 1), at(9f, 0))
    assertEquals("of a task without any", Landing(null, "c", 1), at(29f, 1))
  }

  private val cards = mapOf("T" to Outline(listOf("a", "b", "c")), "D" to Outline(listOf("x")))

  @Test
  fun `a drop in place moves nothing, now or where it was lifted from`() {
    val home = Place("T", cards.getValue("T").placeOf("a")!!)
    fun stays(now: Map<String, Outline>, collection: String, before: String?) =
      stays("a", DropTarget(collection, Landing(before, null, 0), 0f), home, now)
    assertTrue(stays(cards, "T", "b"))
    assertFalse(stays(cards, "T", "c"))
    assertFalse(stays(cards, "D", "x"))
    // A sync moved it while it was held: letting go where it was must not undo that, nor where it is now.
    val synced = mapOf("T" to Outline(listOf("b", "c")), "D" to Outline(listOf("a", "x")))
    assertTrue(stays(synced, "T", "b"))
    assertTrue(stays(synced, "D", "x"))
    assertFalse(stays(synced, "D", null))
  }

  @Test
  fun `the page turns soon at an edge, again only after a while, and not after leaving it`() {
    val pages = PageTurner(width = 400f, edge = 32f)
    fun turns(x: Float, vararg times: Long) = times.filter { pages.hold(x, it) != 0 }
    assertEquals(emptyList<Long>(), turns(200f, 0, 1000))
    assertEquals(listOf(1300L, 2250L), turns(390f, 1000, 1200, 1300, 1400, 2150, 2250, 2400))
    assertEquals(emptyList<Long>(), turns(200f, 2500))
    assertEquals(emptyList<Long>(), turns(390f, 2600, 2800))
    assertEquals(1, pages.hold(390f, 2900))
    assertEquals(0, pages.hold(10f, 3000))
    assertEquals(-1, pages.hold(10f, 3300))
  }

  @Test
  fun `where a dropped row comes to rest before the new order is there`() {
    // Up, or into another list: at the line. Down: what is below its old place moves up.
    assertEquals(100f, restingTop(line = 100f, oldTop = 200f, height = 50f, isSameGap = false))
    assertEquals(300f, restingTop(line = 300f, oldTop = null, height = 50f, isSameGap = false))
    assertEquals(250f, restingTop(line = 300f, oldTop = 200f, height = 50f, isSameGap = false))
    assertEquals(200f, restingTop(line = 250f, oldTop = 200f, height = 50f, isSameGap = true))
  }
}
