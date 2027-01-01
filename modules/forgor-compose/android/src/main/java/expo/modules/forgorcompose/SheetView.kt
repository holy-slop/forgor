package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetState
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.UIComposableScope
import expo.modules.ui.composeOrNull
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.withContext

@OptimizedComposeProps
data class SheetProps(
  /** Nothing but [SheetView.hide] closes it; an attempt is told as `onBlocked`. */
  val blocked: MutableState<Boolean> = mutableStateOf(false),
  /** Back does something within the sheet and is told as `onBack`. */
  val handlesBack: MutableState<Boolean> = mutableStateOf(false),
  val containerColor: MutableState<android.graphics.Color?> = mutableStateOf(null)
) : ComposeProps

/**
 * Material's modal bottom sheet, always fully open, that can refuse to be closed. `@expo/ui`'s own can only
 * switch its gestures off, and then nobody hears that the user tried.
 */
@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("ViewConstructor")
class SheetView(context: Context, appContext: AppContext) : ExpoComposeView<SheetProps>(context, appContext) {
  override val props = SheetProps()
  private val onHidden by EventDispatcher<Unit>()
  private val onBlocked by EventDispatcher<Unit>()
  private val onBack by EventDispatcher<Unit>()

  private class Shown(val sheet: SheetState, val scope: CoroutineScope)

  private var shown: Shown? = null

  /** The app closes it, whatever `blocked` says. */
  private var isLeaving = false
  private var wasHidden = false
  private var isHeld = false

  private fun mayBecome(value: SheetValue): Boolean {
    if (value != SheetValue.Hidden || !props.blocked.value || isLeaving) return true
    // Asked already while a finger drags the sheet past the middle, but it may still bring it back.
    if (!isHeld) onBlocked(Unit)
    return false
  }

  /** Until it has moved out of the screen, or is gone in another way. */
  suspend fun hide() {
    isLeaving = true
    val shown = shown ?: return
    try {
      withContext(shown.scope.coroutineContext) { shown.sheet.hide() }
    } catch (_: CancellationException) {
      // The view went first.
    }
  }

  @Composable
  override fun ComposableScope.Content() {
    // The replacement for this can't refuse a change.
    @Suppress("DEPRECATION")
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = ::mayBecome)
    val scope = rememberCoroutineScope()
    DisposableEffect(sheet, scope) {
      shown = Shown(sheet, scope)
      onDispose { shown = null }
    }
    // Of the window below, whose field would otherwise bring its keyboard back afterwards.
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) { focus.clearFocus() }
    var hasFocus by remember { mutableStateOf(false) }
    var isFieldless by remember { mutableStateOf(false) }
    val taps = remember { SheetTaps() }
    ModalBottomSheet(
      onDismissRequest = {
        // Material calls this once for the gesture and once for the animation.
        if (!wasHidden && !isLeaving) onHidden(Unit)
        wasHidden = true
      },
      modifier = Modifier
        .windowInsetsPadding(WindowInsets.statusBars)
        .onFocusChanged { hasFocus = it.hasFocus }
        .pointerInput(Unit) {
          awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            isHeld = true
            try {
              do {
                val event = awaitPointerEvent(PointerEventPass.Initial)
              } while (event.changes.any { it.pressed })
            } finally {
              isHeld = false
            }
          }
        }
        .then(taps.watch()),
      sheetState = sheet,
      containerColor = props.containerColor.value.composeOrNull ?: BottomSheetDefaults.ContainerColor,
      contentColor = MaterialTheme.colorScheme.onSurface,
      // Above the keyboard, but behind the navigation bar: what scrolls ends with room for it.
      // Before Android 11 a window that opens while the keyboard closes may never hear that it is gone, and half
      // the sheet would stay empty. The keyboard is only there for a field of the sheet.
      contentWindowInsets = {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R || (hasFocus && !isFieldless)) WindowInsets.ime else WindowInsets(0)
      }
    ) {
      FirstFocus { isFieldless = it }
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) DarkBarBehindButtons()
      // Before Material's own handler, which would leave the sheet shrunk after a refused gesture.
      BackHandler(enabled = props.handlesBack.value || props.blocked.value) { onBack(Unit) }
      CompositionLocalProvider(LocalSheetTaps provides taps) { Children(UIComposableScope()) }
    }
  }
}

/** Android 7 can't draw the system's buttons dark. The app's own window has this bar from React Native. */
@Suppress("DEPRECATION")
@Composable
private fun DarkBarBehindButtons() {
  val window = (LocalView.current.parent as? DialogWindowProvider)?.window ?: return
  SideEffect { window.navigationBarColor = 0x801B1B1B.toInt() }
}
