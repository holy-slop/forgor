package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val GREEN = 0x34C759
private const val PALE = 0x9AE3AC
private const val WHITE = 0xFFFFFF

class ColorEchoTest {
  /** The field and JavaScript, which hears of the picks and sends its colour back later. */
  private class Field(var shown: Int) {
    private var sent = 0

    fun pick(color: Int) {
      shown = color
      sent++
    }

    fun receive(given: Int, heard: Int) {
      if (isNews(given, heard, shown, sent)) shown = given
    }
  }

  @Test
  fun `late colours of a drag don't move it back`() {
    val field = Field(GREEN)
    val drag = listOf(PALE, WHITE, PALE, GREEN)
    drag.forEach(field::pick)
    drag.forEachIndexed { i, color ->
      field.receive(color, heard = i + 1)
      assertEquals(GREEN, field.shown)
    }
  }

  @Test
  fun `the colour it shows is no news, because grey would lose its hue`() {
    assertFalse(isNews(WHITE, heard = 3, shown = WHITE, sent = 3))
  }

  @Test
  fun `a colour from elsewhere is taken once JavaScript has heard everything`() {
    assertTrue(isNews(GREEN, heard = 0, shown = WHITE, sent = 0))
    assertFalse(isNews(GREEN, heard = 1, shown = WHITE, sent = 2))
    assertTrue(isNews(GREEN, heard = 2, shown = WHITE, sent = 2))
  }

  @Test
  fun `so is one that was picked before`() {
    val field = Field(GREEN)
    listOf(PALE, WHITE).forEach(field::pick)
    field.receive(WHITE, heard = 2)
    field.receive(PALE, heard = 2)
    assertEquals(PALE, field.shown)
  }
}
