package expo.modules.forgorcompose

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import android.text.format.DateFormat
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.rememberTextMeasurer
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.records.recordFromMap
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.ui.ModifierRegistry

private const val SYSTEM_BARS_PADDING = "systemBarsPadding"
private const val SPOKEN = "spoken"
private const val END_FOCUS_BELOW = "endFocusBelow"
private const val ON_FIRST_LINE = "onFirstLine"
private const val KEEP_VISIBLE = "keepVisible"
private const val FOLLOW_TAP = "followTap"
private const val TURNED_OFF = "turnedOff"
private const val UNSPOKEN = "unspoken"
private const val SPOKEN_ACTIONS = "spokenActions"
private const val END_FOCUS_WITH_KEYBOARD = "endFocusWithKeyboard"
private const val END_EDITING_ON_TAP_OUTSIDE = "endEditingOnTapOutside"
private const val STEADY_SCROLL = "steadyScroll"
private const val ON_FONT_SCALE = "onFontScale"
private const val OFF_ALPHA = 0.38f

@OptimizedRecord
data class SystemBarsPaddingParams(
  @Field val top: Boolean = false,
  @Field val bottom: Boolean = false
) : Record

@OptimizedRecord
data class SpokenParams(
  @Field val heading: Boolean = false,
  @Field val button: Boolean = false,
  @Field val hidden: Boolean = false,
  @Field val disabled: Boolean = false,
  @Field val selected: Boolean? = null,
  @Field val state: String? = null
) : Record

@OptimizedRecord
data class KeepVisibleParams(
  @Field val active: Boolean = false,
  @Field val key: Int = 0
) : Record

@OptimizedRecord
data class TurnedOffParams(
  @Field val off: Boolean = false
) : Record

@OptimizedRecord
data class SpokenActionsParams(
  @Field val labels: List<String> = emptyList()
) : Record

/** Faded, silent for TalkBack and deaf to taps. A swipe still scrolls what it is in. */
private fun Modifier.turnedOff() = alpha(OFF_ALPHA)
  .clearAndSetSemantics {}
  .pointerInput(Unit) {
    awaitPointerEventScope {
      while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { if (it.changedToUp()) it.consume() }
    }
  }

/** Takes the height of one line of a title and puts the content in its middle, whatever its own height. */
@Composable
private fun Modifier.onFirstLine(): Modifier {
  val measurer = rememberTextMeasurer(cacheSize = 1)
  val style = MaterialTheme.typography.bodyLarge
  // Measured, because the line height doesn't grow in proportion to the font scale.
  val line = remember(measurer, style) { measurer.measure("", style).size.height }
  return layout { measurable, constraints ->
    val content = measurable.measure(constraints.copy(minHeight = 0))
    layout(content.width, line) { content.place(0, (line - content.height) / 2) }
  }
}

class ForgorComposeModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Hears of a new font size at once; React Native looks at it only when the app comes to the foreground. */
  private val configuration = object : ComponentCallbacks {
    override fun onConfigurationChanged(newConfig: Configuration) = sendEvent(ON_FONT_SCALE)

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = Unit
  }

  /** What `configuration` is registered with. When the module goes, the React context may be gone already. */
  private var listenedTo: Context? = null

  override fun definition() = ModuleDefinition {
    Name("ForgorCompose")

    Events(ON_FONT_SCALE)

    OnCreate {
      listenedTo = context.applicationContext.also { it.registerComponentCallbacks(configuration) }
      ModifierRegistry.register(SYSTEM_BARS_PADDING) { map, _, converterContext, _ ->
        val params = recordFromMap<SystemBarsPaddingParams>(map, converterContext)
        val bars = WindowInsets.systemBars.union(WindowInsets.displayCutout)
        Modifier
          .then(if (params.top) Modifier.windowInsetsPadding(bars.only(WindowInsetsSides.Top)) else Modifier)
          .then(if (params.bottom) Modifier.windowInsetsPadding(bars.only(WindowInsetsSides.Bottom)) else Modifier)
      }
      ModifierRegistry.register(SPOKEN) { map, _, converterContext, _ ->
        val params = recordFromMap<SpokenParams>(map, converterContext)
        // What is disabled has no `clickable` that would read its texts as one.
        Modifier.semantics(mergeDescendants = params.disabled) {
          if (params.heading) heading()
          if (params.button) role = Role.Button
          if (params.hidden) hideFromAccessibility()
          if (params.disabled) disabled()
          params.selected?.let { selected = it }
          params.state?.let { stateDescription = it }
        }
      }
      ModifierRegistry.register(END_FOCUS_BELOW) { _, _, _, _ ->
        val focus = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.clearFocus() }
        Modifier
      }
      ModifierRegistry.register(ON_FIRST_LINE) { _, _, _, _ -> Modifier.onFirstLine() }
      ModifierRegistry.register(KEEP_VISIBLE) { map, _, converterContext, _ ->
        val params = recordFromMap<KeepVisibleParams>(map, converterContext)
        Modifier.keepVisible(params.active, params.key)
      }
      ModifierRegistry.register(FOLLOW_TAP) { _, _, _, _ -> Modifier.followTap() }
      ModifierRegistry.register(TURNED_OFF) { map, _, converterContext, _ ->
        if (recordFromMap<TurnedOffParams>(map, converterContext).off) Modifier.turnedOff() else Modifier
      }
      ModifierRegistry.register(UNSPOKEN) { _, _, _, _ -> Modifier.clearAndSetSemantics {} }
      ModifierRegistry.register(SPOKEN_ACTIONS) { map, _, converterContext, dispatch ->
        val actions = recordFromMap<SpokenActionsParams>(map, converterContext).labels.map { label ->
          CustomAccessibilityAction(label) {
            dispatch(SPOKEN_ACTIONS, mapOf("label" to label))
            true
          }
        }
        Modifier.semantics { customActions = actions }
      }
      ModifierRegistry.register(END_FOCUS_WITH_KEYBOARD) { _, _, _, _ -> Modifier.endFocusWithKeyboard() }
      ModifierRegistry.register(END_EDITING_ON_TAP_OUTSIDE) { _, _, _, _ -> Modifier.endEditingOnTapOutside() }
      ModifierRegistry.register(STEADY_SCROLL) { _, _, _, _ -> Modifier.steadyScroll() }
    }

    OnDestroy {
      listenedTo?.unregisterComponentCallbacks(configuration)
      listenedTo = null
      ModifierRegistry.unregister(SYSTEM_BARS_PADDING)
      ModifierRegistry.unregister(SPOKEN)
      ModifierRegistry.unregister(END_FOCUS_BELOW)
      ModifierRegistry.unregister(ON_FIRST_LINE)
      ModifierRegistry.unregister(KEEP_VISIBLE)
      ModifierRegistry.unregister(FOLLOW_TAP)
      ModifierRegistry.unregister(TURNED_OFF)
      ModifierRegistry.unregister(UNSPOKEN)
      ModifierRegistry.unregister(SPOKEN_ACTIONS)
      ModifierRegistry.unregister(END_FOCUS_WITH_KEYBOARD)
      ModifierRegistry.unregister(END_EDITING_ON_TAP_OUTSIDE)
      ModifierRegistry.unregister(STEADY_SCROLL)
    }

    Function("is24HourFormat") {
      DateFormat.is24HourFormat(context)
    }

    Function("fontScale") { context.resources.configuration.fontScale }

    View(ReorderableListView::class) {
      // onGlobalEvent carries the events of `modifiers`.
      Events("onGlobalEvent", "onWindowChange", "onMoveRow", "onFirstRowVisibleChange", "onUserScroll")

      OnViewDidUpdateProps { view: ReorderableListView -> view.propsDidUpdate() }

      AsyncFunction("scrollToKey") Coroutine { view: ReorderableListView, key: String ->
        view.scrollToKey(key)
      }
    }
    View(ReorderableRowView::class)

    View(DragAreaView::class) {
      Events("onGlobalEvent", "onDropRow", "onTurnPage", "onCancelDrag")
    }

    View(SwipeRowView::class) {
      Events("onAction")
    }

    View(SheetView::class) {
      Events("onHidden", "onBlocked", "onBack")

      AsyncFunction("hide") Coroutine { view: SheetView -> view.hide() }
    }

    View(RefreshBoxView::class) {
      Events("onRefresh")
    }

    View(ColorFieldView::class) {
      Events("onPick")
    }

    View(ClockFieldView::class) {
      Events("onPick")
    }

    View(AddFieldView::class) {
      Events("onGlobalEvent", "onAdd")

      OnViewDidUpdateProps { view: AddFieldView -> view.propsDidUpdate() }

      AsyncFunction("use") { view: AddFieldView, line: Int, used: String -> view.use(line, used) }
      AsyncFunction("blur") { view: AddFieldView -> view.blur() }
    }

    View(TitleFieldView::class) {
      Events("onGlobalEvent", "onTitle")

      OnViewDidUpdateProps { view: TitleFieldView -> view.propsDidUpdate() }

      AsyncFunction("setTitle") { view: TitleFieldView, move: Int, line: Int, title: String ->
        view.setTitle(move, line, title)
      }
      AsyncFunction("blur") { view: TitleFieldView -> view.blur() }
    }
  }
}
