package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import androidx.compose.animation.core.AnimationVector
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.TwoWayConverter
import androidx.compose.animation.core.VectorizedFiniteAnimationSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.AccessibilityAction
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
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
import expo.modules.ui.UIComposableScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.abs
import kotlin.math.roundToInt

/** How close to the list's ends a drag scrolls it, and how fast at most, per second. */
internal val SCROLL_EDGE = 72.dp
internal val SCROLL_SPEED = 900.dp

internal val LIFTED_CORNER = 12.dp
internal val LIFTED_ELEVATION = 6.dp

/** Longer than a Back gesture usually takes. */
private const val BACK_MILLIS = 600L

/** What the lazy column calls the row being edited, whichever it is. No key of JavaScript's has a NUL. */
private const val EDITED = "\u0000edited"

/** LazyColumn finds an item by its key only this near the visible ones. Beyond, the edited row would be composed anew. */
private const val FINDABLE_ROWS = 90

/** How long `scrollToKey` waits for a row JavaScript is still adding or mounting. */
private const val ROW_TIMEOUT_MILLIS = 1000L

@OptimizedRecord
data class ListPadding(
  @Field val top: Float = 0f,
  @Field val bottom: Float = 0f
) : Record

@OptimizedComposeProps
data class ReorderableListProps(
  val itemKeys: MutableState<List<String>> = mutableStateOf(emptyList()),
  val sections: MutableState<List<String?>> = mutableStateOf(emptyList()),
  val draggable: MutableState<List<Boolean>> = mutableStateOf(emptyList()),
  /** In a [DragAreaView]: of each row the collection it is in, or null; how deep it is nested; and whether it only stands for the collection, as its `title` or `placeholder`. */
  val collections: MutableState<List<String?>> = mutableStateOf(emptyList()),
  val depths: MutableState<List<Int>> = mutableStateOf(emptyList()),
  val zones: MutableState<List<String?>> = mutableStateOf(emptyList()),
  val revision: MutableState<Int> = mutableStateOf(0),
  val keepMounted: MutableState<List<String>> = mutableStateOf(emptyList()),
  /** The row being edited. It keeps its composition, and with it the focus and the keyboard, when this names another row. */
  val editing: MutableState<String?> = mutableStateOf(null),
  val estimatedItemSize: MutableState<Float> = mutableStateOf(64f),
  val contentPadding: MutableState<ListPadding> = mutableStateOf(ListPadding()),
  val modifiers: MutableState<ModifierList> = mutableStateOf(emptyList())
) : ComposeProps

internal data class WindowChangeEvent(
  @Field val first: Int,
  @Field val last: Int,
  @Field val dragged: String?
) : Record

internal data class FirstRowVisibleEvent(@Field val visible: Boolean) : Record

@OptimizedComposeProps
data class ReorderableRowProps(
  val itemKey: MutableState<String> = mutableStateOf("")
) : ComposeProps

/** One mounted row; [ReorderableListView] shows it at its key's place. */
@SuppressLint("ViewConstructor")
class ReorderableRowView(context: Context, appContext: AppContext) :
  ExpoComposeView<ReorderableRowProps>(context, appContext) {
  override val props = ReorderableRowProps()

  @Composable
  override fun ComposableScope.Content() {
    Children(this)
  }
}

/**
 * Calls [onScroll] when an accessibility service scrolls the list, which is no drag. The list has set its own
 * actions by now, because its semantics are further inside, and these pass everything on to them.
 */
private fun SemanticsPropertyReceiver.reportScrolls(onScroll: () -> Unit) {
  val list = this as? SemanticsConfiguration ?: return
  list.getOrNull(SemanticsActions.ScrollBy)?.let { own ->
    this[SemanticsActions.ScrollBy] = AccessibilityAction(own.label) { x: Float, y: Float ->
      onScroll()
      own.action?.invoke(x, y) ?: false
    }
  }
  list.getOrNull(SemanticsActions.ScrollToIndex)?.let { own ->
    this[SemanticsActions.ScrollToIndex] = AccessibilityAction(own.label) { index: Int ->
      onScroll()
      own.action?.invoke(index) ?: false
    }
  }
}

/** Fades a removed row out, but not one that shows on as the edited row or is on its way to another list. Asked when the row goes, not when it was composed. */
private class UnlessSwapped(private val isSwapped: () -> Boolean) : FiniteAnimationSpec<Float> {
  override fun <V : AnimationVector> vectorize(converter: TwoWayConverter<Float, V>): VectorizedFiniteAnimationSpec<V> =
    (if (isSwapped()) snap() else tween<Float>(MOVE_MILLIS)).vectorize(converter)
}

/**
 * A lazy column over all [ReorderableListProps.itemKeys]. JavaScript mounts only the rows near the
 * visible ones, as [ReorderableRowView] children found by key; the others show an empty space of the
 * height they last had.
 *
 * During a drag the list itself keeps its order. The dragged row follows the finger and the others
 * make room, both by drawing them elsewhere. After the drop this lasts until JavaScript has answered
 * that move: with another order, or without one, which sends the row back. [Reorder] holds these rules.
 *
 * In a [DragAreaView] that does the dragging, and the list only says where its rows are ([DropList]).
 */
@SuppressLint("ViewConstructor")
class ReorderableListView(context: Context, appContext: AppContext) :
  ExpoComposeView<ReorderableListProps>(context, appContext) {
  override val props = ReorderableListProps()
  private val onWindowChange by EventDispatcher<WindowChangeEvent>()
  private val onMoveRow by EventDispatcher<MoveRowEvent>()
  private val onFirstRowVisibleChange by EventDispatcher<FirstRowVisibleEvent>()
  private val onUserScroll by EventDispatcher<Unit>()

  private val listState = LazyListState()
  private val openSwipe = OpenSwipe()

  /** Whether the touch [WatchTouches] saw last got to the list. */
  private var isTouched = false

  private val density = resources.displayMetrics.density

  /** The composition's scope, for its frame clock and the system's animation speed. */
  private val scope = MutableStateFlow<CoroutineScope?>(null)

  private val childrenVersion = mutableIntStateOf(0)
  private val mounted by derivedStateOf {
    childrenVersion.intValue
    buildMap {
      for (index in 0..<childCount) {
        (getChildAt(index) as? ReorderableRowView)?.let { put(it.props.itemKey.value, it) }
      }
    }
  }

  private val rows = Rows { (props.estimatedItemSize.value * density).roundToInt().coerceAtLeast(1) }
  private val reorder = Reorder(rows)
  private val motions = HashMap<String, RowMotion>()

  private var area by mutableStateOf<DragArea?>(null)

  /** The rows of each collection, for a [DragArea]. */
  private val outlines by derivedStateOf {
    val collections = props.collections.value
    val keys = props.itemKeys.value
    val zones = props.zones.value
    collections.indices.filter { collections[it] != null }.groupBy { collections[it]!! }.mapValues { (_, all) ->
      val rows = all.filter { zones.getOrNull(it) == null && it < keys.size }
      Outline(rows.map(keys::get), rows.map { props.depths.value.getOrElse(it) { 0 } })
    }
  }

  private val inArea = object : DropList {
    override var coordinates: LayoutCoordinates? = null
    override val outlines get() = this@ReorderableListView.outlines
    override val isSwiped get() = openSwipe.isOpen
    override val viewport: ClosedFloatingPointRange<Float>
      get() = listState.layoutInfo.run { beforeContentPadding.toFloat()..(viewportSize.height - afterContentPadding).toFloat() }

    override fun rows(): List<DropRow> {
      val info = listState.layoutInfo
      return info.visibleItemsInfo.mapNotNull { item ->
        // By its key: the list may still be laid out as it was before the newest props.
        val key = item.key as? String
        val row = rows.table.indexes[key] ?: return@mapNotNull null
        val collection = props.collections.value.getOrNull(row) ?: return@mapNotNull null
        val zone = props.zones.value.getOrNull(row)
        val top = (item.offset + info.beforeContentPadding).toFloat()
        if (top + item.size <= 0 || top >= info.viewportSize.height) return@mapNotNull null
        DropRow(key.takeIf { zone == null }, collection, top, top + item.size, isPlaceholder = zone == "placeholder")
      }
    }

    override fun topOf(id: String): Float? = rows.table.run { indexes[id]?.let { onScreen(tops[it], this) } }
    override fun heightOf(ids: Collection<String>) = ids.sumOf(rows::heightOf).toFloat()
    override fun scroll(by: Float) = listState.dispatchRawDelta(by) != 0f
  }

  private val setPlace: (LayoutCoordinates?) -> Unit = { inArea.coordinates = it }

  /** While a drop is confirmed the rows are already where they belong, so the list must not animate them there. */
  private var confirming by mutableStateOf(false)

  private val keysVersion = mutableIntStateOf(0)

  private var edited: String? = null

  /** The rows that have just become the edited row or stopped being it. They are new to the lazy column, but not to the user. */
  private var swapped by mutableStateOf(emptySet<String>())

  override fun onComposableChildrenChanged() {
    super.onComposableChildrenChanged()
    childrenVersion.intValue++
  }

  // region Geometry

  /** How much content lies above the visible part. */
  private fun scrolled(table: RowTable): Int {
    val first = listState.firstVisibleItemIndex
    return (table.tops.getOrNull(first) ?: 0) + listState.firstVisibleItemScrollOffset
  }

  private fun scrollTo(content: Int, table: RowTable) {
    val row = table.tops.indexOfLast { it <= content }.coerceAtLeast(0)
    listState.requestScrollToItem(row, content - (table.tops.getOrNull(row) ?: 0))
  }

  /** A position in the content, as a position in the list on screen. */
  private fun onScreen(content: Int, table: RowTable): Float =
    (content - scrolled(table) + listState.layoutInfo.beforeContentPadding).toFloat()

  /** Where a dropped row belongs on screen. */
  private fun landing(drag: Drag, table: RowTable) =
    onScreen(gapTop(table.tops, table.heights, drag.from, drag.gap), table)

  /** How far from its place in the list the row of [drag] is drawn. */
  private fun offsetOf(drag: Drag, motion: RowMotion, table: RowTable): Float = when {
    drag.held -> drag.finger - drag.grab - motion.placed
    else -> landing(drag, table) - motion.placed + motion.rest
  }

  private fun offsetOf(key: String, motion: RowMotion): Float {
    val drag = reorder.drag?.takeIf { it.key == key } ?: return motion.target + motion.rest
    return offsetOf(drag, motion, rows.table)
  }

  // endregion

  // region Dragging

  private fun motionOf(key: String): RowMotion =
    motions.getOrPut(key) { RowMotion(reorder.roomFor(key).toFloat()) }

  private fun startDrag(finger: Offset): Drag? {
    val info = listState.layoutInfo
    val y = finger.y - info.beforeContentPadding
    val item = info.visibleItemsInfo.find { y >= it.offset && y < it.offset + it.size } ?: return null
    val motion = motionOf(rows.table.keys.getOrNull(item.index) ?: return null)
    return reorder.start(item.index, grab = y - item.offset - motion.rest, finger = finger.y)?.also { motion.raise() }
  }

  /** One frame of a drag: scrolls at the edges and moves the gap. */
  private fun step(drag: Drag, seconds: Float) {
    val info = listState.layoutInfo
    val top = info.beforeContentPadding
    val bottom = info.viewportSize.height - info.afterContentPadding
    val speed = edgeScroll(drag.finger - top, (bottom - top).toFloat(), SCROLL_EDGE.value * density, SCROLL_SPEED.value * density)
    val section = drag.section
    val table = rows.table
    val moreAhead = if (speed < 0) {
      onScreen(table.tops[section.first], table) < top
    } else {
      onScreen(table.tops[section.last] + table.heights[section.last], table) > bottom
    }
    if (speed != 0f && moreAhead) listState.dispatchRawDelta(speed * seconds)
    aim(drag)
  }

  /** Opens the gap below the finger. */
  private fun aim(drag: Drag) {
    // Asked for again: scrolling may have measured rows for the first time.
    val table = rows.table
    val top = drag.finger - drag.grab - listState.layoutInfo.beforeContentPadding + scrolled(table)
    reorder.aim((top + table.heights[drag.from] / 2f).roundToInt())
    makeRoom()
  }

  private fun makeRoom() {
    for ((key, motion) in motions) {
      if (key != reorder.drag?.key) motion.moveTo(reorder.roomFor(key).toFloat(), scope.value)
    }
  }

  private fun drop(drag: Drag) {
    if (reorder.drag !== drag) return
    // The finger may have moved since the last frame.
    aim(drag)
    val move = reorder.drop() ?: return sendBack(drag, rows.table)
    motionOf(drag.key).run {
      rest = drag.finger - drag.grab - landing(drag, rows.table)
      glide(scope.value)
    }
    onMoveRow(move)
  }

  private fun cancel(drag: Drag) {
    if (reorder.drag !== drag) return
    reorder.cancel()
    sendBack(drag, rows.table)
  }

  /** Every row back to its own place after [drag], which is over; [table] holds the rows it was among. */
  private fun sendBack(drag: Drag, table: RowTable) {
    motions[drag.key]?.run {
      val shown = offsetOf(drag, this, table)
      target = 0f
      rest = shown
      glide(scope.value)
    }
    makeRoom()
  }

  /** The dropped row's new order has arrived: every row stays where it shows and glides on from there. */
  private fun confirm(drag: Drag, before: RowTable) {
    val after = rows.table
    val scrolled = scrolled(before)
    for ((key, motion) in motions) {
      val from = before.indexes[key] ?: continue
      val to = after.indexes[key] ?: continue
      motion.rest += before.shownTop(from, drag.from, drag.gap) - after.tops[to]
      motion.target = 0f
      motion.glide(scope.value)
    }
    confirming = true
    scrollTo(scrolled, after)
  }

  /** Runs after JavaScript changed any prop, before the next frame. */
  internal fun propsDidUpdate() {
    val change = reorder.update(props.itemKeys.value, props.sections.value, props.draggable.value, props.revision.value)
    val editing = props.editing.value
    if (editing != edited) {
      swapped = setOfNotNull(edited, editing)
      follow(editing, change.before)
      edited = editing
    }
    val ended = change.ended
    if (ended != null && change.isConfirmed) {
      confirm(ended, change.before)
    } else {
      if (ended != null) sendBack(ended, change.before)
      if (change.reordered) {
        makeRoom()
        // Nor should it follow a row that was dropped somewhere else.
        val first = change.before.keys.getOrNull(listState.firstVisibleItemIndex)
        if (first != null && area?.run { isLifted(first) && lift?.isHeld == false } == true) scrollTo(scrolled(change.before), rows.table)
        // The list follows its first visible row, which would hide a row added above it.
        if (listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0) {
          listState.requestScrollToItem(0)
        }
      }
    }
    if (change.reordered) keysVersion.intValue++
  }

  /**
   * The list follows the key of its first visible row. If that is the edited row, the key goes to another
   * one, and the list would scroll with it.
   */
  private fun follow(editing: String?, before: RowTable) {
    val after = rows.table
    val first = listState.firstVisibleItemIndex
    val target = editing?.let(after.indexes::get)
    if (edited != null && target != null && abs(target - first) > FINDABLE_ROWS) {
      listState.requestScrollToItem(target)
      return
    }
    val key = before.keys.getOrNull(first)
    if (key in swapped) after.indexes[key]?.let { listState.requestScrollToItem(it, listState.firstVisibleItemScrollOffset) }
  }

  // endregion

  // region Scrolling to a row

  internal suspend fun scrollToKey(key: String) {
    val scope = withTimeoutOrNull(ROW_TIMEOUT_MILLIS) { scope.filterNotNull().first() } ?: return
    // Ends early, without an error, when the user scrolls meanwhile or the list goes away.
    scope.launch {
      withTimeoutOrNull(ROW_TIMEOUT_MILLIS) { snapshotFlow { key in props.itemKeys.value }.first { it } } ?: return@launch
      reveal(key)
      // Its real height is known only now.
      withTimeoutOrNull(ROW_TIMEOUT_MILLIS) { snapshotFlow { key in mounted }.first { it } }
      withFrameNanos {}
      withFrameNanos {}
      reveal(key)
    }.join()
  }

  private suspend fun reveal(key: String) {
    val table = rows.table
    val row = table.indexes[key] ?: return
    val info = listState.layoutInfo
    val end = info.viewportSize.height - info.beforeContentPadding - info.afterContentPadding
    val item = info.visibleItemsInfo.find { it.index == row }
    val height = item?.size ?: table.heights[row]
    val top = item?.offset ?: (table.tops[row] - scrolled(table))
    when {
      top >= 0 && top + height <= end -> Unit
      // It doesn't fit, and Compose keeps the caret in view.
      item != null && height >= end -> Unit
      top < 0 || height >= end -> listState.animateScrollToItem(row)
      item != null -> listState.animateScrollBy((top + height - end).toFloat())
      else -> listState.animateScrollToItem(row, height - end)
    }
  }

  // endregion

  @Composable
  override fun ComposableScope.Content() {
    val composition = rememberCoroutineScope()
    DisposableEffect(composition) {
      scope.value = composition
      onDispose { scope.value = null }
    }
    Reports()
    if (openSwipe.isOpen) {
      WatchTouches { mayBeBack ->
        isTouched = false
        // By then the list has had the touch, if it is the list's; a button above it keeps it to itself.
        // Back closes the row itself, and would leave the screen if it found the row closed.
        postDelayed({ if (!isTouched) openSwipe.close() }, if (mayBeBack) BACK_MILLIS else 0)
      }
    }

    reorder.drag?.takeIf { it.held }?.let { drag ->
      LaunchedEffect(drag) {
        var last = withFrameNanos { it }
        while (drag.held && reorder.drag === drag) {
          withFrameNanos { now ->
            if (drag.held && reorder.drag === drag) step(drag, ((now - last) / 1e9f).coerceAtMost(0.1f))
            last = now
          }
        }
      }
    }
    LaunchedEffect(confirming) {
      if (confirming) {
        withFrameNanos {}
        withFrameNanos {}
        confirming = false
      }
    }

    LaunchedEffect(swapped) {
      if (swapped.isNotEmpty()) {
        withFrameNanos {}
        withFrameNanos {}
        swapped = emptySet()
      }
    }

    val area = LocalDragArea.current
    DisposableEffect(area) {
      this@ReorderableListView.area = area
      val leave = area?.add(inArea)
      onDispose { leave?.invoke() }
    }

    val view = LocalView.current
    val haptics = LocalHapticFeedback.current
    val focus = remember { FocusInList() }
    val keys = props.itemKeys.value
    val editing = props.editing.value
    val padding = props.contentPadding.value

    CompositionLocalProvider(LocalOpenSwipe provides openSwipe) {
      LazyColumn(
        state = listState,
        contentPadding = PaddingValues(top = padding.top.dp, bottom = padding.bottom.dp),
        modifier = ModifierRegistry.applyModifiers(props.modifiers.value, appContext, this@Content, globalEventDispatcher)
          .layout { measurable, constraints ->
            // Before the rows are measured, so that only old heights go.
            rows.forgetHeights(constraints.maxWidth)
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) { placeable.place(0, 0) }
          }
          .semantics { reportScrolls { onUserScroll(Unit) } }
          .onPlaced { focus.list = it }
          .whilePlaced(setPlace)
          .onFocusChanged { focus.inside = it.hasFocus }
          .pointerInput(Unit) { detectGestures(view, focus, haptics) }
      ) {
        items(keys.size, key = { index -> keys[index].let { if (it == editing) EDITED else it } }) { index ->
          Row(keys[index], index, isEdited = keys[index] == editing)
        }
      }
    }
  }

  @Composable
  private fun LazyItemScope.Row(key: String, index: Int, isEdited: Boolean) {
    val motion = remember(key) { motionOf(key) }
    DisposableEffect(key, motion) {
      // When the edited row changes, the row's old and new composition share it for a moment.
      motions[key] = motion
      motion.users++
      onDispose { if (--motion.users == 0) motions.remove(key, motion) }
    }
    // Only this row's own entry: other rows come and go all the time while the list scrolls.
    //
    // When editing moves to another row, this may be composed once more for the old rows, with the new views
    // already there: a running scroll measures the list before it is composed again. The edited row must keep
    // its view and its pin then, whatever its key, and no other row may show that view: composed twice, the
    // field would report that it has lost the focus.
    val row = remember(key, isEdited) {
      derivedStateOf {
        val editing = props.editing.value
        if (isEdited) mounted[editing] else mounted[key].takeIf { key != editing }
      }
    }.value

    val area = LocalDragArea.current
    val picture = LocalCarriedRow.current
    val isLifted = remember(area, key) { derivedStateOf { area?.isLifted(key) == true } }.value
    val isDragged = reorder.drag?.key == key || isLifted
    // A row that is being edited or dragged stays composed when it scrolls out of view.
    if (isEdited || key in props.keepMounted.value || isDragged) {
      val container = LocalPinnableContainer.current
      DisposableEffect(container) {
        val pin = container?.pin()
        onDispose { pin?.release() }
      }
    }

    val swipeActions = remember { mutableStateOf(emptyList<CustomAccessibilityAction>()) }
    val actions = moveActions(key, index) + swipeActions.value
    val lift by animateFloatAsState(if (motion.raised) 1f else 0f, tween(MOVE_MILLIS), label = "lift")
    val lifted = MaterialTheme.colorScheme.surfaceContainerHigh
    val move = tween<IntOffset>(MOVE_MILLIS, easing = LinearOutSlowInEasing)
    // LazyColumn knows the keys of only about 100 rows around the visible ones. It would take a row dragged
    // farther from its place for a new one and start its fade again on every scroll, which hides the row.
    val isSwapped = remember(key) { derivedStateOf { key in swapped } }.value
    val fadeIn = if (isDragged || confirming || isSwapped) null else tween<Float>(MOVE_MILLIS)
    val fadeOut = remember(area, key) { UnlessSwapped { swapped.isNotEmpty() || area?.isLifted(key) == true } }

    Box(
      modifier = Modifier
        .animateItem(fadeIn, if (confirming || isSwapped || isLifted) null else move, fadeOut)
        .zIndex(if (motion.raised) 1f else 0f)
        .onPlaced { motion.placed = it.positionInParent().y }
        .graphicsLayer {
          translationY = offsetOf(key, motion)
          // Only on a solid background: the shadow would show through it.
          shadowElevation = (2 * lift - 1).coerceAtLeast(0f) * LIFTED_ELEVATION.toPx()
          shape = RoundedCornerShape(LIFTED_CORNER)
        }
        .drawBehind {
          if (lift > 0f) drawRoundRect(lifted, alpha = (2 * lift).coerceAtMost(1f), cornerRadius = CornerRadius(LIFTED_CORNER.toPx()))
        }
        .then(if (area != null && picture != null) Modifier.carried(area, picture, key) else Modifier)
        .semantics { if (actions.isNotEmpty()) customActions = actions }
        .onFocusChanged { if (it.hasFocus) openSwipe.close() }
        .fillMaxWidth()
        .onSizeChanged { if (row != null) rows.measured(key, it.height) }
    ) {
      if (row != null) {
        CompositionLocalProvider(LocalRowActions provides swipeActions, LocalRowKey provides key) {
          with(UIComposableScope()) {
            with(row) { Content() }
          }
        }
      } else {
        Spacer(Modifier.fillMaxWidth().height(with(LocalDensity.current) { rows.heightOf(key).toDp() }))
      }
    }
  }

  /** What dragging does, for TalkBack. */
  private fun moveActions(key: String, row: Int): List<CustomAccessibilityAction> {
    area?.takeIf { it.isEnabled }?.let { area ->
      val collection = props.collections.value.getOrNull(row)
      fun action(label: String, direction: Int): CustomAccessibilityAction? {
        if (outlines[collection]?.step(key, direction) == null) return null
        return CustomAccessibilityAction(label) { area.move(key, direction) }
      }
      return listOfNotNull(action("Move Up", -1), action("Move Down", 1))
    }
    val section = sectionAround(props.sections.value, row)
    if (section == null || props.draggable.value.getOrNull(row) != true) return emptyList()
    fun action(label: String, to: Int) = CustomAccessibilityAction(label) {
      // TalkBack may still offer the actions of a moment ago.
      val isHere = rows.table.keys.getOrNull(row) == key
      if (isHere) onMoveRow(reorder.move(row, to))
      isHere
    }
    return listOfNotNull(
      if (row > section.first) action("Move Up", row - 1) else null,
      if (row < section.last) action("Move Down", row + 2) else null
    )
  }

  @Composable
  private fun Reports() {
    LaunchedEffect(Unit) {
      // After a change of keys JavaScript has guessed which rows are visible, so they are reported
      // again even when their indexes are the same.
      snapshotFlow {
        val visible = listState.layoutInfo.visibleItemsInfo
        if (visible.isEmpty()) null else keysVersion.intValue to WindowChangeEvent(visible.first().index, visible.last().index, reorder.drag?.key ?: area?.lift?.id)
      }.filterNotNull().collect { (_, event) -> onWindowChange(event) }
    }
    LaunchedEffect(Unit) {
      var reported = true
      snapshotFlow { listState.firstVisibleItemIndex == 0 }.collect { visible ->
        if (visible != reported) onFirstRowVisibleChange(FirstRowVisibleEvent(visible))
        reported = visible
      }
    }
    LaunchedEffect(Unit) {
      // Only a finger drags; `scrollToKey` and keeping the caret in view don't. TalkBack: `reportScrolls`.
      listState.interactionSource.interactions.collect { if (it is DragInteraction.Start) onUserScroll(Unit) }
    }
    LaunchedEffect(Unit) {
      snapshotFlow { listState.isScrollInProgress || reorder.drag != null || area?.lift != null }.collect { if (it) openSwipe.close() }
    }
  }

  // region Gestures

  private suspend fun PointerInputScope.detectGestures(view: View, focus: FocusInList, haptics: HapticFeedback) {
    awaitEachGesture {
      // Before the rows see it.
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      isTouched = true
      if (openSwipe.isOpen) {
        // A tap elsewhere only closes the open row, which handles touches on itself. Not before the finger
        // lifts: this may become Android's Back, which would find nothing left to close and leave the screen.
        val isElsewhere = focus.list?.localToRoot(down.position)?.let(openSwipe::contains) == false
        if (isElsewhere && swallowTap(down)) openSwipe.close()
        return@awaitEachGesture
      }
      // There a long press selects text.
      if (focus.isInFocusedField(view, down.position)) return@awaitEachGesture
      if (!awaitLongPress(down)) return@awaitEachGesture
      val drag = startDrag(down.position) ?: return@awaitEachGesture
      haptics.performHapticFeedback(HapticFeedbackType.LongPress)
      try {
        if (follow(down, drag)) drop(drag)
      } finally {
        // Not dropped: the gesture was taken away, for example by a dialog.
        if (drag.held) cancel(drag)
      }
    }
  }

  // endregion
}
