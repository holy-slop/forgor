package expo.modules.forgorcompose

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.view.View
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.runtime.mutableFloatStateOf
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
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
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
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.roundToInt

/** Rows making room, settling, and coming or going. */
private const val MOVE_MILLIS = 200

/** How close to the list's ends a drag scrolls it, and how fast at most, per second. */
private val SCROLL_EDGE = 72.dp
private val SCROLL_SPEED = 900.dp

private val LIFTED_CORNER = 12.dp
private val LIFTED_ELEVATION = 6.dp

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
  val revision: MutableState<Int> = mutableStateOf(0),
  val keepMounted: MutableState<List<String>> = mutableStateOf(emptyList()),
  val estimatedItemSize: MutableState<Float> = mutableStateOf(64f),
  val contentPadding: MutableState<ListPadding> = mutableStateOf(ListPadding()),
  val modifiers: MutableState<ModifierList> = mutableStateOf(emptyList())
) : ComposeProps

internal data class WindowChangeEvent(
  @Field val first: Int,
  @Field val last: Int,
  @Field val dragged: String?
) : Record

internal data class MoveRowEvent(
  @Field val key: String,
  @Field val from: Int,
  @Field val to: Int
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

/** Where every row lies in the content while nothing moves, in pixels. */
private class RowTable(val keys: List<String>, val heights: IntArray) {
  val tops = IntArray(heights.size)
  val indexes = HashMap<String, Int>(keys.size)

  init {
    var top = 0
    for (row in heights.indices) {
      tops[row] = top
      top += heights[row]
      indexes[keys[row]] = row
    }
  }
}

/** The distance between where the list lays a row out and where it shows, while a drag moves rows. */
private class RowMotion(target: Float) {
  /** Where it belongs: the room it makes for the dragged row. */
  var target by mutableFloatStateOf(target)

  /** What is left of the way there. */
  var rest by mutableFloatStateOf(0f)

  /** Its top in the list as laid out. */
  var placed by mutableFloatStateOf(0f)

  /** Raised above the others: held by a finger, or still settling after it. */
  var raised by mutableStateOf(false)

  private var gliding: Job? = null

  /** A finger takes it; it may still be settling from an earlier drag. */
  fun raise() {
    gliding?.cancel()
    rest = 0f
    raised = true
  }

  /** Changes [target] without a jump and glides the rest of the way. */
  fun moveTo(target: Float, scope: CoroutineScope?) {
    if (target == this.target) return
    rest += this.target - target
    this.target = target
    glide(scope)
  }

  fun glide(scope: CoroutineScope?) {
    gliding?.cancel()
    gliding = scope?.launch {
      animate(rest, 0f, animationSpec = tween(MOVE_MILLIS, easing = FastOutSlowInEasing)) { value, _ -> rest = value }
      raised = false
    }
    if (scope == null) rest = 0f
  }
}

/** A row under a finger, or dropped and waiting for JavaScript to confirm its new place. */
private class Drag(val key: String, val from: Int, val section: IntRange, val grab: Float, finger: Float) {
  var finger by mutableFloatStateOf(finger)
  var gap by mutableIntStateOf(from)
  var held by mutableStateOf(true)
}

/**
 * A lazy column over all [ReorderableListProps.itemKeys]. JavaScript mounts only the rows near the
 * visible ones, as [ReorderableRowView] children found by key; the others show an empty space of the
 * height they last had.
 *
 * During a drag the list itself keeps its order. The dragged row follows the finger and the others
 * make room, both by drawing them elsewhere. After the drop this lasts until JavaScript answers with
 * another order, or raises the revision without one, which sends the row back.
 */
@SuppressLint("ViewConstructor")
class ReorderableListView(context: Context, appContext: AppContext) :
  ExpoComposeView<ReorderableListProps>(context, appContext) {
  override val props = ReorderableListProps()
  private val onWindowChange by EventDispatcher<WindowChangeEvent>()
  private val onMoveRow by EventDispatcher<MoveRowEvent>()
  private val onFirstRowVisibleChange by EventDispatcher<FirstRowVisibleEvent>()

  private val listState = LazyListState()
  private val openSwipe = OpenSwipe()
  private val density = resources.displayMetrics.density

  /** The composition's scope, for its frame clock and the system's animation speed. */
  private val scope = MutableStateFlow<CoroutineScope?>(null)

  private val childrenVersion = mutableIntStateOf(0)
  private val rows by derivedStateOf {
    childrenVersion.intValue
    buildMap {
      for (index in 0..<childCount) {
        (getChildAt(index) as? ReorderableRowView)?.let { put(it.props.itemKey.value, it) }
      }
    }
  }

  private val measured = HashMap<String, Int>()
  private var width = 0
  private var table = RowTable(emptyList(), IntArray(0))
  private var tableIsStale = false

  private val motions = HashMap<String, RowMotion>()
  private var drag by mutableStateOf<Drag?>(null)

  /** While a drop is confirmed the rows are already where they belong, so the list must not animate them there. */
  private var confirming by mutableStateOf(false)

  private var shownRevision = 0
  private val keysVersion = mutableIntStateOf(0)

  override fun onComposableChildrenChanged() {
    super.onComposableChildrenChanged()
    childrenVersion.intValue++
  }

  // region Geometry

  private fun heightOf(key: String) =
    measured[key] ?: (props.estimatedItemSize.value * density).roundToInt().coerceAtLeast(1)

  private fun table(): RowTable {
    if (tableIsStale) {
      val keys = table.keys
      table = RowTable(keys, IntArray(keys.size) { heightOf(keys[it]) })
      tableIsStale = false
    }
    return table
  }

  private fun measured(key: String, height: Int) {
    // A row whose content is still to come has no height; a placeholder without one would never fill the screen.
    if (height > 0 && measured.put(key, height) != height) tableIsStale = true
  }

  /** Text wraps differently in another width. */
  private fun forgetHeights(width: Int) {
    if (width == this.width) return
    if (this.width > 0) {
      measured.clear()
      tableIsStale = true
    }
    this.width = width
  }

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
  private fun onScreen(content: Int): Float {
    val scrolled = scrolled(table())
    return (content - scrolled + listState.layoutInfo.beforeContentPadding).toFloat()
  }

  // endregion

  // region Dragging

  private fun motionOf(key: String): RowMotion = motions.getOrPut(key) { RowMotion(roomFor(key)) }

  /** How far [key] makes room for the dragged row. */
  private fun roomFor(key: String): Float {
    val drag = drag ?: return 0f
    val row = table().indexes[key] ?: return 0f
    return displacement(row, drag.from, drag.gap, table().heights[drag.from]).toFloat()
  }

  /** How far from its place in the list a row is drawn. */
  private fun offsetOf(key: String, motion: RowMotion): Float {
    val drag = drag
    return when {
      drag == null || drag.key != key -> motion.target + motion.rest
      drag.held -> drag.finger - drag.grab - motion.placed
      else -> landing(drag) - motion.placed + motion.rest
    }
  }

  /** Where a dropped row belongs on screen. */
  private fun landing(drag: Drag) = table().let { onScreen(gapTop(it.tops, it.heights, drag.from, drag.gap)) }

  private fun canDrag(row: Int) = props.draggable.value.getOrNull(row) == true

  private fun startDrag(finger: Offset): Drag? {
    val info = listState.layoutInfo
    val y = finger.y - info.beforeContentPadding
    val item = info.visibleItemsInfo.find { y >= it.offset && y < it.offset + it.size } ?: return null
    val section = sectionAround(props.sections.value, item.index)
    if (drag != null || !canDrag(item.index) || section == null) return null
    val key = item.key as String
    val motion = motionOf(key)
    val started = Drag(key, item.index, section, grab = y - item.offset - motion.rest, finger = finger.y)
    motion.raise()
    drag = started
    return started
  }

  /** One frame of a drag: scrolls at the edges and moves the gap. */
  private fun step(drag: Drag, seconds: Float) {
    val info = listState.layoutInfo
    val top = info.beforeContentPadding
    val bottom = info.viewportSize.height - info.afterContentPadding
    val speed = edgeScroll(drag.finger - top, (bottom - top).toFloat(), SCROLL_EDGE.value * density, SCROLL_SPEED.value * density)
    val section = drag.section
    val (tops, heights) = table().let { it.tops to it.heights }
    val moreAhead = if (speed < 0) {
      onScreen(tops[section.first]) < top
    } else {
      onScreen(tops[section.last] + heights[section.last]) > bottom
    }
    if (speed != 0f && moreAhead) listState.dispatchRawDelta(speed * seconds)

    // Scrolling may have measured rows for the first time.
    val table = table()
    val rowTop = drag.finger - drag.grab - top + scrolled(table)
    val centre = (rowTop + table.heights[drag.from] / 2f).roundToInt()
    drag.gap = dropGap(table.tops, table.heights, centre, drag.from, section)
    makeRoom()
  }

  private fun makeRoom() {
    for ((key, motion) in motions) {
      if (key != drag?.key) motion.moveTo(roomFor(key), scope.value)
    }
  }

  private fun drop(drag: Drag) {
    if (this.drag !== drag) return
    if (drag.gap == drag.from) return cancelDrag()
    motionOf(drag.key).run {
      rest = drag.finger - drag.grab - landing(drag)
      drag.held = false
      glide(scope.value)
    }
    onMoveRow(MoveRowEvent(drag.key, drag.from, drag.gap))
  }

  /** Every row back to its own place. */
  private fun cancelDrag() {
    val dragged = drag ?: return
    motions[dragged.key]?.run {
      val shown = offsetOf(dragged.key, this)
      target = 0f
      rest = shown
      glide(scope.value)
    }
    drag = null
    makeRoom()
  }

  /** The dropped row's new order has arrived: every row stays where it shows and glides on from there. */
  private fun confirmDrop(drag: Drag, before: RowTable, after: RowTable) {
    val scrolled = scrolled(before)
    for ((key, motion) in motions) {
      val from = before.indexes[key] ?: continue
      val to = after.indexes[key] ?: continue
      val top = if (key == drag.key) {
        gapTop(before.tops, before.heights, drag.from, drag.gap).toFloat()
      } else {
        before.tops[from] + motion.target
      }
      motion.rest += top - after.tops[to]
      motion.target = 0f
      motion.glide(scope.value)
    }
    this.drag = null
    confirming = true
    scrollTo(scrolled, after)
  }

  /** Runs after JavaScript changed any prop, before the next frame. */
  internal fun propsDidUpdate() {
    val keys = props.itemKeys.value
    val drag = drag
    if (keys != table.keys) {
      val before = table()
      val after = RowTable(keys, IntArray(keys.size) { heightOf(keys[it]) })
      if (drag != null && !drag.held) {
        confirmDrop(drag, before, after)
      } else {
        // The row under the finger may be gone or elsewhere, and so may the gap.
        cancelDrag()
        // The list follows its first visible row, which would hide a row added above it.
        if (listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0) {
          listState.requestScrollToItem(0)
        }
      }
      table = after
      tableIsStale = false
      measured.keys.retainAll(after.indexes.keys)
      keysVersion.intValue++
    } else if (drag != null) {
      val refused = !drag.held && props.revision.value != shownRevision
      val forbidden = drag.held && (!canDrag(drag.from) || sectionAround(props.sections.value, drag.from) != drag.section)
      if (refused || forbidden) cancelDrag()
    }
    shownRevision = props.revision.value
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
      withTimeoutOrNull(ROW_TIMEOUT_MILLIS) { snapshotFlow { key in rows }.first { it } }
      withFrameNanos {}
      withFrameNanos {}
      reveal(key)
    }.join()
  }

  private suspend fun reveal(key: String) {
    val table = table()
    val row = table.indexes[key] ?: return
    val info = listState.layoutInfo
    val end = info.viewportSize.height - info.beforeContentPadding - info.afterContentPadding
    val item = info.visibleItemsInfo.find { it.index == row }
    val height = item?.size ?: table.heights[row]
    val top = item?.offset ?: (table.tops[row] - scrolled(table))
    when {
      top >= 0 && top + height <= end -> Unit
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

    drag?.takeIf { it.held }?.let { drag ->
      LaunchedEffect(drag) {
        var last = withFrameNanos { it }
        while (drag.held && this@ReorderableListView.drag === drag) {
          withFrameNanos { now ->
            if (drag.held && this@ReorderableListView.drag === drag) step(drag, ((now - last) / 1e9f).coerceAtMost(0.1f))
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

    val view = LocalView.current
    val haptics = LocalHapticFeedback.current
    val focus = remember { FocusInList() }
    val keys = props.itemKeys.value
    val padding = props.contentPadding.value

    CompositionLocalProvider(LocalOpenSwipe provides openSwipe) {
      LazyColumn(
        state = listState,
        contentPadding = PaddingValues(top = padding.top.dp, bottom = padding.bottom.dp),
        modifier = ModifierRegistry.applyModifiers(props.modifiers.value, appContext, this@Content, globalEventDispatcher)
          .layout { measurable, constraints ->
            // Before the rows are measured, so that only old heights go.
            forgetHeights(constraints.maxWidth)
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) { placeable.place(0, 0) }
          }
          .onPlaced { focus.list = it }
          .onFocusChanged { focus.inside = it.hasFocus }
          .pointerInput(Unit) { detectGestures(view, focus, haptics) }
      ) {
        // No reuse between rows: each shows its own native views, so there is nothing to gain.
        items(keys.size, key = { keys[it] }, contentType = { keys[it] }) { index -> Row(keys[index], index) }
      }
    }
  }

  @Composable
  private fun LazyItemScope.Row(key: String, index: Int) {
    val motion = remember(key) { motionOf(key) }
    DisposableEffect(key, motion) {
      onDispose { motions.remove(key, motion) }
    }
    val row = rows[key]

    // A row that is being edited or dragged stays composed when it scrolls out of view.
    if (key in props.keepMounted.value || drag?.key == key) {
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

    Box(
      modifier = Modifier
        .animateItem(tween(MOVE_MILLIS), if (confirming) null else move, tween(MOVE_MILLIS))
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
        .semantics { if (actions.isNotEmpty()) customActions = actions }
        .onFocusChanged { if (it.hasFocus) openSwipe.close() }
        .fillMaxWidth()
        .onSizeChanged { if (row != null) measured(key, it.height) }
    ) {
      if (row != null) {
        CompositionLocalProvider(LocalRowActions provides swipeActions) {
          with(UIComposableScope()) {
            with(row) { Content() }
          }
        }
      } else {
        Spacer(Modifier.fillMaxWidth().height(with(LocalDensity.current) { heightOf(key).toDp() }))
      }
    }
  }

  /** What dragging does, for TalkBack. */
  private fun moveActions(key: String, row: Int): List<CustomAccessibilityAction> {
    val section = sectionAround(props.sections.value, row)
    if (section == null || !canDrag(row)) return emptyList()
    fun action(label: String, to: Int) = CustomAccessibilityAction(label) {
      onMoveRow(MoveRowEvent(key, row, to))
      true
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
        if (visible.isEmpty()) null else keysVersion.intValue to WindowChangeEvent(visible.first().index, visible.last().index, drag?.key)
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
      snapshotFlow { listState.isScrollInProgress || drag != null }.collect { if (it) openSwipe.close() }
    }
  }

  // region Gestures

  private suspend fun PointerInputScope.detectGestures(view: View, focus: FocusInList, haptics: HapticFeedback) {
    awaitEachGesture {
      // Before the rows see it.
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      if (openSwipe.isOpen) {
        // A tap elsewhere only closes the open row, which handles touches on itself.
        if (focus.list?.localToRoot(down.position)?.let(openSwipe::contains) == false) {
          openSwipe.close()
          swallowTap(down)
        }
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
        if (drag.held && this@ReorderableListView.drag === drag) cancelDrag()
      }
    }
  }

  /** Follows the finger until it lifts, keeping every event from the rows and the scrolling. False: it was cancelled. */
  private suspend fun AwaitPointerEventScope.follow(down: PointerInputChange, drag: Drag): Boolean {
    while (true) {
      val change = awaitPointerEvent(PointerEventPass.Initial).run {
        val change = changes.find { it.id == down.id }
        // Compose reports a cancelled gesture as a finger that lifts, already consumed.
        if (change == null || (change.changedToUpIgnoreConsumed() && change.isConsumed)) return false
        changes.forEach { it.consume() }
        change
      }
      drag.finger = change.position.y
      if (!change.pressed) return true
    }
  }

  // endregion
}

/** Whether a touch is on the text field being edited. */
private class FocusInList {
  var list: LayoutCoordinates? = null
  var inside = false

  fun isInFocusedField(view: View, position: Offset): Boolean {
    if (!inside) return false
    val touch = list?.takeIf { it.isAttached }?.localToRoot(position) ?: return false
    val field = Rect().also(view::getFocusedRect)
    return field.contains(touch.x.roundToInt(), touch.y.roundToInt())
  }
}

/** False when the finger lifts or moves first, or something inside took the gesture. */
private suspend fun AwaitPointerEventScope.awaitLongPress(down: PointerInputChange): Boolean =
  withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
    while (true) {
      val event = awaitPointerEvent(PointerEventPass.Main)
      val change = event.changes.singleOrNull()?.takeIf { it.id == down.id } ?: break
      // Buttons and text fields consume the down itself.
      if (change.changedToDownIgnoreConsumed()) continue
      val moved = (change.position - down.position).getDistance() > viewConfiguration.touchSlop
      if (!change.pressed || change.isConsumed || moved) break
    }
    false
  } ?: true

/** Keeps a tap from what is inside, but not a scroll or swipe that starts the same way. True: it was a tap. */
internal suspend fun AwaitPointerEventScope.swallowTap(down: PointerInputChange): Boolean {
  down.consume()
  while (true) {
    val change = awaitPointerEvent(PointerEventPass.Initial).changes.find { it.id == down.id } ?: return false
    if (!change.pressed) {
      change.consume()
      return true
    }
    if ((change.position - down.position).getDistance() > viewConfiguration.touchSlop) return false
  }
}
