package expo.modules.forgorcompose

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Material's vertical clock at its largest: 272 x 396 dp, a dial of 256 dp around (136, 244). */
class ClockFieldTest {
  private fun on(right: Int, down: Int, hand: Float) = isOnHand(136f + right, 244f + down, 272f, 396f, hand)

  @Test
  fun theHand() {
    assertTrue(on(right = -101, down = 0, hand = hourHand(21)))
    assertTrue("beside it", on(right = 95, down = 30, hand = hourHand(3)))
    assertTrue("the inner ring", on(right = 69, down = 0, hand = hourHand(15)))
    assertTrue(on(right = 0, down = 101, hand = minuteHand(30)))
    assertTrue("on both sides of twelve", on(right = -20, down = -99, hand = minuteHand(1)))
    assertTrue(on(right = 20, down = -99, hand = minuteHand(59)))
  }

  @Test
  fun elsewhereItScrolls() {
    assertFalse("another number", on(right = -101, down = 0, hand = minuteHand(30)))
    assertFalse("the middle", on(right = 0, down = 30, hand = minuteHand(30)))
    assertFalse("beside the dial", on(right = -132, down = 0, hand = hourHand(9)))
  }

  /** A hand that points up points at them. */
  @Test
  fun theTimeAboveTheDial() {
    for (hand in listOf(minuteHand(0), hourHand(12), hourHand(0))) {
      for (right in listOf(-60, -20, 0, 20, 60)) assertFalse("$right", on(right, down = -204, hand))
      assertTrue(on(right = 0, down = -101, hand))
    }
  }

  @Test
  fun aSmallerDial() {
    // 200 dp on a low screen, its middle at 216 of 340.
    assertTrue(isOnHand(136f + 78f, 216f, 272f, 340f, hourHand(3)))
    assertFalse(isOnHand(136f, 216f + 78f, 272f, 340f, hourHand(3)))
  }
}
