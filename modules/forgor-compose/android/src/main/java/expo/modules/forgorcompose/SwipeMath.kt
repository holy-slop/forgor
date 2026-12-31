package expo.modules.forgorcompose

import kotlin.math.max

internal enum class Settle { Closed, Open, Full }

/** A full swipe needs this much of the row's width. */
private const val FULL = 0.6f

/** With a tray nearly that wide, this much beyond it, so that an open row isn't one already. */
private const val FULL_BEYOND_TRAY = 0.1f

/** Faster than this many row widths per second is a fling. */
private const val FLING = 0.5f

/** How far a finger has to pull for a full swipe. */
internal fun fullSwipeAt(tray: Float, width: Float): Float = max(FULL * width, tray + FULL_BEYOND_TRAY * width)

/**
 * Whether an action has room for its label below its icon: whole, wrapped between words but never within one.
 * Otherwise the icon stands alone.
 */
internal fun fitsLabel(longestWord: Int, maxWidth: Int, heightOfBoth: Int, maxHeight: Int): Boolean =
  longestWord <= maxWidth && heightOfBoth <= maxHeight

/**
 * What a released row does. [offset] is how much of its actions shows and [velocity] how fast that
 * grows, both in pixels and positive whichever side it is; [tray] is the actions' own width.
 */
internal fun settle(offset: Float, velocity: Float, tray: Float, width: Float, fullSwipe: Boolean): Settle = when {
  tray <= 0f -> Settle.Closed
  velocity < -FLING * width -> Settle.Closed
  fullSwipe && offset > fullSwipeAt(tray, width) -> Settle.Full
  velocity > FLING * width -> Settle.Open
  offset > tray / 2 -> Settle.Open
  else -> Settle.Closed
}
