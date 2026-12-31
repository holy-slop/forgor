import XCTest

final class RestingPlaceTests: XCTestCase {
  /// Rows are often a third of a point off whole points on a 3x screen.
  private let row: CGFloat = 133 / 3

  private func top(line: CGFloat, old: CGFloat?, rows: CGFloat = 1, isSameGap: Bool = false) -> CGFloat {
    RestingPlace(edge: CGPoint(x: 0, y: line), oldTop: old, height: rows * row, isSameGap: isSameGap).origin.y
  }

  /// The line is the bottom of the row above or the top of the row below. Neither equals the row's
  /// own edge exactly, as each is converted by itself.
  func testInPlace() {
    for index in 1...1000 {
      let old = 100.1 + CGFloat(index) * row
      let above = (100.1 + CGFloat(index - 1) * row) + row
      let below = 100.1 + CGFloat(index + 1) * row
      for line in [above, above.nextUp, above + 0.01, below, below - 0.01] {
        XCTAssertEqual(top(line: line, old: old, isSameGap: true), old, "row \(index)")
      }
    }
  }

  /// Also where only the geometry tells: a title ends where the row of another collection begins.
  func testLineAtTheOldTop() {
    XCTAssertEqual(top(line: 200.01, old: 200), 200.01)
    XCTAssertEqual(top(line: 199.99, old: 200), 199.99)
  }

  func testDownPastItsOldPlace() {
    XCTAssertEqual(top(line: 200 + 2 * row, old: 200), 200 + row, accuracy: 0.001)
  }

  /// The old place closes only as far as the placeholder leaves it.
  func testLastRowDown() {
    let place = RestingPlace(edge: CGPoint(x: 0, y: 300), oldTop: 100, height: 50, placeholder: 40)
    XCTAssertEqual(place.origin.y, 290)
    let up = RestingPlace(edge: CGPoint(x: 0, y: 60), oldTop: 100, height: 50, placeholder: 40)
    XCTAssertEqual(up.origin.y, 60)
  }

  /// Insets of 10 pt above and below, in a list whose rows are at least 52 pt tall.
  func testHeightOfOneLine() {
    func height(_ line: CGFloat, _ contents: [CGFloat]) -> CGFloat {
      RestingPlace.height(ofLine: line, among: contents.map { ($0, max($0 + 20, 52)) })
    }
    XCTAssertEqual(height(20, [28, 24, 60]), 52)
    XCTAssertEqual(height(20, [28, 24]), 52, "only short rows")
    XCTAssertEqual(height(33, [41, 37, 90]), 53, "large text")
    XCTAssertEqual(height(33, [90]), 53)
  }

  func testUp() {
    XCTAssertEqual(top(line: 100, old: 200), 100)
  }

  func testWithSubtasks() {
    XCTAssertEqual(top(line: 200 + 4 * row, old: 200, rows: 3), 200 + row, accuracy: 0.001)
    XCTAssertEqual(top(line: 200 + 3 * row, old: 200, rows: 3, isSameGap: true), 200)
    XCTAssertEqual(top(line: 100, old: 200, rows: 3), 100)
  }

  func testOldRowScrolledAway() {
    XCTAssertEqual(top(line: 700, old: -900), 700 - row, accuracy: 0.001)
    XCTAssertEqual(top(line: 100, old: 1900), 100)
  }

  func testAnotherList() {
    XCTAssertEqual(top(line: 700, old: nil), 700)
  }

  func testLevelsAndTurningPage() {
    var place = RestingPlace(edge: CGPoint(x: 0, y: 100), height: row, levels: 2)
    XCTAssertEqual(place.origin.x, 60)
    // The incoming column is still 300 pt to the right of its place.
    place = RestingPlace(edge: CGPoint(x: 300, y: 100), height: row, turn: -300)
    XCTAssertEqual(place.origin, CGPoint(x: 0, y: 100))
  }
}
