import XCTest

/// Tags in list rows: whole pills on as many lines as they need.
final class TagTests: XCTestCase {
  private var app = XCUIApplication()

  private func open(_ size: String) {
    app = XCUIApplication()
    app.launchArguments = ["-scene", "tags", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size]
    app.launch()
    XCTAssertTrue(app.staticTexts["state"].waitForExistence(timeout: 120))
  }

  private func pills(inRow row: Int) -> [CGRect] {
    app.staticTexts.matching(identifier: "pill \(row)").allElementsBoundByIndex.map(\.frame)
  }

  private func check(_ size: String, row: Int, count: Int) {
    let frames = pills(inRow: row)
    XCTAssertEqual(frames.count, count, size)
    guard let first = frames.first else { return }
    XCTAssertEqual(first.minX, 16, accuracy: 1, size)
    for (last, next) in zip(frames, frames.dropFirst()) {
      XCTAssertEqual(next.height, first.height, accuracy: 1, "\(size): one line")
      if abs(next.minY - last.minY) < 1 {
        XCTAssertEqual(next.minX - last.maxX, 4, accuracy: 1, size)
      } else {
        XCTAssertEqual(next.minX, 16, accuracy: 1, size)
        XCTAssertEqual(next.minY - last.maxY, 4, accuracy: 1, size)
        XCTAssertGreaterThan(last.maxX + 4 + next.width + 16, app.frame.width - 1, "\(size): it would have fit")
      }
    }
    XCTAssertLessThanOrEqual(frames.map(\.maxX).max() ?? 0, app.frame.width - 15, size)
  }

  private func shoot(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  func testTags() {
    for size in ["L", "AccessibilityXXXL"] {
      open(size)
      check(size, row: 0, count: 10)
      XCTAssertGreaterThan(Set(pills(inRow: 0).map { $0.minY.rounded() }).count, 1, size)
      shoot("tags \(size)")
      for _ in 0..<4 { app.swipeUp() }
      for _ in 0..<5 { app.swipeDown() }
      sleep(1)
      XCTAssertEqual(app.staticTexts["state"].label, "steady", size)
      if size == "L" { check(size, row: 2, count: 2) }
      shoot("tags \(size) scrolled")
    }
  }
}
