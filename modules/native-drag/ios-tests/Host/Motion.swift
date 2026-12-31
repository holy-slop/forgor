import SwiftUI
import UIKit

/// Inside the drag container: follows every row, title and "No cards" row for a second after a drop,
/// as they are on screen, frame by frame. "title Done 0>300 90>344 120>300" is a title that went
/// down by 44 pt after 90 ms and came back. "flight" is the dropped row on its way, "goal" where it
/// is flying to: a busy simulator skips frames, also the last one of the flight. "end" is when the
/// flight was over.
struct MotionLine: View {
  @State private var recorder = MotionRecorder()
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  var body: some View {
    Text("motion").font(.caption2).allowsHitTesting(false)
      .accessibilityLabel(recorder.text).accessibilityIdentifier("motion")
      .onChange(of: drag?.dropped ?? false) { _, dropped in
        if dropped, let drag { recorder.start(drag) }
      }
  }
}

@MainActor @Observable
final class MotionRecorder: NSObject {
  private(set) var text = "-"
  @ObservationIgnored private var paths: [String: [(ms: Int, y: CGFloat)]] = [:]
  @ObservationIgnored private var drag: DragCoordinator?
  @ObservationIgnored private var began: CFTimeInterval = 0
  @ObservationIgnored private var link: CADisplayLink?

  func start(_ drag: DragCoordinator) {
    self.drag = drag
    paths = [:]
    text = "-"
    began = CACurrentMediaTime()
    link?.invalidate()
    link = CADisplayLink(target: self, selector: #selector(record))
    link?.add(to: .main, forMode: .common)
    // Now, as the first frame of a stalled simulator can come after the flight.
    if let preview = drag.dragger.lift?.preview { noteGoal(preview, 0) }
  }

  @objc private func record() {
    let ms = Int((CACurrentMediaTime() - began) * 1000)
    if ms > 1000 {
      link?.invalidate()
      link = nil
      text = paths.sorted { $0.key < $1.key }
        .map { name, path in name + path.map { " \($0.ms)>\(Int($0.y.rounded()))" }.joined() }
        .joined(separator: "; ")
      return
    }
    guard let drag else { return }
    if let preview = drag.dragger.lift?.preview {
      let layer = preview.layer.presentation() ?? preview.layer
      note("flight", ms, layer.position.y - layer.bounds.height / 2)
      noteGoal(preview, ms)
    }
    if drag.dragger.lift == nil { note("end", ms, 0) }
    var zones: [String: [CGFloat]] = [:]
    for marker in drag.markers.allObjects where marker.isLive && marker.isInCell {
      guard let y = top(of: marker) else { continue }
      if let id = marker.id { note("row " + id, ms, y) } else { zones[marker.collection, default: []].append(y) }
    }
    for (collection, tops) in zones {
      let tops = tops.sorted()
      note("title " + collection, ms, tops[0])
      if tops.count > 1 { note("empty " + collection, ms, tops[1]) }
    }
  }

  private func noteGoal(_ preview: UIView, _ ms: Int) {
    note("goal", ms, preview.layer.position.y - preview.layer.bounds.height / 2)
  }

  private func note(_ name: String, _ ms: Int, _ y: CGFloat) {
    if let last = paths[name]?.last, abs(last.y - y) < 0.5 { return }
    paths[name, default: []].append((ms, y))
  }

  /// The top of its cell in the window, in the middle of an animation too.
  private func top(of marker: DragMarker) -> CGFloat? {
    var view: UIView? = marker
    while let current = view, !(current is UICollectionViewCell) { view = current.superview }
    guard let cell = view, let scroll = marker.scroll, let parent = scroll.superview else { return nil }
    let shown = (cell.layer.presentation() ?? cell.layer).frame.minY - (scroll.layer.presentation() ?? scroll.layer).bounds.minY
    return shown + parent.convert(scroll.frame.origin, to: nil).y
  }
}
