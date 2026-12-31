@file:OptIn(ExperimentalMaterial3ExpressiveApi::class)

package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.UIComposableScope
import expo.modules.ui.composeOrNull

@OptimizedComposeProps
data class RefreshBoxProps(
  val isRefreshing: MutableState<Boolean> = mutableStateOf(false),
  val color: MutableState<android.graphics.Color?> = mutableStateOf(null),
  val containerColor: MutableState<android.graphics.Color?> = mutableStateOf(null)
) : ComposeProps

/**
 * Material's pull to refresh. It counts as refreshing from the moment it is let go: `@expo/ui`'s waits for
 * JavaScript to say so, and by then Material has begun to put its indicator away.
 */
@SuppressLint("ViewConstructor")
class RefreshBoxView(context: Context, appContext: AppContext) : ExpoComposeView<RefreshBoxProps>(context, appContext) {
  override val props = RefreshBoxProps()
  private val onRefresh by EventDispatcher<Unit>()

  @Composable
  override fun ComposableScope.Content() {
    var pulled by remember { mutableStateOf(false) }
    val given = props.isRefreshing.value
    LaunchedEffect(given) { if (!given) pulled = false }
    val isRefreshing = pulled || given
    val state = rememberPullToRefreshState()
    PullToRefreshBox(
      isRefreshing = isRefreshing,
      onRefresh = {
        pulled = true
        onRefresh(Unit)
      },
      modifier = Modifier.fillMaxSize(),
      state = state,
      contentAlignment = Alignment.TopCenter,
      indicator = {
        PullToRefreshDefaults.LoadingIndicator(
          state = state,
          isRefreshing = isRefreshing,
          // Otherwise TalkBack stops at it on every screen, though it isn't to be seen: "0 percent, progress bar".
          modifier = Modifier.align(Alignment.TopCenter).then(if (isRefreshing) Modifier else Modifier.clearAndSetSemantics {}),
          color = props.color.value.composeOrNull ?: MaterialTheme.colorScheme.primary,
          containerColor = props.containerColor.value.composeOrNull ?: MaterialTheme.colorScheme.surfaceContainerHigh
        )
      }
    ) {
      Children(UIComposableScope())
    }
  }
}
