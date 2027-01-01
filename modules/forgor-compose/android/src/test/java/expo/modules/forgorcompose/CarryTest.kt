package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A card of the first of three pages, 400 wide, under a finger that came down at 350, 300: 18 from the edge zone. */
class CarryTest {
  private val cards = mapOf(
    "T" to Outline(listOf("a", "b", "c")), "D" to Outline(listOf("x", "y")), "E" to Outline(emptyList())
  )
  private val carry = carry(350f)
  private fun carry(x: Float) =
    Carry("b", Place("T", cards.getValue("T").placeOf("b")!!), x, 300f, still = 10f, PageTurner(width = 400f, edge = 32f))

  /** Holds the finger at [x] from [from] until just after the first turn is due. Gives the turns. */
  private fun Carry.holdAt(x: Float, from: Long, isRtl: Boolean = false) =
    listOf(turn(x, from, isRtl), turn(x, from + 200, isRtl), turn(x, from + 260, isRtl))

  private fun target(collection: String, before: String?) = DropTarget(collection, Landing(before, null, 0), 0f)
  private val onNextPage = target("D", "y")
  private fun Carry.drops(target: DropTarget?, x: Float, y: Float = 300f, now: Map<String, Outline> = cards) = isDrop(target, x, y, now)

  @Test
  fun `a finger that stayed where it was drops nothing, whatever a sync moved under it`() {
    assertFalse(carry.drops(target("T", null), 350f))
    assertFalse(carry.drops(target("T", null), 356f, 307f))
    assertFalse("another column", carry.drops(onNextPage, 350f, 305f))
    assertTrue(carry.drops(target("T", null), 350f, 310f))
  }

  @Test
  fun `after a turn a drop near the start counts`() {
    // 12 to the edge, the page turns, and back a little so that it doesn't turn again.
    assertEquals(listOf(0, 0, 1), carry(357f).run {
      holdAt(369f, 1000).also { assertTrue(drops(onNextPage, 364f)) }
    })
    // To the edge and back to the very same spot.
    carry.holdAt(390f, 1000)
    assertEquals(0, carry.turn(350f, 1300, false))
    assertTrue(carry.drops(onNextPage, 350f))
    assertTrue("into an empty column", carry.drops(target("E", null), 350f))
  }

  @Test
  fun `back on the first page, or if there was none to turn to, a finger near the start only held it`() {
    carry.holdAt(390f, 1000)
    carry.holdAt(10f, 2000)
    assertFalse(carry.drops(target("T", null), 350f))
    assertTrue(carry.drops(target("T", null), 200f))
  }

  @Test
  fun `a scrolled list brings other rows under a finger that stayed`() {
    carry.hasScrolled = true
    assertTrue(carry.drops(target("T", null), 350f))
  }

  @Test
  fun `nothing below, or its own place, is no drop, also after a turn`() {
    assertFalse(carry.drops(null, 200f))
    assertFalse(carry.drops(target("T", "c"), 200f))
    carry.holdAt(390f, 1000)
    assertFalse(carry.drops(target("T", "c"), 200f))
    // A sync has put it there meanwhile.
    val synced = mapOf("T" to Outline(listOf("a", "c")), "D" to Outline(listOf("x", "b", "y")))
    assertFalse(carry.drops(onNextPage, 200f, now = synced))
  }

  @Test
  fun `a row lifted beside the edge turns no page until the finger has moved`() {
    val carry = carry(380f)
    assertEquals(listOf(0, 0, 0), carry.holdAt(389f, 1000))
    assertEquals(listOf(0, 0, 1), carry.holdAt(391f, 2000))
  }

  @Test
  fun `the page on the left is the next one where text runs to the left`() {
    assertEquals(listOf(0, 0, -1), carry.holdAt(10f, 1000))
    assertEquals(listOf(0, 0, 1), carry(350f).holdAt(10f, 1000, isRtl = true))
    assertEquals(listOf(0, 0, -1), carry(350f).holdAt(390f, 1000, isRtl = true))
  }

  @Test
  fun `it is put back when its row has gone or dragging ends, and not when it only changed its column`() {
    assertTrue(carry.goesOn(true, cards))
    assertFalse(carry.goesOn(false, cards))
    assertFalse(carry.goesOn(true, mapOf("T" to Outline(listOf("a", "c")))))
    assertTrue(carry.goesOn(true, mapOf("T" to Outline(listOf("a")), "D" to Outline(listOf("b")))))
  }

  @Test
  fun `it ends once, so a dropped row isn't cancelled as well`() {
    assertTrue(carry.isHeld)
    assertTrue(carry.end())
    assertFalse(carry.isHeld)
    assertFalse(carry.end())
  }
}
