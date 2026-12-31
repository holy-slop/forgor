import SwiftUI

/// Views side by side, as many lines as they need. One that doesn't fit goes to the next line as a
/// whole. One that is wider than the row gets a line of its own and the row's width.
struct FlowRow: Layout {
  /// Between the views and between the lines.
  var spacing: CGFloat = 4

  /// Where views of these sizes go. Without a width they all fit on one line.
  static func frames(of sizes: [CGSize], in width: CGFloat?, spacing: CGFloat) -> [CGRect] {
    let width = width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var line: CGFloat = 0
    return sizes.map { size in
      // The sum of the widths can be off by a rounding error.
      if x > 0, x + size.width > width + 0.01 {
        y += line + spacing
        x = 0
        line = 0
      }
      let frame = CGRect(x: x, y: y, width: min(size.width, width), height: size.height)
      x += size.width + spacing
      line = max(line, size.height)
      return frame
    }
  }

  /// The views' own sizes. SwiftUI asks for several widths, the views are measured once.
  func makeCache(subviews: Subviews) -> [CGSize] {
    subviews.map { $0.sizeThatFits(.unspecified) }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGSize]) -> CGSize {
    let frames = Self.frames(of: cache, in: proposal.width, spacing: spacing)
    return CGSize(width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGSize]) {
    // Not `bounds.width`: that is the widest line, rounded.
    let frames = Self.frames(of: cache, in: proposal.width, spacing: spacing)
    for (subview, frame) in zip(subviews, frames) {
      subview.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
    }
  }
}
