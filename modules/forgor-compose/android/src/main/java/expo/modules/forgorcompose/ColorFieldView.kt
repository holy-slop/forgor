package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.composeOrNull

private val HUES = List(7) { Color.hsv((it * 60f) % 360f, 1f, 1f) }

@OptimizedComposeProps
data class ColorFieldProps(
  val color: MutableState<android.graphics.Color?> = mutableStateOf(null),
  /** The `count` of the last event that JavaScript has heard. */
  val heard: MutableState<Int> = mutableStateOf(0)
) : ComposeProps

internal data class ColorEvent(@Field val color: String, @Field val count: Int) : Record

/**
 * Whether the colour from JavaScript is one to show. During a drag it is usually an earlier one of the
 * field's own, late: only after hearing of all `sent` can JavaScript mean something else.
 */
internal fun isNews(given: Int, heard: Int, shown: Int, sent: Int) = heard == sent && given != shown

private data class Hsv(val hue: Float, val saturation: Float, val value: Float) {
  val color: Color get() = Color.hsv(hue, saturation, value)
  val hex: String get() = "#%06X".format(color.toArgb() and 0xFFFFFF)

  companion object {
    fun of(argb: Int) = FloatArray(3).let {
      android.graphics.Color.colorToHSV(argb, it)
      Hsv(it[0], it[1], it[2])
    }
  }
}

/** Any colour: a field of saturation (across) and brightness (up), and a bar with the hue. */
@SuppressLint("ViewConstructor")
class ColorFieldView(context: Context, appContext: AppContext) : ExpoComposeView<ColorFieldProps>(context, appContext) {
  override val props = ColorFieldProps()
  private val onPick by EventDispatcher<ColorEvent>()

  /** Kept here, because grey has no hue and black no saturation. */
  private var picked by mutableStateOf(Hsv(210f, 1f, 1f))
  private var sent = 0

  private fun pick(next: Hsv) {
    if (next == picked) return
    picked = next
    onPick(ColorEvent(next.hex, ++sent))
  }

  @Composable
  override fun ComposableScope.Content() {
    val given = props.color.value.composeOrNull?.toArgb()
    if (given != null && isNews(given, props.heard.value, picked.color.toArgb(), sent)) picked = Hsv.of(given)
    FirstFocus()
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
      Canvas(
        Modifier
          .fillMaxWidth()
          .height(180.dp)
          .clip(RoundedCornerShape(16.dp))
          .touch { x, y -> pick(picked.copy(saturation = x, value = 1 - y)) }
          .semantics {
            contentDescription = "Saturation and brightness"
            stateDescription = picked.hex
          }
      ) {
        drawRect(Brush.horizontalGradient(listOf(Color.White, Color.hsv(picked.hue, 1f, 1f))))
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black)))
        thumb(Offset(picked.saturation * size.width, (1 - picked.value) * size.height), picked.color)
      }
      Canvas(
        Modifier
          .fillMaxWidth()
          .height(32.dp)
          .clip(CircleShape)
          .touch { x, _ -> pick(picked.copy(hue = (x * 360f).coerceAtMost(359.9f))) }
          .semantics {
            contentDescription = "Hue"
            progressBarRangeInfo = ProgressBarRangeInfo(picked.hue, 0f..360f)
            setProgress { pick(picked.copy(hue = it.coerceIn(0f, 359.9f))); true }
          }
      ) {
        drawRect(Brush.horizontalGradient(HUES))
        thumb(Offset(picked.hue / 360f * size.width, size.height / 2), Color.hsv(picked.hue, 1f, 1f))
      }
    }
  }
}

/** Wherever the finger is, as fractions of the size. */
@Composable
private fun Modifier.touch(at: (x: Float, y: Float) -> Unit): Modifier {
  val current by rememberUpdatedState(at)
  return pointerInput(Unit) {
    fun report(position: Offset) =
      current((position.x / size.width).coerceIn(0f, 1f), (position.y / size.height).coerceIn(0f, 1f))
    awaitEachGesture {
      val down = awaitFirstDown()
      down.consume()
      report(down.position)
      drag(down.id) {
        it.consume()
        report(it.position)
      }
    }
  }
}

private fun DrawScope.thumb(at: Offset, color: Color) {
  val radius = 12.dp.toPx()
  val center = Offset(at.x.coerceIn(radius, size.width - radius), at.y.coerceIn(radius, size.height - radius))
  drawCircle(color, radius, center)
  drawCircle(Color.Black.copy(alpha = 0.3f), radius, center, style = Stroke(4.dp.toPx()))
  drawCircle(Color.White, radius, center, style = Stroke(3.dp.toPx()))
}
