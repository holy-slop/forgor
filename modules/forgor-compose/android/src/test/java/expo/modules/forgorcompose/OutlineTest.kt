package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same cases as in `modules/native-drag/ios-tests/UnitTests/OutlineTests.swift`. */
class OutlineTest {
  // Cherry has the subtask Pip.
  private val o = Outline(listOf("Apple", "Banana", "Cherry", "Pip", "Date"), listOf(0, 0, 0, 1, 0))

  private fun check(id: String, gap: Int, steps: Int, before: String?, under: String?, depth: Int) =
    assertEquals("$id in gap $gap by $steps", Landing(before, under, depth), o.landing(id, gap, steps))

  @Test
  fun `a block is the row with its subtasks`() {
    assertEquals(listOf("Cherry", "Pip"), o.block("Cherry"))
    assertEquals(listOf("Pip"), o.block("Pip"))
    assertEquals(listOf("Date"), o.block("Date"))
    assertEquals(emptyList<String>(), o.block("Fig"))
  }

  @Test
  fun `between two top-level rows`() {
    check("Date", gap = 2, steps = 0, before = "Cherry", under = null, depth = 0)
    check("Date", gap = 2, steps = -3, before = "Cherry", under = null, depth = 0)
    check("Date", gap = 2, steps = 1, before = "Cherry", under = "Banana", depth = 1)
    check("Date", gap = 2, steps = 5, before = "Cherry", under = "Banana", depth = 1)
  }

  @Test
  fun `above a subtask only its level fits`() {
    check("Date", gap = 3, steps = 0, before = "Pip", under = "Cherry", depth = 1)
    check("Date", gap = 3, steps = -2, before = "Pip", under = "Cherry", depth = 1)
  }

  @Test
  fun `below a subtask every level fits`() {
    check("Date", gap = 4, steps = 0, before = null, under = null, depth = 0)
    check("Date", gap = 4, steps = 1, before = null, under = "Cherry", depth = 1)
    check("Date", gap = 4, steps = 2, before = null, under = "Pip", depth = 2)
  }

  @Test
  fun `in place it keeps its level until moved sideways`() {
    check("Pip", gap = 3, steps = 0, before = "Date", under = "Cherry", depth = 1)
    check("Pip", gap = 3, steps = -1, before = "Date", under = null, depth = 0)
  }

  @Test
  fun `the first row is never a subtask`() {
    check("Cherry", gap = 0, steps = 1, before = "Apple", under = null, depth = 0)
  }

  @Test
  fun `a step swaps with the neighbour on the same level`() {
    assertEquals(Landing("Banana", null, 0), o.step("Cherry", -1))
    assertEquals(Landing(null, null, 0), o.step("Cherry", 1))
    assertEquals("past Cherry's subtask", Landing("Date", null, 0), o.step("Banana", 1))
  }

  @Test
  fun `a step without a neighbour`() {
    assertNull(o.step("Apple", -1))
    assertNull(o.step("Pip", 1))
    assertNull(o.step("Pip", -1))
    assertNull(o.step("Date", 1))
  }
}
