package expo.modules.forgorcompose

/** Nobody presses a key again this soon. Gboard repeats a held Backspace every 50 ms. */
private const val TAP_MILLIS = 150L

/** In a held key's run, one that comes late is still part of it. */
private const val HELD_MILLIS = 250L

/** Some keyboards go on to whole words, more slowly. */
private const val WORD_MILLIS = 600L

/**
 * Tells a held Backspace from one pressed again. A keyboard on the screen doesn't say which it is, so the time
 * between has to do. The same rule as `deletePace` in src/ui/lineEdit.ts.
 */
internal class DeletePace(private val now: () -> Long) {
  private var last: Long? = null
  private var isHeld = false
  private var isWords = false

  /** Backspace has taken [count] characters, or none in a blank row. [isRepeat]: a real keyboard says it is held. */
  fun deleted(count: Int, isRepeat: Boolean = false): Boolean {
    val at = now()
    val gap = last?.let { at - it } ?: Long.MAX_VALUE
    isWords = gap < WORD_MILLIS && (isWords || count > 1)
    isHeld = isRepeat || isWords || gap < (if (isHeld) HELD_MILLIS else TAP_MILLIS)
    last = at
    return isHeld
  }

  /** Something else was typed. */
  fun stop() {
    last = null
    isHeld = false
    isWords = false
  }
}
