package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases are in src/ui/__tests__/deletePace.test.ts. */
class DeletePaceTest {
  /** The pause before each Backspace, and how many characters it took. Gives `#` for a repeat. */
  private fun run(vararg steps: Pair<Long, Int>): String {
    var now = 10_000L
    val pace = DeletePace { now }
    return steps.joinToString("") { (pause, count) ->
      now += pause
      if (pace.deleted(count)) "#" else "."
    }
  }

  @Test
  fun `presses are told from a held key`() {
    assertEquals("....", run(0L to 1, 170L to 1, 200L to 1, 160L to 0))
    assertEquals(".###.", run(0L to 1, 50L to 1, 50L to 0, 50L to 0, 300L to 0))
    // The screen was busy for a moment.
    assertEquals(".###", run(0L to 1, 50L to 1, 200L to 0, 50L to 0))
  }

  @Test
  fun `words are deleted more slowly`() {
    assertEquals(".######.", run(0L to 1, 100L to 1, 300L to 5, 300L to 1, 300L to 4, 300L to 0, 300L to 0, 700L to 0))
    // All of it selected and deleted is no held key.
    assertEquals("..", run(0L to 12, 200L to 0))
  }

  @Test
  fun `another key ends it`() {
    var now = 0L
    val pace = DeletePace { now }
    pace.deleted(1)
    now += 50
    pace.stop()
    assertEquals(false, pace.deleted(0))
  }
}
