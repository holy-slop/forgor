package expo.modules.forgorcompose

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EndEditingTest {
  private val field = Rect(50f, 300f, 650f, 900f)

  private fun isOutside(x: Float, y: Float, shown: Rect = field) = isOutside(Offset(x, y), field, shown, reach = 10f)

  @Test
  fun `a tap in the text or just beside it is meant for the field`() {
    for ((x, y) in listOf(60f to 310f, 350f to 600f, 42f to 600f, 350f to 292f, 350f to 908f)) assertFalse("$x, $y", isOutside(x, y))
  }

  @Test
  fun `a tap anywhere else is not`() {
    for ((x, y) in listOf(350f to 100f, 20f to 600f, 680f to 600f, 350f to 920f)) assertTrue("$x, $y", isOutside(x, y))
  }

  @Test
  fun `a tap on what the field is scrolled behind is outside, however near`() {
    val shown = Rect(50f, 400f, 650f, 800f)
    assertTrue(isOutside(350f, 395f, shown))
    assertTrue(isOutside(350f, 805f, shown))
    assertFalse(isOutside(350f, 405f, shown))
    // Its sides still show.
    assertFalse(isOutside(42f, 600f, shown))
  }

  @Test
  fun `while none of the field shows, every tap is outside`() {
    assertTrue(isOutside(5f, 5f, Rect.Zero))
  }
}
