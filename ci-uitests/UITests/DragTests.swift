import XCTest

/// Long-press-then-drag gestures against the spike app (bundle id dev.spike.remindersui).
final class DragTests: XCTestCase {
  private let app = XCUIApplication(bundleIdentifier: "dev.spike.remindersui")

  override func setUp() {
    continueAfterFailure = true
  }

  private func element(_ id: String) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: id).firstMatch
  }

  /// SwiftUI Text testIDs are not exposed as identifiers, so rows are found by their title.
  private func title(_ text: String) -> XCUIElement {
    app.staticTexts[text].firstMatch
  }

  private func shot(_ name: String) {
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] {
      let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
      try? screenshot.pngRepresentation.write(to: url)
    }
  }

  private func launchFresh() {
    app.terminate()
    app.launch()
    XCTAssertTrue(title("Plan weekend trip").waitForExistence(timeout: 30), "app did not show the sample list")
  }

  /// Reorder without edit mode: SwiftUI List + onMove supports long-press drag on iOS 16+.
  func test1_longPressDragReorderSameParent() {
    launchFresh()
    let coffee = title("Coffee beans")
    let milk = title("Milk")
    XCTAssertTrue(coffee.waitForExistence(timeout: 5))
    shot("06d-before-longpress-drag")
    coffee.press(forDuration: 1.0, thenDragTo: milk, withVelocity: .slow, thenHoldForDuration: 0.8)
    sleep(1)
    shot("06e-after-longpress-drag-coffee-above-milk")
  }

  /// Reparent by dragging between rows: drop "Renew passport" right under "Book hotel".
  func test2_longPressDragBetweenRowsReparents() {
    launchFresh()
    let passport = title("Renew passport")
    let compare = title("Compare prices")
    XCTAssertTrue(passport.waitForExistence(timeout: 5))
    passport.press(forDuration: 1.0, thenDragTo: compare, withVelocity: .slow, thenHoldForDuration: 0.8)
    sleep(1)
    shot("06f-after-drag-between-rows-reparent")
  }

  /// Outdent by dragging: a depth-3 subtask dropped among top-level rows becomes top-level.
  func test2b_longPressDragOutdentsToTopLevel() {
    launchFresh()
    let policy = title("Check cancellation policy")
    let dentist = title("Call the dentist")
    XCTAssertTrue(policy.waitForExistence(timeout: 5))
    policy.press(forDuration: 1.0, thenDragTo: dentist, withVelocity: .slow, thenHoldForDuration: 0.8)
    sleep(1)
    shot("06g-after-drag-outdent-to-top-level")
  }

  /// Custom Swift modifiers (draggable + dropDestination): drop onto a row = make it a subtask.
  func test3_dropOntoRowNests() {
    launchFresh()
    element("more-menu").tap()
    let toggle = app.buttons["Drag Onto Row Nests (custom)"].firstMatch
    if toggle.waitForExistence(timeout: 3) { toggle.tap() } else { app.switches["Drag Onto Row Nests (custom)"].firstMatch.tap() }
    sleep(1)
    let passport = title("Renew passport")
    let dentist = title("Call the dentist")
    XCTAssertTrue(passport.waitForExistence(timeout: 5))
    passport.press(forDuration: 1.2, thenDragTo: dentist, withVelocity: .slow, thenHoldForDuration: 1.0)
    sleep(1)
    shot("10b-after-drop-onto-dentist")
  }
}
