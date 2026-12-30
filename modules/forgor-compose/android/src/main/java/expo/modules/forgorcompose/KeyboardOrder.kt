package expo.modules.forgorcompose

import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import androidx.compose.ui.platform.PlatformTextInputInterceptor
import androidx.compose.ui.platform.PlatformTextInputMethodRequest

/**
 * Lets everything the keyboard sends take effect in the order it was sent. Compose handles Return and text
 * as they arrive, but passes key events on to Android, which posts them to the main thread. Keyboards send
 * Backspace that way where they compose no word, so a Return pressed shortly after it could overtake it.
 *
 * One instance for all fields: Compose restarts the keyboard's connection when it gets another one.
 */
internal val KeyboardOrder = PlatformTextInputInterceptor { request, session ->
  session.startInputMethod(object : PlatformTextInputMethodRequest {
    override fun createInputConnection(outAttributes: EditorInfo): InputConnection =
      OrderedConnection(request.createInputConnection(outAttributes), session.view)
  })
}

private class OrderedConnection(connection: InputConnection, private val view: View) :
  InputConnectionWrapper(connection, false) {
  private val order = SendingOrder(begin = { super.beginBatchEdit() }, end = { super.endBatchEdit() })

  override fun beginBatchEdit(): Boolean = order.begin()

  override fun endBatchEdit(): Boolean = order.end()

  /** A key the field has no use for goes Android's way: Back, for example. */
  override fun sendKeyEvent(event: KeyEvent): Boolean =
    order.now { view.dispatchKeyEvent(event) } || super.sendKeyEvent(event)

  override fun performEditorAction(editorAction: Int): Boolean =
    order.now { super.performEditorAction(editorAction) }
}

/** Compose keeps the edits of a batch until its end. What it handles at once must not overtake them. */
internal class SendingOrder(private val begin: () -> Boolean, private val end: () -> Boolean) {
  private var depth = 0

  fun begin(): Boolean {
    depth++
    return begin.invoke()
  }

  fun end(): Boolean {
    depth--
    return end.invoke()
  }

  /** Does [act] after the edits sent so far, and leaves the batches open for the next ones. */
  fun now(act: () -> Boolean): Boolean {
    repeat(depth) { end.invoke() }
    return act().also { repeat(depth) { begin.invoke() } }
  }
}
