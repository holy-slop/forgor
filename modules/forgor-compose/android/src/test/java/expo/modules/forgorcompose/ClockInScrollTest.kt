package expo.modules.forgorcompose

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Material's vertical clock at its largest: 272 x 396 dp, a dial of 256 dp around (136, 244). */
class ClockInScrollTest {
  private val clock = ClockHand(is24Hour = false)
  private fun on(right: Int, down: Int, hour: Int, minute: Int) = clock.isAt(136f + right, 244f + down, 272f, 396f, hour, minute)
  private fun touch(x: Int, y: Int) = clock.touched(x.toFloat(), y.toFloat(), 272f, 396f)

  @Test
  fun itBeginsWithTheHour() {
    assertTrue(on(right = -101, down = 0, hour = 21, minute = 30))
    assertTrue("beside it", on(right = 95, down = 30, hour = 3, minute = 30))
    assertTrue("the inner ring", on(right = 69, down = 0, hour = 15, minute = 30))
    assertFalse("the minute", on(right = 0, down = 101, hour = 21, minute = 30))
    assertFalse("the middle", on(right = -30, down = 0, hour = 21, minute = 30))
    assertFalse("the time above the dial", on(right = 0, down = -210, hour = 3, minute = 30))
  }

  @Test
  fun aTouchOfTheDialGoesOnToTheMinute() {
    touch(136 - 101, 244)
    assertTrue(on(right = 0, down = 101, hour = 21, minute = 30))
    assertFalse(on(right = -101, down = 0, hour = 21, minute = 30))
    assertTrue("on both sides of twelve", on(right = -20, down = -99, hour = 3, minute = 1))
    assertTrue(on(right = 20, down = -99, hour = 3, minute = 59))
  }

  @Test
  fun theBoxesAboveChooseTheHand() {
    touch(170, 40)
    assertTrue(on(right = 0, down = 101, hour = 21, minute = 30))
    touch(50, 40)
    assertTrue(on(right = -101, down = 0, hour = 21, minute = 30))
    touch(250, 20)
    touch(260, 100)
    assertTrue("AM and beside the dial", on(right = -101, down = 0, hour = 21, minute = 30))
  }

  @Test
  fun aSmallerDial() {
    // 200 dp on a low screen, its middle at 216 of 340.
    assertTrue(clock.isAt(136f + 78f, 216f, 272f, 340f, 3, 30))
    assertFalse(clock.isAt(136f, 216f + 78f, 272f, 340f, 3, 30))
  }
}
