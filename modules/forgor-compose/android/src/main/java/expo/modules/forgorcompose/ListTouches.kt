package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.platform.AbstractComposeView
import androidx.compose.ui.platform.LocalView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

/** Whether a touch is on the text field being edited. */
internal class FocusInList {
  var list: LayoutCoordinates? = null
  var inside = false

  fun isInFocusedField(view: View, position: Offset): Boolean {
    if (!inside) return false
    val touch = list?.takeIf { it.isAttached }?.localToRoot(position) ?: return false
    val field = Rect().also(view::getFocusedRect)
    return field.contains(touch.x.roundToInt(), touch.y.roundToInt())
  }
}

/** False when the finger lifts or moves first, or something inside took the gesture. */
internal suspend fun AwaitPointerEventScope.awaitLongPress(down: PointerInputChange): Boolean =
  withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
    while (true) {
      val event = awaitPointerEvent(PointerEventPass.Main)
      val change = event.changes.singleOrNull()?.takeIf { it.id == down.id } ?: break
      // Buttons and text fields consume the down itself.
      if (change.changedToDownIgnoreConsumed()) continue
      val moved = (change.position - down.position).getDistance() > viewConfiguration.touchSlop
      if (!change.pressed || change.isConsumed || moved) break
    }
    false
  } ?: true

/** Keeps a tap from what is inside, but not a scroll or swipe that starts the same way. True: it was a tap. */
internal suspend fun AwaitPointerEventScope.swallowTap(down: PointerInputChange): Boolean {
  down.consume()
  while (true) {
    val change = awaitPointerEvent(PointerEventPass.Initial).changes.find { it.id == down.id } ?: return false
    if (change.isCancelled()) return false
    if (!change.pressed) {
      change.consume()
      return true
    }
    if ((change.position - down.position).getDistance() > viewConfiguration.touchSlop) return false
  }
}

/** Follows the finger until it lifts, keeping every event from the rows and the scrolling. False: it was cancelled. */
internal suspend fun AwaitPointerEventScope.follow(down: PointerInputChange, drag: Drag): Boolean {
  while (true) {
    val change = awaitPointerEvent(PointerEventPass.Initial).run {
      val change = changes.find { it.id == down.id }
      if (change == null || change.isCancelled()) return false
      changes.forEach { it.consume() }
      change
    }
    drag.finger = change.position.y
    if (!change.pressed) return true
  }
}

/** Compose reports a gesture that was taken away, for example by Android's own Back, as a finger that lifts, already consumed. */
internal fun PointerInputChange.isCancelled() = changedToUpIgnoreConsumed() && isConsumed

/**
 * Calls [onTouch] whenever a finger comes down anywhere in this window, before anything else gets that
 * touch. `mayBeBack`: it is so near the edge that it may turn out to be Android's Back gesture.
 */
@Composable
internal fun WatchTouches(onTouch: (mayBeBack: Boolean) -> Unit) {
  val window = LocalView.current.rootView
  DisposableEffect(window) {
    // A Compose popup is its own root and takes no other views.
    val root = (window as? ViewGroup)?.takeUnless { it is AbstractComposeView }
    val watcher = TouchWatcher(window.context, onTouch)
    root?.addView(watcher)
    // Later: a dialog that goes away disposes of its content while it walks through its views, and
    // would run into the gap.
    onDispose { root?.post { root.removeView(watcher) } }
  }
}

/** Lies over the whole window, and leaves every touch to what is below. */
@SuppressLint("ViewConstructor")
private class TouchWatcher(context: Context, private val onTouch: (mayBeBack: Boolean) -> Unit) : View(context) {
  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      val edges = ViewCompat.getRootWindowInsets(this)?.getInsets(WindowInsetsCompat.Type.systemGestures())
      onTouch(edges != null && (event.x < edges.left || event.x >= width - edges.right))
    }
    return false
  }
}
