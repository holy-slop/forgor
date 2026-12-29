package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** A list of one-letter keys; capitals are fixed titles, and every row is 10 high. */
private class Fixture(keys: String) {
  val rows = Rows { 10 }
  val reorder = Reorder(rows)
  var revision = 0

  init {
    update(keys)
  }

  fun update(keys: String = rows.table.keys.joinToString(""), draggable: Boolean = true): Change {
    val list = keys.map(Char::toString)
    var title = ""
    val sections = list.map { if (it == it.uppercase()) null.also { _ -> title = it } else title }
    return reorder.update(list, sections, list.map { draggable }, revision)
  }

  fun answer(move: MoveRowEvent, keys: String = rows.table.keys.joinToString("")): Change {
    revision = move.id
    return update(keys)
  }

  /** Takes [key] and holds its centre at [centre]. */
  fun drag(key: String, centre: Int): Drag {
    val drag = reorder.start(rows.table.indexes.getValue(key), grab = 5f, finger = 0f)!!
    reorder.aim(centre)
    return drag
  }

  fun drop(key: String, centre: Int): MoveRowEvent {
    drag(key, centre)
    return reorder.drop()!!
  }

  /** The keys in the order they show in. */
  fun shown(): String {
    val drag = reorder.drag
    val table = rows.table
    return table.keys.indices
      .sortedBy { if (drag == null) table.tops[it] else table.shownTop(it, drag.from, drag.gap) }
      .joinToString("") { table.keys[it] }
  }
}

class ReorderTest {
  @Test
  fun `a drop names the row, its gap and the rows beside it`() {
    val list = Fixture("abcd")
    assertEquals(MoveRowEvent(1, "a", from = 0, to = 2, before = "b", after = "c"), list.drop("a", centre = 16))
    assertEquals("bacd", list.shown())
    assertFalse(list.reorder.drag!!.held)
  }

  @Test
  fun `at the ends of the list the gap has one neighbour`() {
    val first = Fixture("abc").drop("c", centre = -50)
    assertEquals(null to "a", first.before to first.after)
    val last = Fixture("abc").drop("a", centre = 500)
    assertEquals("c" to null, last.before to last.after)
  }

  @Test
  fun `a drop on its own place is no move`() {
    val list = Fixture("abc")
    list.drag("b", centre = 15)
    assertNull(list.reorder.drop())
    assertNull(list.reorder.drag)
  }

  @Test
  fun `the new order confirms the drop, and no row jumps`() {
    val list = Fixture("abcd")
    list.rows.measured("a", 30)
    val move = list.drop("a", centre = 46)
    assertEquals(3, move.to)
    val change = list.answer(move, "bcad")
    assertTrue(change.isConfirmed)
    assertNull(list.reorder.drag)
    val after = list.rows.table
    for ((row, key) in change.before.keys.withIndex()) {
      assertEquals(key, after.tops[after.indexes.getValue(key)], change.before.shownTop(row, change.ended!!.from, change.ended.gap))
    }
  }

  @Test
  fun `an order other than the plain move confirms too`() {
    // `b` is a subtask of `a` and goes along.
    val list = Fixture("abcd")
    assertTrue(list.answer(list.drop("a", centre = 26), "cabd").isConfirmed)
  }

  @Test
  fun `an answer without a new order rejects the drop`() {
    val list = Fixture("abc")
    val move = list.drop("a", centre = 16)
    val dragged = list.reorder.drag
    val change = list.answer(move)
    assertSame(dragged, change.ended)
    assertFalse(change.isConfirmed)
    assertEquals("abc", list.shown())
  }

  @Test
  fun `until the answer the dropped order stays`() {
    val list = Fixture("abc")
    list.drop("a", centre = 16)
    assertNull(list.update().ended)
    // Not draggable any more: too late for that to matter.
    assertNull(list.update(draggable = false).ended)
    assertEquals("bac", list.shown())
  }

  @Test
  fun `other rows changing do not confirm a drop`() {
    val list = Fixture("abcd")
    val move = list.drop("a", centre = 16)
    val change = list.update("abcxd")
    assertTrue(change.reordered)
    assertNull(change.ended)
    assertEquals("bacxd", list.shown())
    assertTrue(list.answer(move, "bacxd").isConfirmed)
  }

  @Test
  fun `a drop whose gap is gone goes back, because JavaScript refuses it`() {
    for (keys in listOf("axbcd", "xabcd", "acd", "bcd", "abxcd")) {
      val list = Fixture("abcd")
      val move = list.drop("a", centre = 16)
      val change = list.update(keys)
      assertNotNull(keys, change.ended)
      assertFalse(keys, change.isConfirmed)
      assertEquals(keys, list.shown())
      // Its answer, when it comes, changes nothing.
      assertNull(keys, list.answer(move).ended)
    }
  }

  @Test
  fun `the answer to an earlier move does not reject a newer one`() {
    val list = Fixture("abcd")
    val earlier = list.reorder.move(3, 2) // TalkBack's Move Up
    val drop = list.drop("a", centre = 16)
    assertTrue(drop.id > earlier.id)
    assertNull(list.answer(earlier).ended)
    assertEquals("bacd", list.shown())
    assertNotNull(list.answer(drop).ended)
  }

  @Test
  fun `two moves in a row`() {
    val list = Fixture("abc")
    val first = list.drop("a", centre = 16)
    // Not before the first is settled: its place is not certain yet.
    assertNull(list.reorder.start(2, grab = 0f, finger = 0f))
    assertTrue(list.answer(first, "bac").isConfirmed)

    val second = list.drop("a", centre = 26)
    assertEquals(MoveRowEvent(first.id + 1, "a", from = 1, to = 3, before = "c", after = null), second)
    assertNull(list.update().ended)
    assertTrue(list.answer(second, "bca").isConfirmed)
  }

  @Test
  fun `any change of the rows ends a drag, but not an answer or an equal list`() {
    val list = Fixture("abcd")
    val drag = list.drag("a", centre = 16)
    list.revision++
    assertNull(list.update().ended)
    val change = list.update("abcdx")
    assertSame(drag, change.ended)
    assertFalse(change.isConfirmed)
    assertNull(list.reorder.drag)
  }

  @Test
  fun `a drag ends when its row may not move any more or its section changes`() {
    val list = Fixture("abcd")
    list.drag("a", centre = 16)
    assertNotNull(list.update(draggable = false).ended)

    list.update()
    list.drag("a", centre = 16)
    val keys = list.rows.table.keys
    assertNotNull(list.reorder.update(keys, listOf("1", "1", "2", "2"), keys.map { true }, 0).ended)
  }

  @Test
  fun `titles and fixed rows are never taken`() {
    val list = Fixture("TabUc")
    assertNull(list.reorder.start(0, grab = 0f, finger = 0f))
    list.update(draggable = false)
    assertNull(list.reorder.start(1, grab = 0f, finger = 0f))
    list.update()
    list.drag("a", centre = 500)
    assertEquals("TbaUc", list.shown())
  }

  @Test
  fun `rows count with their estimated height until measured, and again in a new width`() {
    val rows = Rows { 10 }
    rows.forgetHeights(width = 400)
    rows.replace(listOf("a", "b", "c"))
    rows.measured("a", 30)
    rows.measured("b", 0) // its content is still to come
    assertEquals(listOf(0, 30, 40), rows.table.tops.toList())
    rows.forgetHeights(width = 400)
    assertEquals(listOf(0, 30, 40), rows.table.tops.toList())
    rows.forgetHeights(width = 800)
    assertEquals(listOf(0, 10, 20), rows.table.tops.toList())
  }
}
