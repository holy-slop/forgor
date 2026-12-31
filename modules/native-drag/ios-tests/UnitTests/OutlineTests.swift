import XCTest

final class OutlineTests: XCTestCase {
  // Cherry has the subtask Pip.
  private let o = Outline(ids: ["Apple", "Banana", "Cherry", "Pip", "Date"], depths: [0, 0, 0, 1, 0])

  private func check(
    _ id: String, gap: Int, steps: Int, before: String?, under parent: String?, depth: Int, line: UInt = #line
  ) {
    XCTAssertEqual(o.landing(of: id, gap: gap, steps: steps), Landing(before: before, parent: parent, depth: depth), line: line)
  }

  func testBlockIsTheRowWithItsSubtasks() {
    XCTAssertEqual(o.block(of: "Cherry"), ["Cherry", "Pip"])
    XCTAssertEqual(o.block(of: "Pip"), ["Pip"])
    XCTAssertEqual(o.block(of: "Date"), ["Date"])
  }

  func testBetweenTwoTopLevelRows() {
    check("Date", gap: 2, steps: 0, before: "Cherry", under: nil, depth: 0)
    check("Date", gap: 2, steps: -3, before: "Cherry", under: nil, depth: 0)
    check("Date", gap: 2, steps: 1, before: "Cherry", under: "Banana", depth: 1)
    check("Date", gap: 2, steps: 5, before: "Cherry", under: "Banana", depth: 1)
  }

  func testAboveASubtaskOnlyItsLevelFits() {
    check("Date", gap: 3, steps: 0, before: "Pip", under: "Cherry", depth: 1)
    check("Date", gap: 3, steps: -2, before: "Pip", under: "Cherry", depth: 1)
  }

  func testBelowASubtaskEveryLevelFits() {
    check("Date", gap: 4, steps: 0, before: nil, under: nil, depth: 0)
    check("Date", gap: 4, steps: 1, before: nil, under: "Cherry", depth: 1)
    check("Date", gap: 4, steps: 2, before: nil, under: "Pip", depth: 2)
  }

  func testInPlaceItKeepsItsLevelUntilMovedSideways() {
    check("Pip", gap: 3, steps: 0, before: "Date", under: "Cherry", depth: 1)
    check("Pip", gap: 3, steps: -1, before: "Date", under: nil, depth: 0)
  }

  func testTheFirstRowIsNeverASubtask() {
    check("Cherry", gap: 0, steps: 1, before: "Apple", under: nil, depth: 0)
  }

  func testStepSwapsWithTheNeighbourOnTheSameLevel() {
    XCTAssertEqual(o.step("Cherry", by: -1), Landing(before: "Banana", parent: nil, depth: 0))
    XCTAssertEqual(o.step("Cherry", by: 1), Landing(before: nil, parent: nil, depth: 0))
    XCTAssertEqual(o.step("Banana", by: 1), Landing(before: "Date", parent: nil, depth: 0), "past Cherry's subtask")
  }

  func testStepHasNoNeighbour() {
    XCTAssertNil(o.step("Apple", by: -1))
    XCTAssertNil(o.step("Pip", by: 1))
    XCTAssertNil(o.step("Pip", by: -1))
    XCTAssertNil(o.step("Date", by: 1))
  }
}
