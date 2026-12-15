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

  /// Menu items, matched by the start of their label (long labels wrap inside the menu).
  private func menuItem(_ prefix: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
  }

  /// Opens the toolbar menu, taps one item, and closes the menu if it stayed open.
  private func chooseFromMenu(_ prefix: String) {
    element("more-menu").tap()
    let item = menuItem(prefix)
    XCTAssertTrue(item.waitForExistence(timeout: 3), "menu item \(prefix) not found")
    item.tap()
    sleep(1)
    if item.exists && item.isHittable {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.12)).tap()
      sleep(1)
    }
  }

  /// The perf HUD text (its Text testID is not exposed, so match on content).
  private func hud() -> String {
    let text = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", " fps")).firstMatch
    return text.exists ? text.label : "(no HUD)"
  }

  private func note(_ name: String, _ text: String) {
    let attachment = XCTAttachment(string: text)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] {
      try? text.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)
    }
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
    chooseFromMenu("Drag Onto Row")
    let pack = title("Pack bags")
    let dentist = title("Call the dentist")
    XCTAssertTrue(pack.waitForExistence(timeout: 5))
    shot("10a-before-drop-onto-dentist")
    pack.press(forDuration: 1.2, thenDragTo: dentist, withVelocity: .slow, thenHoldForDuration: 1.0)
    sleep(1)
    shot("10b-after-drop-onto-dentist")
  }

  /// 500 tasks in a Release build: fling through the list and read the on-screen HUD after each burst.
  /// The HUD's UI fps / hitches come from FrameMonitor and cover the last 2 s window.
  func test4_scroll500Tasks() {
    launchFresh()
    chooseFromMenu("Load 500 Tasks")
    sleep(3)
    var lines = ["loaded: \(hud())"]
    shot("08g-xcui-500-loaded")
    let list: XCUIElement = app.collectionViews.firstMatch.exists ? app.collectionViews.firstMatch : app
    for burst in 1...4 {
      for _ in 0..<3 { list.swipeUp(velocity: .fast) }
      sleep(2)
      lines.append("down \(burst): \(hud())")
    }
    shot("08h-xcui-500-after-flings")
    for burst in 1...2 {
      for _ in 0..<4 { list.swipeDown(velocity: .fast) }
      sleep(2)
      lines.append("up \(burst): \(hud())")
    }
    shot("08i-xcui-500-back-up")
    note("perf-500-hud", lines.joined(separator: "\n"))
  }

  /// Where does typing go when an existing title is opened for editing? Measured without and with
  /// the "Cursor At End (fix)" toggle (TextField ref.setSelection on focus; on by default).
  func test5_editCursorPosition() {
    var lines: [String] = []
    for withFix in [false, true] {
      launchFresh()
      if !withFix { chooseFromMenu("Cursor At End") }
      title("Coffee beans").tap()
      sleep(1)
      app.typeText("X")
      sleep(1)
      let byId = element("title-input-groceries-coffee")
      let field = byId.exists ? byId : app.textViews.firstMatch
      let value = field.exists ? (field.value as? String ?? "(no value)") : "(field not found)"
      lines.append("\(withFix ? "with fix" : "without fix"): \(value)")
      shot(withFix ? "04h-xcui-typed-with-fix" : "04g-xcui-typed-without-fix")
    }
    note("edit-cursor", lines.joined(separator: "\n"))
  }

  /// Add-task row: tap "New Reminder", type, Return creates the next row, Return on the empty row drops it.
  func test6_addTaskRow() {
    launchFresh()
    let add = element("add-task")
    var tries = 0
    while !(add.exists && add.isHittable) && tries < 5 {
      app.swipeUp()
      tries += 1
    }
    sleep(2)  // let scrolling settle: a tap during momentum only stops the scroll
    add.tap()
    sleep(1)
    app.typeText("Added from the bottom row\n")
    sleep(1)
    shot("07d-xcui-added-and-next-row")
    app.typeText("\n")
    sleep(1)
    XCTAssertTrue(title("Added from the bottom row").waitForExistence(timeout: 3), "new task was not added")
    shot("07e-xcui-empty-dropped")
  }
}
