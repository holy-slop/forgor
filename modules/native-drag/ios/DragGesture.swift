import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// A row's button recognises on touch down, which would prevent an ordinary long press.
private final class RowPress: UILongPressGestureRecognizer {
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

/// The long press that lifts a row, carries it under the finger and drops it at the line.
@MainActor
final class RowDragger: NSObject, UIGestureRecognizerDelegate {
  /// One nesting level on screen.
  nonisolated static let indent: CGFloat = 30

  /// The row in the air, until it has arrived.
  struct Lift {
    let id: String
    /// The collection it is in. A sync can move it to another one.
    var collection: String
    /// Its place when it was lifted.
    let home: Place
    /// Where the finger lifted it, in the window.
    let start: CGPoint
    /// From the finger to the preview's centre.
    let grip: CGSize
    /// The list it is in, and its top there.
    let list: UIScrollView?
    let top: CGFloat
    let preview: UIView
    let line: UIView
  }

  weak var drag: DragCoordinator?
  private(set) var lift: Lift?
  /// The finger, in the window.
  private(set) var point = CGPoint.zero
  let pages = PageTurner()
  private var target: DropTarget?
  /// The heights of the lifted row and its subtasks, as far as they were on screen.
  private var heights: [String: CGFloat] = [:]
  /// Whether a list scrolled under the finger.
  private var scrolled = false
  private var press: UILongPressGestureRecognizer?
  private weak var touch: UITouch?
  /// Runs while the finger holds the row.
  private var link: CADisplayLink?
  /// Runs from the drop until the new order is there.
  private var arrival: Task<Void, Never>?
  private var stoppedPans: [UIPanGestureRecognizer] = []
  private lazy var tick = UISelectionFeedbackGenerator()

  func attach(to window: UIWindow?) {
    if let press, press.view !== window {
      cleanUp()
      press.view?.removeGestureRecognizer(press)
      self.press = nil
    }
    guard let window, press == nil else { return }
    let press = RowPress(target: self, action: #selector(pressed))
    press.minimumPressDuration = 0.4
    press.delegate = self
    window.addGestureRecognizer(press)
    self.press = press
  }

  /// Puts a row back that the finger still holds. A dropped one is on its way and arrives.
  func cancel() {
    if link != nil { cleanUp() }
  }

  // MARK: Gesture

  /// Only on a row, and not on something that covers it, such as a sheet or a bar.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard drag?.enabled == true, lift == nil, let row = row(at: touch.location(in: nil)) else { return false }
    if let scroll = row.scroll, let view = touch.view, !view.isDescendant(of: scroll) { return false }
    self.touch = touch
    return true
  }

  @objc private func pressed(_ press: UILongPressGestureRecognizer) {
    point = press.location(in: nil)
    switch press.state {
    case .began: liftRow()
    case .ended:
      guard link != nil else { return }
      aim()
      drop()
    case .cancelled, .failed: cancel()
    default: break
    }
  }

  private func row(at point: CGPoint) -> DragMarker? {
    drag?.liveMarkers.first { $0.id != nil && $0.frameInWindow.contains(point) }
  }

  // MARK: Lift

  private func liftRow() {
    guard let drag, drag.enabled, let window = press?.view, let row = row(at: point), let id = row.id,
          let outline = drag.outlines[row.collection], let landing = outline.place(of: id) else { return }
    let frame = row.frameInWindow
    let preview = makePreview(of: frame, in: window)
    let line = makeLine()
    // The line is on top: the lifted row must not hide where it lands.
    window.addSubview(preview)
    window.addSubview(line)
    UIView.animate(withDuration: 0.2) {
      preview.transform = CGAffineTransform(scaleX: 1.02, y: 1.02)
      preview.alpha = 0.7
    }
    let grip = CGSize(width: frame.midX - point.x, height: frame.midY - point.y)
    let list = row.scroll
    lift = Lift(
      id: id, collection: row.collection, home: Place(collection: row.collection, landing: landing),
      start: point, grip: grip, list: list, top: list?.convert(frame.origin, from: nil).y ?? frame.minY, preview: preview, line: line
    )
    heights = [:]
    scrolled = false
    drag.dropped = false
    drag.lifted = outline.block(of: id)

    cancelOtherGestures()
    holdScrollViews(around: row)
    let link = CADisplayLink(target: self, selector: #selector(follow))
    link.add(to: .main, forMode: .common)
    self.link = link
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    tick.prepare()
  }

  private func makePreview(of frame: CGRect, in window: UIView) -> UIView {
    let preview = window.resizableSnapshotView(from: frame, afterScreenUpdates: false, withCapInsets: .zero) ?? UIView()
    preview.frame = frame
    preview.isUserInteractionEnabled = false
    preview.layer.shadowOpacity = 0.25
    preview.layer.shadowRadius = 10
    preview.layer.shadowOffset = CGSize(width: 0, height: 4)
    return preview
  }

  private func makeLine() -> UIView {
    let line = UIView()
    line.isUserInteractionEnabled = false
    line.backgroundColor = .tintColor
    line.layer.cornerRadius = 1.5
    line.isHidden = true
    return line
  }

  /// Ends the row's button, its swipe and the scroll for this touch: letting go must not tap.
  private func cancelOtherGestures() {
    for other in touch?.gestureRecognizers ?? [] where other !== press && other.isEnabled {
      other.isEnabled = false
      other.isEnabled = true
    }
  }

  /// The lists must not scroll with the finger: `autoscroll` and `pages` move them instead.
  private func holdScrollViews(around row: DragMarker) {
    var pager: UIScrollView?
    for case let scroll as UIScrollView in sequence(first: row as UIView, next: { $0.superview }) {
      if scroll.bounds.width > 0, scroll.contentSize.width > scroll.bounds.width + 1 { pager = scroll }
      guard scroll.panGestureRecognizer.isEnabled else { continue }
      scroll.panGestureRecognizer.isEnabled = false
      stoppedPans.append(scroll.panGestureRecognizer)
    }
    pages.start(pager)
  }

  // MARK: Follow

  @objc private func follow() {
    guard let lift, let window = press?.view else { return }
    if autoscroll() { scrolled = true }
    // Lifting a row beside the edge doesn't turn the page yet.
    if abs(point.x - lift.start.x) > 10 { pages.hold(at: point.x, width: window.bounds.width) }
    aim()
  }

  private func aim() {
    guard let drag, let lift else { return }
    self.lift?.collection = drag.collection(of: lift.id, last: lift.collection)
    for row in liftedRows { if let id = row.id { heights[id] = row.frameInWindow.height } }
    lift.preview.center = CGPoint(x: point.x + lift.grip.width, y: point.y + lift.grip.height)
    let next = findTarget()
    if let target, let next, target.collection != next.collection || target.landing != next.landing {
      tick.selectionChanged()
    }
    target = next
    lift.line.isHidden = next == nil
    if let next { lift.line.frame = next.line }
  }

  // MARK: Drop

  /// Flies the row to the line. Its old place stays empty until the new order is there.
  private func drop() {
    guard let drag, let lift, let target else { return cleanUp() }
    letGo()
    let outline = drag.outlines[lift.collection]
    let old = outline?.place(of: lift.id)
    let turn = pages.settle(at: target.line.midX)
    // Nil if it stays where it is.
    let next = stays(lift, at: target) ? nil : target
    var origin: CGPoint
    if let next {
      origin = restingPlace(of: lift, at: next, from: old, turn: turn).origin
    } else {
      // A sync can have moved it off the screen: then there is nowhere to fly to.
      guard let row = marker(of: lift) else { return cleanUp() }
      origin = row.frameInWindow.origin
      origin.x += turn
    }
    let size = lift.preview.bounds.size
    drag.dropped = true
    UIView.animate(withDuration: 0.2, delay: 0, options: .curveEaseOut) {
      lift.preview.transform = .identity
      lift.preview.alpha = 1
      lift.preview.layer.shadowOpacity = 0
      lift.preview.center = CGPoint(x: origin.x + size.width / 2, y: origin.y + size.height / 2)
    }
    if let next {
      drag.onMove(DragMove(
        id: lift.id, collection: next.collection, before: next.landing.before, parent: next.landing.parent
      ))
    }
    arrival = Task { [weak self] in
      var landed = CACurrentMediaTime() + 0.22
      // A refused move never arrives: then the row returns to its old place.
      let deadline = landed + 0.38
      while !Task.isCancelled, let self {
        let now = CACurrentMediaTime()
        // A correction that has begun is finished, also past the deadline.
        if now < deadline, correct(lift, to: next, from: outline) { landed = max(landed, now + 0.17) }
        if now >= landed, now >= deadline || !isUnderway(lift, to: next, from: outline) { return cleanUp() }
        try? await Task.sleep(for: .milliseconds(16))
      }
    }
  }

  /// Whether letting go there moves nothing, so there is nothing to report.
  private func stays(_ lift: Lift, at target: DropTarget) -> Bool {
    // `onMove` also tells which page is on screen, if it isn't the one from before.
    guard let drag, !pages.hasMoved else { return false }
    // The finger only held it. What is under it now can be other rows, which a sync moved there.
    if !scrolled, hypot(point.x - lift.start.x, point.y - lift.start.y) < 10 { return true }
    return drag.stays(lift.id, at: Place(collection: target.collection, landing: target.landing), liftedFrom: lift.home)
  }

  private func marker(of lift: Lift, in collection: String? = nil) -> DragMarker? {
    drag?.liveMarkers.first { $0.id == lift.id && $0.collection == collection ?? lift.collection }
  }

  /// `restingPlace` has to guess some heights, such as that of a column's title. Once the row is
  /// there, the flight ends exactly where it is.
  private func correct(_ lift: Lift, to target: DropTarget?, from old: Outline?) -> Bool {
    guard hasArrived(lift, at: target, from: old), let row = marker(of: lift, in: target?.collection) else { return false }
    let y = row.frameInWindow.minY + lift.preview.bounds.height / 2
    guard abs(lift.preview.center.y - y) > 0.5 else { return false }
    UIView.animate(withDuration: 0.15, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
      lift.preview.center.y = y
    }
    return true
  }

  /// Whether the drop waits for its new order, or for its page.
  private func isUnderway(_ lift: Lift, to target: DropTarget?, from old: Outline?) -> Bool {
    if pages.isTurning { return true }
    if let target, target.collection == lift.collection, target.landing == old?.place(of: lift.id) { return false }
    return !hasArrived(lift, at: target, from: old)
  }

  private func hasArrived(_ lift: Lift, at target: DropTarget?, from old: Outline?) -> Bool {
    guard let drag, let target else { return true }
    return drag.hasArrived(lift.id, in: target.collection, from: lift.collection, since: old)
  }

  private var liftedRows: [DragMarker] {
    drag?.markers.allObjects.filter { $0.isLive && $0.id.map { drag?.lifted.contains($0) == true } == true } ?? []
  }

  /// How tall the placeholder of a collection that becomes empty will be: like one on screen, or like
  /// a row with one line of text.
  private var placeholderHeight: CGFloat {
    let live = drag?.liveMarkers.filter(\.isInCell) ?? []
    if let placeholder = live.first(where: \.isPlaceholder) { return placeholder.frameInWindow.height }
    return RestingPlace.height(
      ofLine: UIFont.preferredFont(forTextStyle: .body).lineHeight,
      among: live.map { ($0.content.height, $0.frameInWindow.height) }
    )
  }

  private func restingPlace(of lift: Lift, at target: DropTarget, from old: Landing?, turn: CGFloat) -> RestingPlace {
    let isSameGap = target.collection == lift.collection && old.map { $0.before == target.landing.before } == true
    let isLeftEmpty = target.collection != lift.collection
      && drag?.outlines[lift.collection]?.without(lift.id).ids.isEmpty == true
    let isSameList = target.list != nil && target.list === lift.list
    // Where it is now, or where it would be had the list not reused its cell.
    let top = liftedRows.first { $0.id == lift.id }?.frameInWindow.minY
      ?? lift.list?.convert(CGPoint(x: 0, y: lift.top), to: nil).y ?? lift.top
    return RestingPlace(
      edge: CGPoint(x: target.left, y: target.line.midY), oldTop: isSameGap || isSameList ? top : nil,
      height: heights.values.reduce(0, +), placeholder: isLeftEmpty ? placeholderHeight : 0, isSameGap: isSameGap,
      levels: target.landing.depth - (old?.depth ?? 0), turn: turn
    )
  }

  /// The finger no longer holds the row: the lists are the user's again.
  private func letGo() {
    link?.invalidate()
    link = nil
    lift?.line.removeFromSuperview()
    stoppedPans.forEach { $0.isEnabled = true }
    stoppedPans = []
  }

  private func cleanUp() {
    if link != nil { pages.turnBack() }
    letGo()
    arrival?.cancel()
    arrival = nil
    target = nil
    guard let preview = lift?.preview else { return }
    lift = nil
    UIView.animate(withDuration: 0.1) { preview.alpha = 0 } completion: { _ in preview.removeFromSuperview() }
    drag?.lifted = []
    drag?.dropped = false
  }
}
