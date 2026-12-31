package expo.modules.forgorcompose

import android.os.Build
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.focus.onFocusChanged

/**
 * For the start of a sheet or dialog. Android 8 and older give the focus of every new window to the first thing
 * that takes it. That was the first text field, sometimes with the keyboard, and a field that asked for the focus
 * itself got no keyboard, as it had the focus already. This takes it instead, unseen, and unheard by TalkBack.
 */
@Composable
internal fun FirstFocus(onChange: (Boolean) -> Unit = {}) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) Spacer(Modifier.onFocusChanged { onChange(it.isFocused) }.focusTarget())
}
