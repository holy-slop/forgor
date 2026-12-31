package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val TRAY = 160f
private const val WIDTH = 1000f

private fun settleAt(offset: Float, velocity: Float = 0f, fullSwipe: Boolean = false, tray: Float = TRAY) =
  settle(offset, velocity, tray, WIDTH, fullSwipe)

class SwipeMathTest {
  @Test
  fun `under half the tray closes, over it opens`() {
    assertEquals(Settle.Closed, settleAt(0f))
    assertEquals(Settle.Closed, settleAt(79f))
    assertEquals(Settle.Open, settleAt(81f))
    assertEquals(Settle.Open, settleAt(160f))
  }

  @Test
  fun `past 60 percent of the width is a full swipe, only where there is one`() {
    assertEquals(Settle.Full, settleAt(601f, fullSwipe = true))
    assertEquals(Settle.Open, settleAt(599f, fullSwipe = true))
    assertEquals(Settle.Open, settleAt(601f, fullSwipe = false))
  }

  @Test
  fun `a fling towards the edge opens, one back closes`() {
    assertEquals(Settle.Open, settleAt(10f, velocity = 2000f))
    assertEquals(Settle.Open, settleAt(10f, velocity = 2000f, fullSwipe = true))
    assertEquals(Settle.Closed, settleAt(150f, velocity = -2000f))
    assertEquals(Settle.Closed, settleAt(700f, velocity = -2000f, fullSwipe = true))
    assertEquals(Settle.Full, settleAt(700f, velocity = 2000f, fullSwipe = true))
  }

  @Test
  fun `a slow release is no fling`() {
    assertEquals(Settle.Closed, settleAt(10f, velocity = 100f))
    assertEquals(Settle.Open, settleAt(150f, velocity = -100f))
  }

  @Test
  fun `without actions on that side it stays closed`() {
    assertEquals(Settle.Closed, settleAt(0f, velocity = 2000f, tray = 0f))
    assertEquals(Settle.Closed, settleAt(700f, fullSwipe = true, tray = 0f))
  }

  @Test
  fun `an open tray wider than 60 percent is no full swipe yet`() {
    assertEquals(Settle.Open, settleAt(700f, fullSwipe = true, tray = 700f))
    assertEquals(Settle.Full, settleAt(900f, fullSwipe = true, tray = 700f))
  }

  @Test
  fun `a label shows only whole`() {
    assertTrue(fitsLabel(longestWord = 100, maxWidth = 100, heightOfBoth = 60, maxHeight = 60))
    assertFalse(fitsLabel(longestWord = 101, maxWidth = 100, heightOfBoth = 60, maxHeight = 60))
    assertFalse(fitsLabel(longestWord = 100, maxWidth = 100, heightOfBoth = 61, maxHeight = 60))
  }
}
