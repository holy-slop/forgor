import UIKit

/// Where the lifted row would land, and the line that shows it.
struct DropTarget {
  var collection: String
  var landing: Landing
  /// In the window, like `left`.
  var line: CGRect
  /// The left edge of the rows there.
  var left: CGFloat
  /// The list it is in.
  var list: UIScrollView?
}

/// Where a dropped row comes to rest once the new order is there, in the window.
struct RestingPlace {
  /// The left edge of the rows at the line, and the line's height.
  var edge: CGPoint
  /// The top of the row's old place, if the line is in the same list. It can be scrolled away.
  var oldTop: CGFloat?
  /// The height of the row and its subtasks.
  var height: CGFloat
  /// The height of the placeholder that takes its old place, if its collection becomes empty.
  var placeholder: CGFloat = 0
  /// The row stays between the same rows. The line can then be above or below it.
  var isSameGap = false
  /// How many levels deeper it goes.
  var levels = 0
  /// How far the line's column still moves, while its page finishes turning.
  var turn: CGFloat = 0

  /// The height of a row with one line of text, from rows of the same list that are on screen. A row
  /// is as tall as its content and its insets, but the list has a minimum: a row that has more room
  /// around its content than the insets shows it.
  static func height(ofLine line: CGFloat, among rows: [(content: CGFloat, row: CGFloat)]) -> CGFloat {
    let insets = rows.map { $0.row - $0.content }.min() ?? 0
    let minimum = rows.filter { $0.row - $0.content > insets + 0.5 }.map(\.row).min() ?? 0
    return max(line + insets, minimum)
  }

  var origin: CGPoint { CGPoint(x: edge.x + turn + CGFloat(levels) * RowDragger.indent, y: top) }

  private var top: CGFloat {
    guard let oldTop else { return edge.y }
    if isSameGap { return oldTop }
    // The list keeps its scroll position, so whatever is below the old place moves up into it.
    return edge.y > oldTop + height / 2 ? edge.y - height + placeholder : edge.y
  }
}

extension RowDragger {
  /// The gap nearest to the finger. On a title or in an empty column it is the collection's start.
  func findTarget() -> DropTarget? {
    guard let drag, let lift else { return nil }
    let live = drag.liveMarkers
    let zones = live.filter { $0.id == nil }
    var rows = live.filter { $0.id.map { !drag.lifted.contains($0) } ?? false }

    if let zone = zones.first(where: { $0.frameInWindow.contains(point) }) {
      let frame = zone.frameInWindow
      let inside = rows.filter {
        $0.collection == zone.collection && frame.contains(CGPoint(x: $0.frameInWindow.midX, y: $0.frameInWindow.midY))
      }
      if inside.isEmpty { return start(of: zone) }
      // A whole column: only its own rows count.
      rows = inside
    }

    let row = rows.min { distance(to: $0) < distance(to: $1) }
    let empty = zones.filter { drag.outlines[$0.collection]?.without(lift.id).ids.isEmpty ?? true }
      .min { distance(to: $0) < distance(to: $1) }
    if let empty, row.map({ distance(to: empty) < distance(to: $0) }) ?? true { return start(of: empty) }
    return row.flatMap { gap(beside: $0) }
  }

  /// To the row's middle, or for a zone the finger is level with, straight across to it.
  private func distance(to marker: DragMarker) -> CGFloat {
    let frame = marker.frameInWindow
    let level = marker.id == nil && (frame.minY..<frame.maxY).contains(point.y)
    return hypot(max(frame.minX - point.x, point.x - frame.maxX, 0), level ? 0 : frame.midY - point.y)
  }

  private func gap(beside row: DragMarker) -> DropTarget? {
    guard let drag, let lift, let outline = drag.outlines[row.collection],
          let at = outline.without(lift.id).ids.firstIndex(where: { $0 == row.id }) else { return nil }
    let frame = row.frameInWindow
    let above = point.y < frame.midY
    let steps = drag.nesting ? Int((point.x - lift.start.x) / Self.indent) : 0
    let landing = outline.landing(of: lift.id, gap: above ? at : at + 1, steps: steps)
    let left = row.content.minX + CGFloat(landing.depth) * Self.indent
    return DropTarget(
      collection: row.collection, landing: landing,
      line: CGRect(x: left, y: (above ? frame.minY : frame.maxY) - 1.5, width: max(row.content.maxX - left, 20), height: 3),
      left: frame.minX, list: row.scroll
    )
  }

  private func start(of zone: DragMarker) -> DropTarget? {
    guard let drag, let lift else { return nil }
    let frame = zone.frameInWindow
    let first = drag.outlines[zone.collection]?.without(lift.id).ids.first
    // The row takes a placeholder's place. Below a title in the list, however tall. In a whole
    // column, about where its title ends.
    let y = zone.isPlaceholder ? frame.minY : zone.isInCell ? frame.maxY : min(frame.maxY, frame.minY + 50)
    return DropTarget(
      collection: zone.collection, landing: Landing(before: first, parent: nil, depth: 0),
      line: CGRect(x: zone.content.minX, y: y - 1.5, width: zone.content.width, height: 3),
      left: frame.minX, list: zone.scroll
    )
  }

  /// Scrolls the list under the finger near its top and bottom edge, faster the closer it is. Tells
  /// whether it moved.
  func autoscroll() -> Bool {
    guard let scroll = pages.list(at: point) ?? lift?.list?.list(at: point) else { return false }
    let insets = scroll.adjustedContentInset
    let top = -insets.top
    let bottom = scroll.contentSize.height + insets.bottom - scroll.bounds.height
    guard bottom > top else { return false }
    let visible = scroll.convert(scroll.bounds, to: nil).inset(by: insets)
    let up = min(visible.minY + 60 - point.y, 60)
    let down = min(point.y - (visible.maxY - 60), 60)
    let speed = up > 0 ? -up / 5 : max(down, 0) / 5
    let old = scroll.contentOffset.y
    if speed != 0 { scroll.contentOffset.y = min(max(old + speed, top), bottom) }
    return scroll.contentOffset.y != old
  }
}

extension UIView {
  /// The list at `point` in the window: this view or one inside it. Not by a hit test, which finds
  /// what lies on the list there, such as a button.
  func list(at point: CGPoint) -> UIScrollView? {
    if let scroll = self as? UIScrollView {
      return scroll.window != nil && scroll.bounds.contains(scroll.convert(point, from: nil)) ? scroll : nil
    }
    return listInside(at: point)
  }

  fileprivate func listInside(at point: CGPoint) -> UIScrollView? {
    for view in subviews.reversed() where !view.isHidden {
      if let list = view.list(at: point) { return list }
    }
    return nil
  }
}

/// Turns the pages of a sideways scroll view while the finger is held at the edge of the screen.
@MainActor
final class PageTurner {
  private weak var scroll: UIScrollView?
  /// The page it showed when the row was lifted, and the one it shows or is turning to.
  private var first: CGFloat = 0
  private var page: CGFloat = 0
  /// The touch stopped them between two pages.
  private var stoppedHalfway = false
  /// The edge the finger is at: -1 left, 1 right, 0 neither.
  private var edge = 0
  private var since: CFTimeInterval = 0
  private var turned = false

  /// For a new drag; nil without pages. Fills the screen with one page: the touch can have stopped
  /// them halfway.
  func start(_ scroll: UIScrollView?) {
    self.scroll = scroll
    edge = 0
    turned = false
    first = 0
    page = 0
    stoppedHalfway = false
    guard let scroll else { return }
    first = (scroll.contentOffset.x / scroll.bounds.width).rounded()
    stoppedHalfway = abs(scroll.contentOffset.x - first * scroll.bounds.width) > 0.5
    turn(to: first)
  }

  /// The list on the page at `point` in the window.
  func list(at point: CGPoint) -> UIScrollView? { scroll?.listInside(at: point) }

  /// Whether another page is on screen than before the drag, or one that SwiftUI's `scrollPosition`
  /// may not have named yet.
  var hasMoved: Bool { stoppedHalfway || page != first }

  /// The first turn comes quickly, further ones leave time to stop.
  func hold(at x: CGFloat, width: CGFloat) {
    let now = CACurrentMediaTime()
    let next = x < 32 ? -1 : x > width - 32 ? 1 : 0
    if next != edge {
      edge = next
      since = now
      turned = false
    } else if edge != 0, now - since > (turned ? 0.9 : 0.25) {
      since = now
      turned = true
      turn(to: page + CGFloat(edge))
    }
  }

  /// Nothing was dropped: back to the row. SwiftUI's `scrollPosition` doesn't notice these turns,
  /// so it would otherwise name a page that isn't on screen.
  func turnBack() { turn(to: first) }

  /// Something was dropped at `x` in the window: its column fills the screen, also if a turn has
  /// only just begun. Returns how far the column still moves.
  func settle(at x: CGFloat) -> CGFloat {
    guard let scroll else { return 0 }
    let offset = scroll.contentOffset.x
    turn(to: (scroll.convert(CGPoint(x: x, y: 0), from: nil).x / scroll.bounds.width).rounded(.down))
    return offset - page * scroll.bounds.width
  }

  var isTurning: Bool {
    scroll.map { abs($0.contentOffset.x - page * $0.bounds.width) > 0.5 } ?? false
  }

  private func turn(to next: CGFloat) {
    guard let scroll else { return }
    let width = scroll.bounds.width
    page = min(max(next, 0), max((scroll.contentSize.width / width).rounded() - 1, 0))
    if abs(scroll.contentOffset.x - page * width) > 0.5 {
      scroll.setContentOffset(CGPoint(x: page * width, y: scroll.contentOffset.y), animated: true)
    } else {
      // A turn away from this page can have begun without having moved it yet.
      scroll.stopScrollingAndZooming()
    }
  }
}
