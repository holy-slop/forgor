package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Test

private const val VISIBLE = 800

/** A page with one field, 80 high, that is typed in. */
class SteadyPlaceTest {
  private val steady = SteadyPlace()
  private var top = 0
  private var length = 0
  private var to = 0
  private var now = 1000L

  private val max get() = (length - VISIBLE).coerceAtLeast(0)
  private val onScreen get() = top - to

  private fun page(top: Int, to: Int, max: Int) {
    this.top = top
    this.to = to
    length = max + VISIBLE
    steady.begin(top.toFloat(), 80, Scrolled(to, max, VISIBLE))
  }

  private fun laidOut() {
    to += steady.laidOut(top.toFloat(), 80, Scrolled(to, max, VISIBLE), now)
  }

  /** Something above changes its height; the scroll position can't stay beyond the end. */
  private fun grow(by: Int, after: Long = 0) {
    now += after
    top += by
    length += by
    to = to.coerceAtMost(max)
    laidOut()
  }

  private fun scroll(by: Int) {
    to = (to + by).coerceIn(0, max)
    laidOut()
  }

  @Test
  fun `the field stays when something above it grows or shrinks`() {
    page(top = 1000, to = 600, max = 2000)
    grow(300)
    assertEquals(400, onScreen)
    grow(-200)
    assertEquals(400, onScreen)
  }

  @Test
  fun `a field out of view isn't held, on either side`() {
    page(top = 1000, to = 600, max = 3000)
    scroll(-500)
    grow(300)
    assertEquals(100, to)
    scroll(1400)
    grow(300)
    assertEquals(1500, to)
  }

  @Test
  fun `what opens after a tap beside the field moves the field`() {
    page(top = 1000, to = 600, max = 2000)
    steady.tapped(700f)
    grow(300)
    assertEquals(600, to)
  }

  @Test
  fun `a tap in the field, typing or another field holds again`() {
    page(top = 1000, to = 600, max = 2000)
    steady.tapped(700f)
    steady.tapped(1040f)
    grow(300)
    assertEquals(400, onScreen)
    steady.tapped(700f)
    steady.typed()
    grow(100)
    assertEquals(400, onScreen)
    steady.tapped(700f)
    page(top = 1500, to = 1200, max = 2400)
    grow(100)
    assertEquals(300, onScreen)
  }

  @Test
  fun `a text that is short while it is replaced`() {
    page(top = 5000, to = 4700, max = 4800)
    grow(-4900)
    assertEquals(0, to)
    grow(5100, after = 300)
    assertEquals(300, onScreen)
  }

  @Test
  fun `the text got its height too late`() {
    page(top = 5000, to = 4700, max = 5000)
    grow(-4900)
    now += REPLACE_MS + 1
    scroll(0)
    assertEquals(100, onScreen)
    grow(500)
    assertEquals(100, onScreen)
  }

  @Test
  fun `scrolling while the text is short moves the place`() {
    page(top = 5000, to = 4700, max = 4800)
    grow(-4600)
    assertEquals(100, to)
    scroll(-60)
    assertEquals(40, to)
    grow(4600, after = 200)
    assertEquals(360, onScreen)
  }

  @Test
  fun `scrolling and growing in the same frame`() {
    page(top = 1000, to = 600, max = 2000)
    to += 50
    grow(300)
    assertEquals(350, onScreen)
  }

  @Test
  fun `leaving the field ends an unfinished replacement`() {
    page(top = 5000, to = 4700, max = 4800)
    grow(-4900)
    steady.tapped(400f)
    laidOut()
    grow(5000, after = 200)
    assertEquals(0, to)
  }
}
