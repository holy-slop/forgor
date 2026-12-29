package expo.modules.forgorcompose

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.ui.Modifier
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.records.recordFromMap
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.ui.ModifierRegistry

private const val SYSTEM_BARS_PADDING = "systemBarsPadding"

@OptimizedRecord
data class SystemBarsPaddingParams(
  @Field val top: Boolean = false,
  @Field val bottom: Boolean = false
) : Record

class ForgorComposeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ForgorCompose")

    OnCreate {
      ModifierRegistry.register(SYSTEM_BARS_PADDING) { map, _, converterContext, _ ->
        val params = recordFromMap<SystemBarsPaddingParams>(map, converterContext)
        val bars = WindowInsets.systemBars.union(WindowInsets.displayCutout)
        Modifier
          .then(if (params.top) Modifier.windowInsetsPadding(bars.only(WindowInsetsSides.Top)) else Modifier)
          .then(if (params.bottom) Modifier.windowInsetsPadding(bars.only(WindowInsetsSides.Bottom)) else Modifier)
      }
    }

    OnDestroy {
      ModifierRegistry.unregister(SYSTEM_BARS_PADDING)
    }

    View(ReorderableListView::class) {
      // onGlobalEvent carries the events of `modifiers`.
      Events("onGlobalEvent", "onWindowChange", "onMoveRow", "onFirstRowVisibleChange")

      OnViewDidUpdateProps { view: ReorderableListView -> view.propsDidUpdate() }

      AsyncFunction("scrollToKey") Coroutine { view: ReorderableListView, key: String ->
        view.scrollToKey(key)
      }
    }
    View(ReorderableRowView::class)

    View(SwipeRowView::class) {
      Events("onAction")
    }

    View(TitleFieldView::class) {
      Events("onGlobalEvent", "onTitle")

      OnViewDidUpdateProps { view: TitleFieldView -> view.propsDidUpdate() }

      AsyncFunction("setTitle") { view: TitleFieldView, move: Int, line: Int, used: Int, title: String ->
        view.setTitle(move, line, used, title)
      }
      AsyncFunction("blur") { view: TitleFieldView -> view.blur() }
    }
  }
}
