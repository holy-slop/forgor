package expo.modules.forgorcompose

import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.runtime.MonotonicFrameClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Frames of uneven length, as on a busy phone. */
private class Frames(private val millis: List<Long>) : MonotonicFrameClock {
  private var frame = 0
  private var now = 0L

  override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
    yield()
    now += millis[frame++ % millis.size] * 1_000_000
    return onFrame(now)
  }
}

private val ACTIONS = listOf(SwipeActionRecord(id = "delete"), SwipeActionRecord(id = "archive"))

private fun swiping(frames: List<Long> = listOf(16), fullSwipe: Boolean = false, test: suspend CoroutineScope.(SwipeState, List<String>) -> Unit) =
  runBlocking(Frames(frames)) {
    val runs = mutableListOf<String>()
    val state = SwipeState(this) { side, id -> runs += "$side $id" }
    state.layOut(Tray("start", emptyList(), false, 76.3f), Tray("end", ACTIONS, fullSwipe, 76.3f), width = 411)
    test(state, runs)
  }

/** Lets the row go after a finger moved it by [distance]. */
private suspend fun SwipeState.swipe(distance: Float) = drag.anchoredDrag {
  val scroll = object : ScrollScope {
    override fun scrollBy(pixels: Float): Float {
      val from = drag.offset
      dragTo(from + pixels)
      return drag.offset - from
    }
  }
  scroll.scrollBy(distance)
  with(settling) { scroll.performFling(0f) }
}

class SwipeStateTest {
  @Test
  fun `a row that settles closed is closed, whatever the frames were`() {
    for (frames in listOf(listOf(16L), listOf(7L, 90, 16, 33), listOf(120L), listOf(11L, 5, 23))) {
      for (distance in listOf(-37.7f, -61.13f, -75.9f)) {
        swiping(frames) { row, _ ->
          row.swipe(distance)
          assertEquals("$frames $distance", 0f, row.offset, 0f)
          assertFalse(row.isOpen)
        }
      }
    }
  }

  @Test
  fun `an action runs once, however often it is tapped`() = swiping { row, runs ->
    row.swipe(-140f)
    assertTrue(row.isOpen)
    row.act("end", ACTIONS[1])
    row.act("end", ACTIONS[1])
    row.act("end", ACTIONS[0])
    assertEquals(listOf("end archive"), runs)
  }

  @Test
  fun `no finger holds a row that is closing`() = swiping { row, _ ->
    row.swipe(-140f)
    assertFalse(row.isClosing)
    row.close()
    assertTrue(row.isClosing)
    while (row.isOpen) yield()
    yield()
    assertFalse(row.isClosing)
  }

  @Test
  fun `an action can be tapped again once the row was opened again`() {
    swiping { row, runs ->
      repeat(2) {
        row.swipe(-140f)
        row.act("end", ACTIONS[0])
        while (row.isOpen) yield()
      }
      assertEquals(listOf("end delete", "end delete"), runs)
    }
  }

  @Test
  fun `a full swipe runs its action, and a tap while it springs back does not`() = swiping(fullSwipe = true) { row, runs ->
    val swipe = launch { row.swipe(-300f) }
    while (!row.isClosing) yield()
    assertTrue(row.isOpen)
    row.act("end", ACTIONS[0])
    swipe.join()
    row.act("end", ACTIONS[0]) // shown for one more frame, perhaps
    assertEquals(listOf("end delete"), runs)
    assertEquals(0f, row.offset, 0f)
  }

  @Test
  fun `actions changing while the row springs back run nothing and leave it closed`() = swiping(fullSwipe = true) { row, runs ->
    val swipe = launch { row.swipe(-300f) }
    while (!row.isClosing) yield()
    // What the action did may change the row's actions at once.
    row.layOut(Tray("start", ACTIONS, true, 76.3f), Tray("end", ACTIONS.take(1), true, 76.3f), width = 411)
    swipe.join()
    assertEquals(listOf("end delete"), runs)
    assertFalse(row.isOpen)
    assertFalse(row.isClosing)
  }
}
