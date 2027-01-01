package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.UnplacedAwareModifierNode
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ComposableScope
import expo.modules.kotlin.views.ComposeProps
import expo.modules.kotlin.views.ExpoComposeView
import expo.modules.kotlin.views.OptimizedComposeProps
import expo.modules.ui.ModifierList
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.UIComposableScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch

/** How near to a side of the screen a finger turns the page. */
private val PAGE_EDGE = 32.dp

/** A finger that stayed this near only held the row. */
private val HELD_STILL = 10.dp

private val LINE_WIDTH = 3.dp
private val SHORTEST_LINE = 20.dp

/** The row under the finger lets what it covers shine through; its old place stays, faded. */
private const val CARRIED_ALPHA = 0.8f
private const val LEFT_ALPHA = 0.3f

/** A refused or lost move doesn't keep the row in the air for longer. */
private const val LONGEST_FLIGHT_MILLIS = 600L

@OptimizedComposeProps
data class DragAreaProps(
  val enabled: MutableState<Boolean> = mutableStateOf(true),
  /** In dp, how far a level is indented; 0: there are none. */
  val indent: MutableState<Float> = mutableStateOf(0f),
  /** In dp, from the sides of a row to what is in it. */
  val inset: MutableState<Float> = mutableStateOf(0f),
  val turnsPages: MutableState<Boolean> = mutableStateOf(false),
  /** The number of the last drop that JavaScript has dealt with. */
  val handled: MutableState<Int> = mutableStateOf(0),
  val modifiers: MutableState<ModifierList> = mutableStateOf(emptyList())
) : ComposeProps

internal data class DropEvent(
  @Field val number: Int,
  @Field val id: String,
  @Field val collection: String,
  @Field val before: String?,
  @Field val parent: String?
) : Record

internal data class TurnEvent(@Field val by: Int) : Record

/** A list that takes part in the drags of a [DragArea]. Positions are in pixels from the top of its viewport. */
internal interface DropList {
  /** Null while it isn't placed: a pager keeps pages that it doesn't show, and those keep their last coordinates. */
  val coordinates: LayoutCoordinates?
  val outlines: Map<String, Outline>

  /** One of its rows shows its swipe actions; the next touch only closes it. */
  val isSwiped: Boolean

  /** The part of it that rows don't scroll behind. */
  val viewport: ClosedFloatingPointRange<Float>

  /** What of it is on the screen. */
  fun rows(): List<DropRow>

  /** The row's top, also of one that is scrolled away. */
  fun topOf(id: String): Float?
  fun heightOf(ids: Collection<String>): Float

  /** Whether it moved. */
  fun scroll(by: Float): Boolean
}

/** A row in the air: under the finger, and after the drop on its way to its place. */
internal class Lift(
  val id: String,
  /** With its subtasks. */
  val block: Set<String>,
  val home: Place,
  val list: DropList,
  val start: Offset,
  /** From the row's top left to the finger. */
  private val grip: Offset,
  val size: Size
) {
  var finger by mutableStateOf(start)
  var target: DropTarget? = null
  var line by mutableStateOf<Rect?>(null)
  var hasScrolled = false
  var isHeld by mutableStateOf(true)
    private set

  private var place by mutableStateOf(Offset.Zero)
  val topLeft get() = if (isHeld) finger - grip else place

  /** How much of the way is done. */
  var flown by mutableFloatStateOf(0f)
    private set

  fun letGo() {
    place = topLeft
    line = null
    isHeld = false
  }

  fun fly(from: Offset, to: Offset, done: Float) {
    place = lerp(from, to, done)
    flown = done
  }
}

/**
 * One drag over any number of lists: what a [DragAreaView] and the [ReorderableListView]s in it share. The lists lay
 * their rows out and scroll; everything else is here, because the page that the finger came down on can have gone.
 */
internal class DragArea(private val props: DragAreaProps, private val onDrop: (DropEvent) -> Unit, private val onTurn: (Int) -> Unit, private val onCancel: () -> Unit) {
  private val lists = ArrayList<DropList>()
  var lift by mutableStateOf<Lift?>(null)
    private set
  val isEnabled get() = props.enabled.value

  var coordinates: LayoutCoordinates? = null
  var scope: CoroutineScope? = null
  var haptics: HapticFeedback? = null
  var density = Density(1f)
  var isRtl = false
  private var pages = PageTurner(0f, 0f)
  private var lastDrop = 0

  fun add(list: DropList): () -> Unit {
    lists += list
    return { lists -= list }
  }

  fun isLifted(id: String) = lift?.let { id in it.block } == true

  /** How much of a row shows in its place: nothing once it has been dropped, until it has arrived. */
  fun alphaOf(id: String): Float {
    val lift = lift?.takeIf { id in it.block } ?: return 1f
    return if (lift.isHeld) LEFT_ALPHA else 0f
  }

  private fun px(dp: Float) = dp * density.density

  private fun frame(list: DropList): Rect? {
    val area = coordinates?.takeIf { it.isAttached } ?: return null
    val own = list.coordinates?.takeIf { it.isAttached } ?: return null
    return Rect(area.localPositionOf(own, Offset.Zero), Size(own.size.width.toFloat(), own.size.height.toFloat()))
  }

  /** The list at [x]; there are never two above each other. While a page turns the finger can be over either. */
  private fun listAt(x: Float): Pair<DropList, Rect>? =
    lists.mapNotNull { list -> frame(list)?.let { list to it } }.find { (_, frame) -> x >= frame.left && x < frame.right }

  private fun outlines(): Map<String, Outline> = buildMap { lists.forEach { putAll(it.outlines) } }

  // region Lifting

  suspend fun detectDrags(scope: PointerInputScope) = scope.awaitEachGesture {
    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
    if (!isEnabled || lift != null || lists.any { it.isSwiped }) return@awaitEachGesture
    if (!awaitLongPress(down)) return@awaitEachGesture
    val lift = lift(down.position) ?: return@awaitEachGesture
    try {
      if (carry(down, lift)) drop(lift)
    } finally {
      // Not dropped: the gesture was taken away, for example by a dialog.
      cancel(lift)
    }
  }

  private fun lift(finger: Offset): Lift? {
    if (!isEnabled || lift != null) return null
    val (list, frame) = listAt(finger.x)?.takeIf { (_, frame) -> finger in frame } ?: return null
    val row = list.rows().find { it.id != null && finger.y - frame.top in it } ?: return null
    val id = row.id ?: return null
    val outline = list.outlines[row.collection] ?: return null
    val landing = outline.placeOf(id) ?: return null
    pages = PageTurner(coordinates?.size?.width?.toFloat() ?: return null, px(PAGE_EDGE.value))
    haptics?.performHapticFeedback(HapticFeedbackType.LongPress)
    return Lift(
      id, outline.block(id).toSet(), Place(row.collection, landing), list, finger,
      grip = finger - Offset(frame.left, frame.top + row.top), size = Size(frame.width, row.bottom - row.top)
    ).also { lift = it }
  }

  /**
   * Follows the finger until it lifts, keeping every event from the rows, the scrolling and the pages. False: it was
   * cancelled, also by a second finger. After Back it still waits for the finger, which must not tap anything now.
   */
  private suspend fun AwaitPointerEventScope.carry(down: PointerInputChange, lift: Lift): Boolean {
    while (true) {
      val changes = awaitPointerEvent(PointerEventPass.Initial).changes
      val change = changes.find { it.id == down.id }
      val isTaken = change == null || change.isCancelled()
      changes.forEach { it.consume() }
      if (change == null || isTaken || changes.any { it.id != down.id && it.pressed }) return false
      if (lift.isHeld) lift.finger = change.position
      if (!change.pressed) return lift.isHeld
    }
  }

  // endregion

  /** What dragging does, for TalkBack: past the neighbour above (-1) or below (1). False: there is none any more. */
  fun move(id: String, direction: Int): Boolean {
    val (collection, outline) = outlines().entries.find { id in it.value.ids } ?: return false
    val landing = outline.step(id, direction)?.takeIf { isEnabled } ?: return false
    onDrop(DropEvent(++lastDrop, id, collection, landing.before, landing.parent))
    return true
  }

  // region Carrying

  /** One frame of a drag. */
  fun step(lift: Lift, now: Long, seconds: Float) {
    if (!lift.isHeld) return
    if (!isEnabled || outlines().values.none { lift.id in it.ids }) return cancel(lift)
    val (list, frame) = listAt(lift.finger.x) ?: return aim(lift)
    val (top, bottom) = list.viewport.let { it.start to it.endInclusive }
    val speed = edgeScroll(lift.finger.y - frame.top - top, bottom - top, px(SCROLL_EDGE.value), px(SCROLL_SPEED.value))
    if (speed != 0f && list.scroll(speed * seconds)) lift.hasScrolled = true
    // Lifting a row beside the edge doesn't turn the page yet.
    if (props.turnsPages.value && kotlin.math.abs(lift.finger.x - lift.start.x) > px(HELD_STILL.value)) {
      val side = pages.hold(lift.finger.x, now)
      if (side != 0) onTurn(if (isRtl) -side else side)
    }
    aim(lift)
  }

  /** Finds the place below the finger, and shows it with a line. */
  private fun aim(lift: Lift) {
    val (list, frame) = listAt(lift.finger.x) ?: return
    val indent = px(props.indent.value)
    val steps = levelSteps(lift.finger.x - lift.start.x, indent, isRtl)
    val next = findTarget(list.rows(), outlines(), lift.id, lift.block, lift.finger.y - frame.top, steps)
    val last = lift.target
    if (last != null && next != null && (last.collection != next.collection || last.landing != next.landing)) {
      haptics?.performHapticFeedback(HapticFeedbackType.SegmentTick)
    }
    lift.target = next
    lift.line = next?.let { target ->
      val inset = px(props.inset.value)
      val length = maxOf(frame.width - 2 * inset - target.landing.depth * indent, px(SHORTEST_LINE.value))
      val left = if (isRtl) frame.left + inset else frame.right - inset - length
      val half = px(LINE_WIDTH.value) / 2
      // Also where it is half behind the list's edge.
      val middle = (frame.top + target.y).coerceIn(frame.top + half, maxOf(frame.top + half, frame.bottom - half))
      Rect(left, middle - half, left + length, middle + half)
    }
  }

  // endregion

  // region Letting go

  private fun drop(lift: Lift) {
    // The finger may have moved since the last frame.
    aim(lift)
    val target = lift.target ?: return
    val now = outlines()
    // What is under a finger that only held the row can be other rows, which a sync moved there.
    val isStill = !lift.hasScrolled && (lift.finger - lift.start).getDistance() < px(HELD_STILL.value)
    if (isStill || stays(lift.id, target, lift.home, now)) return
    val (list, frame) = listAt(lift.finger.x) ?: return
    val outline = now[target.collection]
    val isSameGap = outline?.placeOf(lift.id)?.before == target.landing.before && outline?.ids?.contains(lift.id) == true
    val height = lift.list.heightOf(lift.block)
    val guess = Offset(
      frame.left + levels(lift, target.landing.depth),
      frame.top + restingTop(target.y, if (list === lift.list) list.topOf(lift.id) else null, height, isSameGap)
    )
    val number = ++lastDrop
    settle(lift, guess, number)
    onDrop(DropEvent(number, lift.id, target.collection, target.landing.before, target.landing.parent))
  }

  /** Puts a row back that the finger still holds. A dropped one is on its way and arrives. */
  fun cancel(lift: Lift? = this.lift) {
    if (lift == null || !lift.isHeld) return
    settle(lift, null, null)
    onCancel()
  }

  /** How far to the side a row goes to be [depth] deep. */
  private fun levels(lift: Lift, depth: Int): Float =
    (depth - lift.home.landing.depth) * px(props.indent.value) * if (isRtl) -1 else 1

  /** Where the row is now, if that is on the screen. */
  private fun placeOf(lift: Lift): Offset? {
    for (list in lists) {
      val frame = frame(list) ?: continue
      val row = list.rows().find { it.id == lift.id } ?: continue
      val depth = list.outlines[row.collection]?.depthOf(lift.id) ?: 0
      return Offset(frame.left + levels(lift, depth), frame.top + row.top)
    }
    return null
  }

  /**
   * Flies the row to its place: [guess], until JavaScript has answered the drop [number] and the lists tell where
   * it really is. That is its old place if the move was refused.
   */
  private fun settle(lift: Lift, guess: Offset?, number: Int?) {
    val from = lift.topLeft
    lift.letGo()
    val scope = scope
    if (scope == null) {
      this.lift = null
      return
    }
    scope.launch {
      val millis = MOVE_MILLIS * (currentCoroutineContext()[MotionDurationScale]?.scaleFactor ?: 1f)
      val start = withFrameMillis { it }
      var to = guess ?: from
      // The lists have measured the new order one frame after they got it.
      var answered = 0
      while (true) {
        val passed = withFrameMillis { it } - start
        if (number == null || props.handled.value >= number) answered++
        if (answered > 1) placeOf(lift)?.let { to = it }
        val done = if (millis > 0) (passed / millis).coerceAtMost(1f) else 1f
        lift.fly(from, to, FastOutSlowInEasing.transform(done))
        if ((done >= 1 && answered > 2) || passed > LONGEST_FLIGHT_MILLIS) break
      }
    }.invokeOnCompletion {
      if (this.lift === lift) this.lift = null
    }
  }

  // endregion
}

internal val LocalDragArea = staticCompositionLocalOf<DragArea?> { null }

/** The lifted row as it looks, drawn by its own list and shown by the area. */
internal val LocalCarriedRow = staticCompositionLocalOf<GraphicsLayer?> { null }

/** Gives the coordinates while the layout is placed, and null once it isn't any more. */
internal fun Modifier.whilePlaced(onChange: (LayoutCoordinates?) -> Unit): Modifier = this then WhilePlaced(onChange)

private data class WhilePlaced(val onChange: (LayoutCoordinates?) -> Unit) : ModifierNodeElement<WhilePlacedNode>() {
  override fun create() = WhilePlacedNode(onChange)
  override fun update(node: WhilePlacedNode) {
    node.onChange = onChange
  }
}

// Not `onPlaced`: that isn't called for what is inside a page that is placed again.
private class WhilePlacedNode(var onChange: (LayoutCoordinates?) -> Unit) :
  Modifier.Node(), GlobalPositionAwareModifierNode, UnplacedAwareModifierNode {
  override fun onGloballyPositioned(coordinates: LayoutCoordinates) = onChange(coordinates)
  override fun onUnplaced() = onChange(null)
}

/** On every row of a list in a [DragArea]: fades it while it is lifted, and keeps its picture. */
internal fun Modifier.carried(area: DragArea, picture: GraphicsLayer, id: String): Modifier = this
  .graphicsLayer { alpha = area.alphaOf(id) }
  .drawWithContent {
    // Not once it is dropped: it may be indented differently then.
    if (area.lift?.let { it.id == id && it.isHeld } == true) picture.record { this@drawWithContent.drawContent() }
    drawContent()
  }

/**
 * Around one or more [ReorderableListView]s whose rows are dragged among and between them: from level to level, to
 * another column, and by holding them at the side of the screen to another page.
 */
@SuppressLint("ViewConstructor")
class DragAreaView(context: Context, appContext: AppContext) : ExpoComposeView<DragAreaProps>(context, appContext) {
  override val props = DragAreaProps()
  private val onDropRow by EventDispatcher<DropEvent>()
  private val onTurnPage by EventDispatcher<TurnEvent>()
  private val onCancelDrag by EventDispatcher<Unit>()

  private val area = DragArea(props, { onDropRow(it) }, { onTurnPage(TurnEvent(it)) }, { onCancelDrag(Unit) })

  @Composable
  override fun ComposableScope.Content() {
    area.scope = rememberCoroutineScope()
    area.haptics = LocalHapticFeedback.current
    area.density = LocalDensity.current
    area.isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val picture = rememberGraphicsLayer()
    val lift = area.lift
    if (lift?.isHeld == true) {
      BackHandler { area.cancel() }
      BackKey { area.cancel() }
      LaunchedEffect(lift) {
        var last = withFrameMillis { it }
        while (lift.isHeld) {
          withFrameMillis { now ->
            area.step(lift, now, ((now - last) / 1000f).coerceAtMost(0.1f))
            last = now
          }
        }
      }
    }

    Box(
      modifier = ModifierRegistry.applyModifiers(props.modifiers.value, appContext, this@Content, globalEventDispatcher)
        .onPlaced { area.coordinates = it }
        .pointerInput(area) { area.detectDrags(this) }
    ) {
      CompositionLocalProvider(LocalDragArea provides area, LocalCarriedRow provides picture) {
        Children(UIComposableScope())
      }
      if (lift != null) Carried(lift, picture, Modifier.matchParentSize())
    }
  }

  @Composable
  private fun Carried(lift: Lift, picture: GraphicsLayer, modifier: Modifier) {
    val background = MaterialTheme.colorScheme.surfaceContainerHigh
    val color = MaterialTheme.colorScheme.primary
    val size = with(LocalDensity.current) { lift.size.toDpSize() }
    // The line is on top: the row must not hide where it lands.
    Box(modifier.drawWithContent {
      drawContent()
      lift.line?.let { drawRoundRect(color, it.topLeft, it.size, CornerRadius(it.height / 2)) }
    }) {
      Box(
        Modifier
          .wrapContentSize(AbsoluteAlignment.TopLeft, unbounded = true)
          .requiredSize(size)
          .graphicsLayer {
            val topLeft = lift.topLeft
            translationX = topLeft.x
            translationY = topLeft.y
            alpha = CARRIED_ALPHA + (1 - CARRIED_ALPHA) * lift.flown
            // Gone before the background starts to fade, which would show the shadow below it.
            shadowElevation = (1 - 3 * lift.flown).coerceAtLeast(0f) * LIFTED_ELEVATION.toPx()
            shape = RoundedCornerShape(LIFTED_CORNER)
          }
          .drawBehind {
            drawRoundRect(background, alpha = (1.5f * (1 - lift.flown)).coerceAtMost(1f), cornerRadius = CornerRadius(LIFTED_CORNER.toPx()))
            drawLayer(picture)
          }
      )
    }
  }
}
