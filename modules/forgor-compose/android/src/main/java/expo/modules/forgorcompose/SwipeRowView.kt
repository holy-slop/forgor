package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.BitmapDrawable
import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.AnchoredDraggableState
import androidx.compose.foundation.gestures.DraggableAnchors
import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.gestures.anchoredDraggable
import androidx.compose.foundation.gestures.animateTo
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.Interaction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.OptimizedRecord
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ExpoUIModule
import expo.modules.ui.UIComposableScope
import expo.modules.ui.applyTestTag
import expo.modules.ui.compose
import expo.modules.ui.graphics.ImageLoader
import expo.modules.ui.graphics.ImageSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

private val ACTION_WIDTH = 76.dp
private val ICON_SIZE = 24.dp
private val LABEL_GAP = 2.dp

/** Large text widens the actions, but never so far that they fill the row. */
private const val MAX_WIDTH_SCALE = 1.5f

private val SPRING = spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 1f)

@OptimizedRecord
data class SwipeActionRecord(
  @Field val id: String = "",
  @Field val label: String = "",
  @Field val icon: ImageSource? = null,
  @Field val color: android.graphics.Color? = null,
  @Field val testID: String? = null,
  @Field val accessibilityLabel: String? = null
) : Record {
  val spoken: String get() = accessibilityLabel ?: label
}

@OptimizedComposeProps
data class SwipeRowProps(
  val start: MutableState<List<SwipeActionRecord>> = mutableStateOf(emptyList()),
  val end: MutableState<List<SwipeActionRecord>> = mutableStateOf(emptyList()),
  val startFullSwipe: MutableState<Boolean> = mutableStateOf(false),
  val endFullSwipe: MutableState<Boolean> = mutableStateOf(false),
  val enabled: MutableState<Boolean> = mutableStateOf(true)
) : ComposeProps

internal data class SwipeActionEvent(
  @Field val side: String,
  @Field val id: String
) : Record

/** The one row of a list that shows its actions. */
internal class OpenSwipe {
  private var row by mutableStateOf<SwipeState?>(null)

  val isOpen: Boolean get() = row != null

  fun contains(position: Offset): Boolean = row?.bounds()?.contains(position) == true

  fun close() {
    row?.close()
  }

  fun opened(opened: SwipeState) {
    if (row === opened) return
    row?.close()
    row = opened
  }

  fun closed(closed: SwipeState) {
    if (row === closed) row = null
  }
}

internal val LocalOpenSwipe = staticCompositionLocalOf<OpenSwipe?> { null }

/** The key of the row a view is in. The views of the row being edited go on to the next one, which starts closed. */
internal val LocalRowKey = compositionLocalOf<String?> { null }

/**
 * Where a row in a list puts its TalkBack actions. The list adds its own and sets them on one element,
 * because TalkBack offers those of the nearest one only.
 */
internal val LocalRowActions = compositionLocalOf<MutableState<List<CustomAccessibilityAction>>?> { null }

internal enum class Rest { Closed, Left, Right, LeftEnd, RightEnd }

/** The actions on one physical side of the row. */
internal class Tray(val side: String, val actions: List<SwipeActionRecord>, fullSwipe: Boolean, actionWidth: Float) {
  val fullSwipe = fullSwipe && actions.isNotEmpty()
  val width = actions.size * actionWidth
}

/** How far a row is moved aside: positive shows [left], negative [right]. */
internal class SwipeState(private val scope: CoroutineScope, private val run: (side: String, id: String) -> Unit) {
  internal var coordinates: LayoutCoordinates? = null
  internal var drag by mutableStateOf(AnchoredDraggableState(Rest.Closed))
    private set
  private var width by mutableIntStateOf(0)
  private var left by mutableStateOf(Tray("start", emptyList(), false, 0f))
  private var right by mutableStateOf(Tray("end", emptyList(), false, 0f))

  /** 0 until the first layout. */
  val offset: Float get() = drag.offset.takeUnless(Float::isNaN) ?: 0f
  val isOpen by derivedStateOf { offset != 0f }

  private fun tray(offset: Float) = if (offset > 0) left else right

  @Composable
  private fun shownTray(): Tray? {
    val side by remember { derivedStateOf { offset.compareTo(0f) } }
    return if (side == 0) null else tray(side.toFloat())
  }

  /** On its way back to closed. Until it is there, another tap must not run an action again, nor a finger hold the row open. */
  var isClosing by mutableStateOf(false)
    private set

  /** From the moment a finger takes the row, or it starts to close, until it lies still. */
  private var isMoving by mutableStateOf(false)
  private var isHeld by mutableStateOf(false)

  /** Tells at once when a finger takes the row or lets go; a flow would tell a frame later. */
  val interactions = object : MutableInteractionSource {
    override val interactions = emptyFlow<Interaction>()

    override suspend fun emit(interaction: Interaction) {
      tryEmit(interaction)
    }

    override fun tryEmit(interaction: Interaction): Boolean {
      if (interaction is DragInteraction.Start) isMoving = true
      isHeld = interaction is DragInteraction.Start
      return true
    }
  }

  /** Letting go now runs the outermost action. */
  private val isArmed by derivedStateOf {
    val tray = tray(offset)
    tray.fullSwipe && abs(offset) > fullSwipeAt(tray.width, width.toFloat())
  }

  fun bounds() = coordinates?.takeIf { it.isAttached }?.boundsInRoot()

  fun close() {
    if (isClosing) return
    isClosing = true
    // Otherwise it closes when the finger lifts.
    if (!isHeld) {
      isMoving = true
      scope.launch {
        try {
          drag.animateTo(Rest.Closed, SPRING)
        } finally {
          // Also when something else holds the row, as `show` does: it would count as closing for ever.
          cameToRest()
        }
      }
    }
  }

  /** This is another row now, and closed, whatever was happening to the one before. */
  fun startAnew() {
    val anchors = drag.anchors
    drag = AnchoredDraggableState(Rest.Closed)
    if (anchors.size > 0) drag.updateAnchors(anchors, Rest.Closed)
    isHeld = false
    isClosing = false
    isMoving = false
  }

  fun act(tray: String, action: SwipeActionRecord) {
    if (isClosing || !isOpen) return
    run(tray, action.id)
    close()
  }

  private fun cameToRest() {
    // A finger took it in the last moment.
    if (isHeld) return
    isClosing = false
    isMoving = false
  }

  /**
   * Gives the row other actions once it lies still. New anchors during a drag or its settling would
   * start the settling again, which can run an action twice, and leave the row taking every later touch
   * for a drag.
   */
  suspend fun show(left: Tray, right: Tray, width: Int) {
    if (width == 0) return
    do {
      snapshotFlow { isMoving }.first { !it }
      // Whatever moved the row last may still be about to let go of it.
      if (drag.anchors.size > 0) drag.anchoredDrag(MutatePriority.PreventUserInput) {}
    } while (isMoving)
    layOut(left, right, width)
  }

  private fun layOut(left: Tray, right: Tray, width: Int) {
    this.left = left
    this.right = right
    val anchors = DraggableAnchors {
      Rest.Closed at 0f
      if (left.width > 0) Rest.Left at left.width
      if (right.width > 0) Rest.Right at -right.width
      if (left.fullSwipe) Rest.LeftEnd at width.toFloat()
      if (right.fullSwipe) Rest.RightEnd at -width.toFloat()
    }
    val target = drag.targetValue.takeIf(anchors::hasPositionFor) ?: Rest.Closed
    drag.updateAnchors(anchors, target)
  }

  internal val settling = object : FlingBehavior {
    override suspend fun ScrollScope.performFling(initialVelocity: Float): Float {
      val from = offset
      val direction = if (from < 0 || (from == 0f && initialVelocity < 0)) -1 else 1
      val tray = if (direction > 0) left else right
      val result = if (isClosing) {
        Settle.Closed
      } else {
        settle(abs(from), initialVelocity * direction, tray.width, width.toFloat(), tray.fullSwipe)
      }
      isClosing = result != Settle.Open
      if (result == Settle.Full) run(tray.side, tray.actions.first().id)
      animate(from, if (isClosing) 0f else tray.width * direction, animationSpec = SPRING) { value, _ ->
        // From where it really is, not from the last value: rounding would add up, and it would never be quite closed.
        scrollBy(value - offset)
      }
      cameToRest()
      return 0f
    }
  }

  @Composable
  fun Content(start: List<SwipeActionRecord>, end: List<SwipeActionRecord>, startFull: Boolean, endFull: Boolean,
    icons: ImageLoader?, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val actionWidth = with(density) { ACTION_WIDTH.toPx() * fontScale.coerceIn(1f, MAX_WIDTH_SCALE) }
    val ltr = LocalLayoutDirection.current == LayoutDirection.Ltr
    LaunchedEffect(start, end, startFull, endFull, actionWidth, ltr, width) {
      val first = Tray("start", start, startFull, actionWidth)
      val last = Tray("end", end, endFull, actionWidth)
      if (ltr) show(first, last, width) else show(last, first, width)
    }

    if (isOpen) {
      // Composed only now, so that it comes before every other Back handler on the screen.
      BackHandler(onBack = ::close)
      BackKey(::close)
    }
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(isArmed) {
      if (isArmed) haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
    }

    Box(
      modifier = Modifier
        .fillMaxWidth()
        .clipToBounds()
        .onSizeChanged { width = it.width }
        .onPlaced { coordinates = it }
        .anchoredDraggable(
          state = drag,
          reverseDirection = false,
          orientation = Orientation.Horizontal,
          // Never taken from a finger that holds it: the row would stay where it is.
          enabled = isHeld || (!isClosing && (left.actions.isNotEmpty() || right.actions.isNotEmpty())),
          interactionSource = interactions,
          flingBehavior = settling
        )
    ) {
      shownTray()?.let { tray ->
        Actions(tray, actionWidth.roundToInt(), icons, Modifier.matchParentSize())
      }
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .absoluteOffset { IntOffset(offset.roundToInt(), 0) }
          .pointerInput(Unit) {
            awaitEachGesture {
              val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
              if (isOpen && swallowTap(down)) close()
            }
          }
      ) {
        content()
      }
    }
  }

  /** The actions share the uncovered part of the row; once armed, the outermost takes all of it. */
  @Composable
  private fun Actions(tray: Tray, actionWidth: Int, icons: ImageLoader?, modifier: Modifier) {
    val armed by animateFloatAsState(if (isArmed) 1f else 0f, label = "armed")
    Layout(
      modifier = modifier,
      content = {
        for (action in tray.actions) ActionButton(action, actionWidth, icons) { act(tray.side, action) }
      }
    ) { measurables, constraints ->
      val shown = abs(offset).roundToInt()
      val share = shown.toFloat() / measurables.size
      val outer = share + (shown - share) * armed
      val others = if (measurables.size > 1) (shown - outer) / (measurables.size - 1) else 0f
      // Ends are rounded, not widths, so that no gap shows between two actions.
      val ends = measurables.indices.map { (outer + it * others).roundToInt() }
      val placeables = measurables.mapIndexed { index, measurable ->
        val width = (ends[index] - (ends.getOrNull(index - 1) ?: 0)).coerceAtLeast(0)
        measurable.measure(Constraints.fixed(width, constraints.maxHeight))
      }
      layout(constraints.maxWidth, constraints.maxHeight) {
        placeables.forEachIndexed { index, placeable ->
          placeable.place(if (offset > 0) ends[index] - placeable.width else constraints.maxWidth - ends[index], 0)
        }
      }
    }
  }
}

@Composable
private fun ActionButton(action: SwipeActionRecord, width: Int, icons: ImageLoader?, onClick: () -> Unit) {
  val background = action.color.compose
  val tint = if (background.luminance() > 0.5f) Color.Black else Color.White
  Box(
    modifier = Modifier
      .applyTestTag(action.testID)
      .semantics { contentDescription = action.spoken }
      .clickable(role = Role.Button, onClick = onClick)
      .background(background)
      .clipToBounds(),
    contentAlignment = Alignment.Center
  ) {
    // Laid out at its full width, so that nothing moves while the action is only partly shown.
    Layout(
      modifier = Modifier.clearAndSetSemantics {},
      content = {
        rememberIcon(action.icon, icons)?.let { Icon(it, null, Modifier.size(ICON_SIZE), tint) } ?: Box(Modifier)
        Text(action.label, color = tint, style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center)
      }
    ) { (icon, label), constraints ->
      val maxWidth = width - 2 * LABEL_GAP.roundToPx()
      val longestWord = label.minIntrinsicWidth(Constraints.Infinity)
      val text = label.measure(Constraints(maxWidth = maxWidth))
      val image = icon.measure(Constraints())
      val gap = if (image.height > 0) LABEL_GAP.roundToPx() else 0
      val both = image.height == 0 || fitsLabel(longestWord, maxWidth, image.height + gap + text.height, constraints.maxHeight)
      val height = if (both) image.height + gap + text.height else image.height
      layout(constraints.maxWidth, height.coerceAtMost(constraints.maxHeight)) {
        image.place((constraints.maxWidth - image.width) / 2, 0)
        if (both) text.place((constraints.maxWidth - text.width) / 2, image.height + gap)
      }
    }
  }
}

@SuppressLint("DiscouragedApi")
@Composable
private fun rememberIcon(source: ImageSource?, loader: ImageLoader?): Painter? {
  val context = LocalContext.current
  val image by produceState<ImageLoader.ImageResult?>(null, source, loader) {
    // A release build bundles images as resources and gives only their name.
    val uri = source?.uri?.let {
      if (':' in it) it else "res:/" + context.resources.getIdentifier(it, "drawable", context.packageName)
    }
    value = if (uri == null) null else loader?.loadFromUri(uri)
  }
  image?.imageVector?.let { return rememberVectorPainter(it) }
  val bitmap = (image?.drawable as? BitmapDrawable)?.bitmap ?: return null
  return remember(bitmap) { BitmapPainter(bitmap.asImageBitmap()) }
}

/** A row with actions behind it, revealed by moving it sideways. */
@SuppressLint("ViewConstructor")
class SwipeRowView(context: Context, appContext: AppContext) :
  ExpoComposeView<SwipeRowProps>(context, appContext) {
  override val props = SwipeRowProps()
  private val onAction by EventDispatcher<SwipeActionEvent>()

  private val icons by lazy { appContext.registry.getModule<ExpoUIModule>()?.imageLoader }

  @Composable
  override fun ComposableScope.Content() {
    val scope = rememberCoroutineScope()
    val state = remember { SwipeState(scope) { side, id -> onAction(SwipeActionEvent(side, id)) } }
    val key = LocalRowKey.current
    var shownKey by remember { mutableStateOf(key) }
    if (key != shownKey) {
      // Not in an effect: the new row would be drawn open once.
      shownKey = key
      state.startAnew()
    }
    val enabled = props.enabled.value
    val start = if (enabled) props.start.value else emptyList()
    val end = if (enabled) props.end.value else emptyList()

    val group = LocalOpenSwipe.current
    LaunchedEffect(state, group) {
      snapshotFlow { state.isOpen }.collect { if (it) group?.opened(state) else group?.closed(state) }
    }
    DisposableEffect(state, group) {
      onDispose { group?.closed(state) }
    }

    val spoken = remember(start, end) {
      fun actions(side: String, actions: List<SwipeActionRecord>) = actions.map { action ->
        CustomAccessibilityAction(action.spoken) {
          onAction(SwipeActionEvent(side, action.id))
          true
        }
      }
      actions("start", start) + actions("end", end)
    }
    val rowActions = LocalRowActions.current
    if (rowActions != null) {
      SideEffect { rowActions.value = spoken }
      DisposableEffect(rowActions) {
        onDispose { rowActions.value = emptyList() }
      }
    }

    Box(if (rowActions == null && spoken.isNotEmpty()) Modifier.semantics { customActions = spoken } else Modifier) {
      state.Content(start, end, props.startFullSwipe.value, props.endFullSwipe.value, icons) {
        Children(UIComposableScope())
      }
    }
  }
}

/**
 * Back as a key, which React Native's activity hands to the app's own handlers without asking any
 * `BackHandler` first. It comes that way on Android 16 too, because app.json turns predictive back off.
 */
@Composable
internal fun BackKey(onBack: () -> Unit) {
  val view = LocalView.current
  DisposableEffect(view, onBack) {
    val listener = ViewCompat.OnUnhandledKeyEventListenerCompat { _, event ->
      if (event.keyCode != KeyEvent.KEYCODE_BACK) return@OnUnhandledKeyEventListenerCompat false
      if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) onBack()
      true
    }
    ViewCompat.addOnUnhandledKeyEventListener(view, listener)
    onDispose { ViewCompat.removeOnUnhandledKeyEventListener(view, listener) }
  }
}
