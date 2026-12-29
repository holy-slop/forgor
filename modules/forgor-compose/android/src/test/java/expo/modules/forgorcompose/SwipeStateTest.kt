package expo.modules.forgorcompose

import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.withFrameNanos
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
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

private fun tray(side: String, actions: Int, fullSwipe: Boolean = false) =
  Tray(side, List(actions) { SwipeActionRecord(id = "$side$it") }, fullSwipe, actionWidth = 76.3f)

/** A row with two actions at its end. */
private fun swiping(frames: List<Long> = listOf(16), fullSwipe: Boolean = false, test: suspend CoroutineScope.(SwipeState, List<String>) -> Unit) =
  runBlocking(Frames(frames)) {
    // As in an app: what is written reaches everyone who waits for it, a little later.
    val writes = Channel<Unit>(Channel.CONFLATED)
    val applying = launch { for (write in writes) Snapshot.sendApplyNotifications() }
    val observer = Snapshot.registerGlobalWriteObserver { writes.trySend(Unit) }
    try {
      val runs = mutableListOf<String>()
      val state = SwipeState(this) { side, id -> runs += "$side $id" }
      state.show(tray("start", 0), Tray("end", ACTIONS, fullSwipe, 76.3f), width = 411)
      test(state, runs)
    } finally {
      observer.dispose()
      applying.cancel()
    }
  }

/** A finger moves the row by [distance], [holds][hold] it there and lifts: the steps `anchoredDraggable` goes through. */
private suspend fun SwipeState.swipe(distance: Float, hold: suspend () -> Unit = {}) {
  val start = DragInteraction.Start()
  interactions.emit(start)
  val to = offset + distance
  drag.anchoredDrag(MutatePriority.UserInput) {
    dragTo(to)
    hold()
  }
  interactions.emit(DragInteraction.Stop(start))
  drag.anchoredDrag {
    val scroll = object : ScrollScope {
      override fun scrollBy(pixels: Float): Float {
        val from = drag.offset
        dragTo(from + pixels)
        return drag.offset - from
      }
    }
    with(settling) { scroll.performFling(0f) }
  }
}

/** Long enough for anything to settle. */
private suspend fun frames(count: Int = 100) = repeat(count) { withFrameNanos {} }

private fun SwipeState.assertAtRest(offset: Float) {
  assertEquals(offset, this.offset, 0.001f)
  assertFalse(isClosing)
  // While this is true the row takes every touch for a drag, and no tap or scroll gets through.
  assertFalse(drag.isAnimationRunning)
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
        frames()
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
  fun `actions changing under a finger wait until the row is closed`() = swiping { row, _ ->
    var change: Job? = null
    row.swipe(-60f) {
      change = launch { row.show(tray("start", 1), tray("end", 3), width = 411) }
      frames()
      assertEquals(-60f, row.offset, 0f)
    }
    change!!.join()
    row.assertAtRest(0f)
    row.swipe(-140f)
    row.assertAtRest(-3 * 76.3f)
  }

  @Test
  fun `actions changing under a finger wait until the row is open`() = swiping { row, _ ->
    var change: Job? = null
    row.swipe(-140f) { change = launch { row.show(tray("start", 0), tray("end", 1), width = 411) } }
    change!!.join()
    row.assertAtRest(-76.3f)
  }

  @Test
  fun `actions changing while the row springs back from a full swipe do not run it again or leave it open`() {
    // In every frame of the way back, the last ones included.
    for (frame in 0..40) swiping(fullSwipe = true) { row, runs ->
      val swipe = launch { row.swipe(-300f) }
      while (runs.isEmpty()) yield()
      frames(frame)
      val change = launch { row.show(tray("start", 2, fullSwipe = true), tray("end", 1, fullSwipe = true), width = 411) }
      swipe.join()
      change.join()
      assertEquals(listOf("end delete"), runs)
      row.assertAtRest(0f)
    }
  }

  @Test
  fun `actions changing while the row closes`() = swiping { row, _ ->
    row.swipe(-140f)
    row.close()
    frames(3)
    row.show(tray("start", 0), tray("end", 1), width = 411)
    row.assertAtRest(0f)
  }

  @Test
  fun `a finger taking a row that is about to lie still keeps it moving`() {
    for (step in 0..20) swiping { row, _ ->
      row.swipe(-140f)
      row.close()
      while (row.isOpen) yield()
      repeat(step) { yield() }
      var change: Job? = null
      row.swipe(-60f) {
        change = launch { row.show(tray("start", 0), tray("end", 1), width = 411) }
        frames()
        assertTrue("after $step steps", change!!.isActive)
      }
      change!!.join()
      row.assertAtRest(0f)
    }
  }

  @Test
  fun `only the last of several changes counts`() = swiping { row, _ ->
    row.swipe(-140f) {
      val first = launch { row.show(tray("start", 0), tray("end", 1), width = 411) }
      frames(2)
      first.cancel()
      launch { row.show(tray("start", 0), tray("end", 3), width = 411) }
    }
    frames()
    row.assertAtRest(-3 * 76.3f)
  }

  @Test
  fun `a row told to close under a finger closes when it lifts`() = swiping { row, _ ->
    row.swipe(-140f) {
      row.close()
      frames()
      assertEquals(-140f, row.offset, 0f)
    }
    row.assertAtRest(0f)
  }

  @Test
  fun `a row told to close while it is given new actions closes, and moves again afterwards`() {
    // At every moment of the change, those in which it holds the row included.
    for (step in 0..20) swiping { row, _ ->
      row.swipe(-140f)
      val change = launch { row.show(tray("start", 0), tray("end", 1), width = 411) }
      repeat(step) { yield() }
      row.close()
      change.join()
      frames()
      assertEquals("after $step steps", 0f, row.offset, 0f)
      row.assertAtRest(0f)
      row.swipe(-140f)
      row.assertAtRest(-76.3f)
    }
  }

  @Test
  fun `a row that could not be closed at once can still be used and closed`() = swiping { row, runs ->
    row.swipe(-140f)
    // As `show` holds it, only longer.
    val holding = launch { row.drag.anchoredDrag(MutatePriority.PreventUserInput) { frames(3) } }
    yield()
    row.close()
    holding.join()
    frames()
    assertFalse(row.isClosing)
    row.act("end", ACTIONS[0])
    frames()
    assertEquals(listOf("end delete"), runs)
    row.assertAtRest(0f)
    row.show(tray("start", 0), tray("end", 1), width = 411)
    row.swipe(-140f)
    row.assertAtRest(-76.3f)
  }

  @Test
  fun `a view that goes on to another row starts closed there, and can be swiped`() = swiping { row, runs ->
    row.swipe(-140f)
    assertTrue(row.isOpen)
    row.startAnew()
    assertFalse(row.isOpen)
    row.assertAtRest(0f)
    row.swipe(-140f)
    row.act("end", ACTIONS[0])
    frames()
    row.assertAtRest(0f)
    assertEquals(listOf("end delete"), runs)
  }

  @Test
  fun `also while it was closing`() = swiping { row, _ ->
    row.swipe(-140f)
    row.close()
    withFrameNanos {}
    row.startAnew()
    row.assertAtRest(0f)
    frames()
    row.assertAtRest(0f)
    row.swipe(-140f)
    assertTrue(row.isOpen)
  }
}
