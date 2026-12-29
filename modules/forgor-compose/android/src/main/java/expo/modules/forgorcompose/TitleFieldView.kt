package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldBuffer
import androidx.compose.foundation.text.input.TextFieldDecorator
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.placeCursorAtEnd
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.sp
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.state.ObservableState

@OptimizedRecord
data class TitleTextStyle(
  @Field val fontSize: Float = 16f,
  @Field val lineHeight: Float = 24f,
  @Field val letterSpacing: Float = 0f
) : Record

@OptimizedComposeProps
data class TitleFieldProps(
  /** The line of [TitleLines] this row's title is; the row's [title] starts it. */
  val line: MutableState<Int> = mutableStateOf(0),
  val title: MutableState<String> = mutableStateOf(""),
  val above: MutableState<String?> = mutableStateOf(null),
  val autoFocus: MutableState<Boolean> = mutableStateOf(false),
  /** Where JavaScript reads the text without waiting for an event: `line`, `base` and `text`. */
  val typed: MutableState<ObservableState?> = mutableStateOf(null),
  val textStyle: MutableState<TitleTextStyle> = mutableStateOf(TitleTextStyle()),
  val modifiers: MutableState<ModifierList> = mutableStateOf(emptyList())
) : ComposeProps

/**
 * The one text field of a list, which moves with the row being edited ([ReorderableListProps.editing]) and
 * keeps the focus and the keyboard's connection. A field of its own per row would take the focus only after
 * JavaScript has made the row, and the keyboard's letters would go to the old row until then, and nowhere
 * while the connection changes. [TitleLines] sorts out which row the text belongs to.
 *
 * It never changes the text while the keyboard composes a word, except when the user moves to another row:
 * Compose would restart the connection, which loses letters too.
 */
@SuppressLint("ViewConstructor")
class TitleFieldView(context: Context, appContext: AppContext) :
  ExpoComposeView<TitleFieldProps>(context, appContext) {
  override val props = TitleFieldProps()
  private val onTitle by EventDispatcher<TitleEvent>()

  private val field = TextFieldState()
  private val lines = TitleLines(SystemClock::uptimeMillis) { onTitle(it) }

  /** The row's own title while the user is already typing the next one. */
  private var shown by mutableStateOf<String?>(null)

  private var isFocused = false
  private var focusManager: FocusManager? = null

  /** The last line that asked for the focus. A field composed again must not take it from another. */
  private var focusedLine = -1

  /** How often JavaScript moved the field: the user tapped another row, and expects the keyboard. */
  private val moves = mutableIntStateOf(0)

  @OptIn(ExperimentalFoundationApi::class)
  private val input = InputTransformation {
    if (changes.changeCount > 0) {
      lines.edited(asCharSequence().toString())?.let { hold(it) }
      publish()
    } else if (length == ZWSP.length && lines.text.isEmpty()) {
      // In front of the placeholder Backspace would find nothing to delete.
      placeCursorAtEnd()
    }
  }

  private fun TextFieldBuffer.hold(text: String, caretFromEnd: Int = 0) {
    replace(0, length, text)
    selection = TextRange((length - caretFromEnd).coerceAtLeast(0))
  }

  private fun publish() {
    shown = lines.shown
    props.typed.value?.value = mapOf("line" to lines.line, "base" to lines.base, "text" to lines.text)
  }

  @OptIn(ExperimentalFoundationApi::class)
  internal fun propsDidUpdate() {
    val line = props.line.value
    val isMoved = line > lines.line
    if (isMoved && lines.line >= 0) moves.intValue++
    lines.assign(line, props.title.value, props.above.value)?.let { text ->
      field.edit { hold(text, if (isMoved) 0 else length - selection.max) }
      // Otherwise a hardware keyboard could bring back the title of another row.
      field.undoState.clearHistory()
    }
    publish()
  }

  private fun go() {
    lines.go()?.let { field.edit { hold(it) } }
    publish()
  }

  internal fun setTitle(line: Int, title: String) {
    lines.write(line, title)?.let { field.edit { hold(it) } }
    publish()
  }

  internal fun blur() {
    focusManager?.clearFocus()
  }

  private fun focusChanged(focused: Boolean) {
    // Compose reports "unfocused" before the field first has the focus. That is no blur.
    if (focused == isFocused) return
    isFocused = focused
    onTitle(TitleEvent(lines.line, if (focused) "focus" else "blur", lines.base, lines.text))
  }

  @Composable
  override fun ComposableScope.Content() {
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    SideEffect { focusManager = manager }
    val line = props.line.value
    val autoFocus = props.autoFocus.value
    LaunchedEffect(line, autoFocus) {
      if (autoFocus && line > focusedLine) {
        focusedLine = line
        focus.requestFocus()
      }
    }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(moves.intValue) { if (moves.intValue > 0) keyboard?.show() }

    val style = props.textStyle.value.run {
      TextStyle(
        color = MaterialTheme.colorScheme.onSurface,
        fontSize = fontSize.sp,
        lineHeight = lineHeight.sp,
        letterSpacing = letterSpacing.sp
      )
    }
    BasicTextField(
      state = field,
      modifier = ModifierRegistry.applyModifiers(props.modifiers.value, appContext, this@Content, globalEventDispatcher)
        .focusRequester(focus)
        .onFocusChanged { focusChanged(it.isFocused) },
      inputTransformation = input,
      textStyle = style,
      // "Go" is the only action Compose leaves to us: Next and Done move or drop the focus. It is also the
      // only kind of Return that puts no "\n" into the text.
      keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = true, KeyboardType.Text, ImeAction.Go),
      onKeyboardAction = { go() },
      cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
      decorator = TextFieldDecorator { innerTextField ->
        val title = shown
        Box {
          Box(if (title == null) Modifier else Modifier.drawWithContent {}) { innerTextField() }
          if (title != null) BasicText(title.ifEmpty { ZWSP }, style = style)
        }
      }
    )
  }
}
