package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldDecorator
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.placeCursorAtEnd
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.composeOrNull
import expo.modules.ui.state.ObservableState

@OptimizedComposeProps
data class AddFieldProps(
  val placeholder: MutableState<String> = mutableStateOf(""),
  val enabled: MutableState<Boolean> = mutableStateOf(true),
  val autoCorrect: MutableState<Boolean> = mutableStateOf(true),
  val cursorColor: MutableState<android.graphics.Color?> = mutableStateOf(null),
  /** The `n` of the last event that JavaScript has heard. */
  val heard: MutableState<Int> = mutableStateOf(0),
  /** Where JavaScript reads [AddLines.pending], without waiting for the events. */
  val typed: MutableState<ObservableState?> = mutableStateOf(null),
  val modifiers: MutableState<ModifierList> = mutableStateOf(emptyList())
) : ComposeProps

/**
 * A text field that adds what is typed with Return and is empty again at once, with the focus and the
 * keyboard's connection. Compose's older `BasicTextField`, which `@expo/ui` has, only takes a new text over when
 * it is composed next, and drops the letters that come before. [AddLines] has the rules.
 */
@SuppressLint("ViewConstructor")
class AddFieldView(context: Context, appContext: AppContext) : ExpoComposeView<AddFieldProps>(context, appContext) {
  override val props = AddFieldProps()
  private val onAdd by EventDispatcher<AddEvent>()

  private val field = TextFieldState()
  private val lines = AddLines(SystemClock::uptimeMillis) { onAdd(it) }
  private var focusManager: FocusManager? = null

  @OptIn(ExperimentalFoundationApi::class)
  private val input = InputTransformation {
    if (changes.changeCount == 0) return@InputTransformation
    lines.edited(asCharSequence().toString(), selectedIn(originalText, originalSelection.min, originalSelection.max))?.let {
      replace(0, length, it)
      placeCursorAtEnd()
      // This edit is not in the history yet.
      post { field.undoState.clearHistory() }
    }
    publish()
  }

  private fun publish() {
    props.typed.value?.value = lines.pending().map {
      mapOf("n" to it.n, "line" to it.line, "uses" to it.uses, "kind" to it.kind, "text" to it.text)
    }
  }

  internal fun propsDidUpdate() {
    lines.heard(props.heard.value)
    publish()
  }

  @OptIn(ExperimentalFoundationApi::class)
  private fun hold(text: String) {
    field.edit {
      replace(0, length, text)
      placeCursorAtEnd()
    }
    // Otherwise Ctrl+Z could bring back what was added.
    field.undoState.clearHistory()
    publish()
  }

  internal fun use(line: Int, used: String) {
    lines.use(line, used)?.let { hold(it) } ?: publish()
  }

  internal fun blur() {
    focusManager?.clearFocus()
  }

  @Composable
  override fun ComposableScope.Content() {
    val manager = LocalFocusManager.current
    SideEffect { focusManager = manager }
    val colors = MaterialTheme.colorScheme
    val style = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface)
    InterceptPlatformTextInput(KeyboardOrder) {
      BasicTextField(
        state = field,
        modifier = ModifierRegistry.applyModifiers(props.modifiers.value, appContext, this@Content, globalEventDispatcher)
          .onFocusChanged {
            lines.focused(it.isFocused)
            publish()
          },
        enabled = props.enabled.value,
        inputTransformation = input,
        textStyle = style,
        // "Go" is the only action Compose leaves to us, and the only Return that puts no "\n" into the text.
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = props.autoCorrect.value, KeyboardType.Text, ImeAction.Go),
        onKeyboardAction = {
          lines.go()
          hold(lines.text)
        },
        cursorBrush = SolidColor(props.cursorColor.value.composeOrNull ?: colors.primary),
        decorator = TextFieldDecorator { innerTextField ->
          Box(Modifier.fillMaxWidth()) {
            if (field.text.isEmpty()) {
              // The field's `contentDescription` has the same words.
              Text(
                props.placeholder.value, Modifier.clearAndSetSemantics {}, colors.onSurfaceVariant,
                style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis
              )
            }
            innerTextField()
          }
        }
      )
    }
  }
}
