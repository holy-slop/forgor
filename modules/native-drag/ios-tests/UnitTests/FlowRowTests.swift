import SwiftUI
import XCTest

final class FlowRowTests: XCTestCase {
  private func frames(_ widths: [CGFloat], in width: CGFloat?) -> [CGRect] {
    FlowRow.frames(of: widths.map { CGSize(width: $0, height: 20) }, in: width, spacing: 4)
  }

  func testOneLine() {
    XCTAssertEqual(frames([30, 40], in: 100), [CGRect(x: 0, y: 0, width: 30, height: 20), CGRect(x: 34, y: 0, width: 40, height: 20)])
  }

  func testSeveralLines() {
    XCTAssertEqual(frames([60, 60, 30, 90], in: 100).map(\.origin), [
      CGPoint(x: 0, y: 0), CGPoint(x: 0, y: 24), CGPoint(x: 64, y: 24), CGPoint(x: 0, y: 48),
    ])
  }

  /// Also when adding up the widths is off by a rounding error.
  func testExactFit() {
    XCTAssertEqual(frames([30, 66], in: 100).map(\.minY), [0, 0])
    XCTAssertEqual(frames([30, 66.1], in: 100).map(\.minY), [0, 24])
    let third: CGFloat = 100 / 3
    XCTAssertEqual(frames([third, third, third], in: third + 4 + third + 4 + third.nextDown).map(\.minY), [0, 0, 0])
  }

  /// It gets a line of its own, as wide as the row.
  func testTooWide() {
    XCTAssertEqual(frames([30, 150, 30], in: 100), [
      CGRect(x: 0, y: 0, width: 30, height: 20), CGRect(x: 0, y: 24, width: 100, height: 20),
      CGRect(x: 0, y: 48, width: 30, height: 20),
    ])
  }

  func testNone() {
    XCTAssertEqual(frames([], in: 100), [])
  }

  /// SwiftUI asks for this to learn how narrow the row can be: one line for each, no width, real heights.
  func testNoWidth() {
    XCTAssertEqual(frames([30, 40], in: 0), [CGRect(x: 0, y: 0, width: 0, height: 20), CGRect(x: 0, y: 24, width: 0, height: 20)])
  }

  func testNoWidthGiven() {
    XCTAssertEqual(frames([60, 60], in: nil).map(\.minX), [0, 64])
  }

  func testLinesOfDifferentHeight() {
    let sizes = [CGSize(width: 60, height: 20), CGSize(width: 30, height: 30), CGSize(width: 60, height: 20)]
    XCTAssertEqual(FlowRow.frames(of: sizes, in: 100, spacing: 4).map(\.minY), [0, 0, 34])
  }

  /// Real pills: the height for a width is there at once, and a long text stays on one line.
  @MainActor func testPills() {
    func height(_ texts: [String], _ width: CGFloat) -> CGFloat {
      let row = FlowRow { ForEach(texts, id: \.self) { Text($0).lineLimit(1).padding(.vertical, 3) } }
      return UIHostingController(rootView: row).sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }
    let one = height(["snacks"], 200)
    XCTAssertGreaterThan(one, 6)
    XCTAssertEqual(height([String(repeating: "snacks ", count: 20)], 200), one, accuracy: 0.5)
    XCTAssertEqual(height(["snacks snacks", "snacks and snacks"], 130), 2 * one + 4, accuracy: 0.5)
    XCTAssertEqual(height([], 200), 0)
  }
}
