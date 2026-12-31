import SwiftUI
import UIKit

/// A drop, or a Move Up or Move Down: `id` goes to `collection` before the row `before` (nil: to the
/// end), as a child of `parent` (nil: on the top level).
struct DragMove: Equatable {
  var id: String
  var collection: String
  var before: String?
  var parent: String?
}

/// What a container, its rows and its drop zones share.
@MainActor @Observable
final class DragCoordinator {
  /// The lifted row and its subtasks. They are dimmed in their old place, and gone from it once
  /// dropped, until the new order is there.
  var lifted: [String] = []
  var dropped = false

  @ObservationIgnored var nesting = false
  @ObservationIgnored var enabled = true
  @ObservationIgnored var onMove: (DragMove) -> Void = { _ in }
  @ObservationIgnored private(set) var outlines: [String: Outline] = [:]
  @ObservationIgnored let markers = NSHashTable<DragMarker>.weakObjects()
  @ObservationIgnored let dragger = RowDragger()

  init() { dragger.drag = self }

  func update(_ outline: Outline, of collection: String) {
    outlines[collection] = outline
  }

  /// The collection that lists the row. A sync can have moved it since it was in `last`.
  func collection(of id: String, last: String) -> String {
    if outlines[last]?.ids.contains(id) == true { return last }
    return outlines.first { $0.value.ids.contains(id) }?.key ?? last
  }

  /// Whether a row dropped at `target` stays where it is: that is its place now, or the one it was
  /// lifted from. A sync can have moved it away from there while it was held, and letting go must
  /// not undo that.
  func stays(_ id: String, at target: Place, liftedFrom: Place) -> Bool {
    target == liftedFrom || outlines[target.collection]?.place(of: id) == target.landing
  }

  /// Whether a row dropped into `target` is there: it is listed in the new collection, or its place
  /// among the rows of `old`, its own collection at the drop, has changed. Rows that a sync added or
  /// removed since then don't count, not even right beside it.
  func hasArrived(_ id: String, in target: String, from collection: String, since old: Outline?) -> Bool {
    guard let now = outlines[target], now.ids.contains(id) else { return false }
    guard target == collection, let old else { return true }
    return now.only(old.ids).place(of: id) != old.only(now.ids).place(of: id)
  }

  /// The markers on screen, without those of rows that are no longer listed.
  var liveMarkers: [DragMarker] {
    markers.allObjects.filter { marker in
      marker.isLive && marker.id.map { outlines[marker.collection]?.ids.contains($0) == true } ?? true
    }
  }

  /// Move Up (-1) and Move Down (1).
  func step(_ id: String, in collection: String, by direction: Int) {
    guard enabled, let landing = outlines[collection]?.step(id, by: direction) else { return }
    onMove(DragMove(id: id, collection: collection, before: landing.before, parent: landing.parent))
  }
}

extension EnvironmentValues {
  @Entry var dragEnabled = false
}

/// On the list or stack that holds every collection.
struct DragContainer: ViewModifier {
  var nesting = false
  var enabled = true
  let onMove: (DragMove) -> Void
  @State private var drag = DragCoordinator()

  func body(content: Content) -> some View {
    let _ = configure()
    content
      .environment(drag)
      .environment(\.dragEnabled, enabled)
      .background { DragWindowReader(dragger: drag.dragger) }
      .onChange(of: enabled) { _, enabled in if !enabled { drag.dragger.cancel() } }
  }

  private func configure() {
    drag.nesting = nesting
    drag.enabled = enabled
    drag.onMove = onMove
  }
}

/// The rows of one collection, inside a `DragContainer`.
struct DragRows<Row: View>: View {
  let collection: String
  let outline: Outline
  @ViewBuilder let row: (String) -> Row
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  var body: some View {
    let _ = drag?.update(outline, of: collection)
    ForEach(outline.ids, id: \.self) { id in
      row(id).modifier(DragRow(id: id, collection: collection, outline: outline))
    }
  }
}

private struct DragRow: ViewModifier {
  let id: String
  let collection: String
  /// Passed in rather than read from the coordinator, so that a new order renews the actions.
  let outline: Outline
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?
  @Environment(\.dragEnabled) private var enabled

  func body(content: Content) -> some View {
    content
      .opacity(opacity)
      .background { DragMarkerView(drag: drag, id: id, collection: collection).allowsHitTesting(false) }
      .accessibilityActions {
        if enabled, outline.step(id, by: -1) != nil {
          Button("Move Up") { drag?.step(id, in: collection, by: -1) }
        }
        if enabled, outline.step(id, by: 1) != nil {
          Button("Move Down") { drag?.step(id, in: collection, by: 1) }
        }
      }
  }

  private var opacity: Double {
    guard let drag, drag.lifted.contains(id) else { return 1 }
    return drag.dropped ? 0 : 0.3
  }
}

/// On a title or a whole column: a drop on a title, or anywhere in an empty column, goes to `collection`.
/// Also on the `placeholder` row that an empty collection shows until it has a row.
struct DropZone: ViewModifier {
  let collection: String
  var placeholder = false
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  func body(content: Content) -> some View {
    content.background {
      DragMarkerView(drag: drag, id: nil, collection: collection, placeholder: placeholder).allowsHitTesting(false)
    }
  }
}

/// Behind each row (`id`) and zone (no `id`): tells where it is right now, however far its list scrolled.
final class DragMarker: UIView {
  var id: String?
  var collection = ""
  var isPlaceholder = false

  private var cell: UICollectionViewCell? { ancestor() }
  var scroll: UIScrollView? { ancestor() }
  var isInCell: Bool { cell != nil }
  /// Not in a cell that waits to be reused.
  var isLive: Bool { window != nil && cell?.isHidden != true }
  /// The content's place in the window.
  var content: CGRect { convert(bounds, to: nil) }
  /// The same with the row's insets.
  var frameInWindow: CGRect {
    guard let cell else { return content }
    return cell.convert(cell.bounds, to: nil)
  }

  private func ancestor<View: UIView>() -> View? {
    for case let found as View in sequence(first: self as UIView, next: { $0.superview }).dropFirst() { return found }
    return nil
  }
}

private struct DragMarkerView: UIViewRepresentable {
  let drag: DragCoordinator?
  let id: String?
  let collection: String
  var placeholder = false

  func makeUIView(context: Context) -> DragMarker {
    let marker = DragMarker()
    marker.isUserInteractionEnabled = false
    drag?.markers.add(marker)
    return marker
  }

  func updateUIView(_ marker: DragMarker, context: Context) {
    marker.id = id
    marker.collection = collection
    marker.isPlaceholder = placeholder
  }
}

/// Keeps the long press on the container's window for as long as the container is on screen.
private struct DragWindowReader: UIViewRepresentable {
  let dragger: RowDragger

  final class Reader: UIView {
    weak var dragger: RowDragger?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      dragger?.attach(to: window)
    }
  }

  func makeUIView(context: Context) -> Reader {
    let reader = Reader()
    reader.isUserInteractionEnabled = false
    reader.dragger = dragger
    return reader
  }

  func updateUIView(_ reader: Reader, context: Context) {}

  static func dismantleUIView(_ reader: Reader, coordinator: ()) { reader.dragger?.attach(to: nil) }
}
