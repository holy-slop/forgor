package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Test

/** Five rows of different heights; the section holds rows 1 to 3, between two fixed rows. */
private val HEIGHTS = intArrayOf(100, 40, 60, 80, 50)
private val TOPS = intArrayOf(0, 100, 140, 200, 280)
private val SECTION = 1..3

private fun gap(centre: Int, from: Int, section: IntRange = SECTION) =
  dropGap(TOPS, HEIGHTS, centre, from, section)

class ListMathTest {
  @Test
  fun `a row back on its place gives its own index`() {
    assertEquals(1, gap(centre = 120, from = 1))
    assertEquals(2, gap(centre = 170, from = 2))
    assertEquals(3, gap(centre = 240, from = 3))
  }

  @Test
  fun `the gap opens once the centre passes the middle of the next row`() {
    // Row 2 runs from 140 to 200, so its middle is at 170.
    assertEquals(1, gap(centre = 170, from = 1))
    assertEquals(3, gap(centre = 171, from = 1))
  }

  @Test
  fun `upwards the gap opens once the centre passes the middle of the row above`() {
    // Row 1 runs from 100 to 140, so its middle is at 120.
    assertEquals(2, gap(centre = 120, from = 2))
    assertEquals(1, gap(centre = 119, from = 2))
  }

  @Test
  fun `beyond the section the gap stays at its end`() {
    assertEquals(4, gap(centre = 100_000, from = 1))
    assertEquals(4, gap(centre = 100_000, from = 2))
    assertEquals(3, gap(centre = 100_000, from = 3))
    assertEquals(1, gap(centre = -100_000, from = 3))
    assertEquals(1, gap(centre = -100_000, from = 1))
  }

  @Test
  fun `a row alone in its section stays`() {
    assertEquals(2, gap(centre = 100_000, from = 2, section = 2..2))
    assertEquals(2, gap(centre = -100_000, from = 2, section = 2..2))
  }

  @Test
  fun `no scrolling in the middle`() {
    assertEquals(0f, edgeScroll(y = 500f, viewport = 1000f, edge = 100f, max = 20f), 0f)
    assertEquals(0f, edgeScroll(y = 100f, viewport = 1000f, edge = 100f, max = 20f), 0f)
    assertEquals(0f, edgeScroll(y = 900f, viewport = 1000f, edge = 100f, max = 20f), 0f)
  }

  @Test
  fun `full speed at the edges and beyond them`() {
    assertEquals(-20f, edgeScroll(y = 0f, viewport = 1000f, edge = 100f, max = 20f), 0f)
    assertEquals(-20f, edgeScroll(y = -50f, viewport = 1000f, edge = 100f, max = 20f), 0f)
    assertEquals(20f, edgeScroll(y = 1000f, viewport = 1000f, edge = 100f, max = 20f), 0f)
    assertEquals(20f, edgeScroll(y = 1050f, viewport = 1000f, edge = 100f, max = 20f), 0f)
  }

  @Test
  fun `the speed grows linearly inside the edge`() {
    assertEquals(-10f, edgeScroll(y = 50f, viewport = 1000f, edge = 100f, max = 20f), 0.001f)
    assertEquals(5f, edgeScroll(y = 925f, viewport = 1000f, edge = 100f, max = 20f), 0.001f)
  }

  @Test
  fun `in a viewport smaller than both edges the middle still rests`() {
    assertEquals(0f, edgeScroll(y = 60f, viewport = 120f, edge = 100f, max = 20f), 0f)
    assertEquals(-20f, edgeScroll(y = 0f, viewport = 120f, edge = 100f, max = 20f), 0f)
    assertEquals(20f, edgeScroll(y = 120f, viewport = 120f, edge = 100f, max = 20f), 0f)
  }

  @Test
  fun `a moving row pushes the rows between its place and the gap`() {
    // Row 1 dragged down behind row 3: rows 2 and 3 move up by its height.
    assertEquals(listOf(0, 0, -40, -40, 0), HEIGHTS.indices.map { displacement(it, from = 1, gap = 4, height = 40) })
    // Row 3 dragged up before row 1: rows 1 and 2 move down.
    assertEquals(listOf(0, 80, 80, 0, 0), HEIGHTS.indices.map { displacement(it, from = 3, gap = 1, height = 80) })
    // On its own place nothing moves.
    assertEquals(listOf(0, 0, 0, 0, 0), HEIGHTS.indices.map { displacement(it, from = 2, gap = 2, height = 60) })
  }

  @Test
  fun `the gap's place is where the row lands`() {
    assertEquals(240, gapTop(TOPS, HEIGHTS, from = 1, gap = 4)) // 280, less the 40 it leaves behind
    assertEquals(100, gapTop(TOPS, HEIGHTS, from = 3, gap = 1))
    assertEquals(140, gapTop(TOPS, HEIGHTS, from = 2, gap = 2))
  }

  @Test
  fun `a section is the run of neighbours with the same name`() {
    val sections = listOf(null, "a", "a", "b", "a", null)
    assertEquals(1..2, sectionAround(sections, 1))
    assertEquals(1..2, sectionAround(sections, 2))
    assertEquals(3..3, sectionAround(sections, 3))
    assertEquals(4..4, sectionAround(sections, 4))
    assertEquals(null, sectionAround(sections, 0))
    assertEquals(null, sectionAround(sections, 9))
  }
}
