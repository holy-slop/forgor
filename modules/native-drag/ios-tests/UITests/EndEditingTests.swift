import XCTest

/// Taps in a sheet with a form while its note is being edited.
final class EndEditingTests: XCTestCase {
  private var app = XCUIApplication()

  override func setUp() { continueAfterFailure = false }

  private func open(_ arguments: [String]) {
    app = XCUIApplication()
    app.launchArguments = ["-scene", "form"] + arguments
    app.launch()
    XCTAssertTrue(app.staticTexts["focus"].waitForExistence(timeout: 120))
  }

  private func editNote(_ arguments: [String] = []) {
    open(arguments)
    app.buttons["rendered"].tap()
    waitFor("focus", "note true, title -, hidden 0")
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 30))
    sleep(1)
  }

  private func waitFor(_ identifier: String, _ expected: String, _ message: String = "", line: UInt = #line) {
    let label = app.staticTexts[identifier]
    let reached = label.wait(for: \.label, toEqual: expected, timeout: 10)
    if !reached { shoot("\(name) \(message)") }
    XCTAssertTrue(reached, "\(message): \(identifier) is \(label.label), not \(expected)", line: line)
  }

  private func shoot(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func checkEnded(_ message: String, line: UInt = #line) {
    waitFor("focus", "note true false, title -, hidden 1", message, line: line)
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10), message, line: line)
    XCTAssertTrue(app.buttons["rendered"].exists, message, line: line)
  }

  private func checkStillEditing(_ message: String, line: UInt = #line) {
    sleep(1)
    waitFor("focus", "note true, title -, hidden 0", message, line: line)
    XCTAssertTrue(app.keyboards.firstMatch.exists, message, line: line)
  }

  /// Not its marker, which has the same identifier.
  private var field: XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'note' AND value != ''")).firstMatch
  }

  /// In the form's margin, level with a row.
  private var blank: XCUICoordinate {
    app.buttons["Archive"].coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
      .withOffset(CGVector(dx: 6 - app.buttons["Archive"].frame.minX, dy: 0))
  }

  func testBlankAreaAndTitles() {
    editNote()
    blank.tap()
    checkEnded("blank area")
    editNote()
    app.staticTexts["Options"].tap()
    checkEnded("section title")
    editNote()
    app.staticTexts["Details"].tap()
    checkEnded("sheet title")
  }

  /// Scrolled up, the note lies behind the sheet's header, where nobody sees it.
  func testHeaderOverTheField() {
    for name in ["Details", "Cancel"] {
      editNote(["-long", "1"])
      let target = app.descendants(matching: .any)[name].firstMatch
      let before = field.frame
      let moved = scroll(by: -200)
      XCTAssertTrue(before.offsetBy(dx: 0, dy: moved).insetBy(dx: -30, dy: 0).contains(CGPoint(x: before.minX, y: target.frame.midY)),
        "\(before) moved by \(moved) is not behind \(target.frame)")
      checkStillEditing("scrolled")
      target.tap()
      checkEnded(name)
      if name == "Cancel" {
        sleep(1)
        XCTAssertTrue(app.buttons["Discard Changes"].exists, "its dialog stays open")
      }
    }
  }

  /// In the row's padding, meant for the text beside it.
  func testNearMiss() {
    editNote()
    let end = CGPoint(x: field.frame.minX + 40, y: field.frame.maxY)
    let origin = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
    origin.withOffset(CGVector(dx: end.x, dy: end.y + 7)).tap()
    checkStillEditing("below")
    origin.withOffset(CGVector(dx: field.frame.minX - 7, dy: field.frame.midY)).tap()
    checkStillEditing("beside")
    origin.withOffset(CGVector(dx: end.x, dy: end.y + 40)).tap()
    checkEnded("further below")
  }

  func testControls() {
    editNote()
    app.buttons["Archive"].tap()
    checkEnded("button")
    waitFor("values", "archived 1, dated false, Todo")
    editNote()
    app.switches["Dated"].switches.firstMatch.tap()
    checkEnded("toggle")
    waitFor("values", "archived 0, dated true, Todo")
  }

  func testMenu() {
    editNote()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Column'")).firstMatch.tap()
    let item = app.buttons["Doing"]
    XCTAssertTrue(item.waitForExistence(timeout: 10))
    sleep(2)
    shoot("menu")
    XCTAssertTrue(item.exists, "it stays open")
    item.tap()
    waitFor("values", "archived 0, dated false, Doing")
    checkEnded("menu")
  }

  func testDone() {
    editNote()
    app.buttons["Done"].tap()
    waitFor("state", "closed")
    waitFor("log", "done, 0 left")
  }

  func testAnotherField() {
    editNote()
    app.textFields["title"].tap()
    waitFor("focus", "note true false, title true, hidden 0")
    app.typeText("x")
    XCTAssertTrue((app.textFields["title"].value as? String ?? "").contains("x"))
    // Without the modifier: a tap outside changes nothing.
    blank.tap()
    app.staticTexts["Options"].tap()
    sleep(1)
    waitFor("focus", "note true false, title true, hidden 0")
    XCTAssertTrue(app.keyboards.firstMatch.exists)
  }

  func testInTheField() {
    editNote()
    let note = app.descendants(matching: .any)["note"].firstMatch
    let word = note.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.25)).withOffset(CGVector(dx: 15, dy: 0))
    word.tap()
    checkStillEditing("cursor")
    word.doubleTap()
    checkStillEditing("word")
    shoot("edit menu")
    let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Copy'")).firstMatch
    XCTAssertTrue(copy.waitForExistence(timeout: 10))
    copy.tap()
    checkStillEditing("Copy")
    // The second tap is on the cursor and opens the menu.
    let end = note.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.25))
    end.tap()
    sleep(1)
    end.tap()
    let all = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Select All'")).firstMatch
    XCTAssertTrue(all.waitForExistence(timeout: 10))
    all.tap()
    checkStillEditing("Select All")
    app.typeText("New")
    XCTAssertEqual(field.value as? String, "New")
  }

  /// Up and down, also over a distance that a tap would allow.
  func testScrolling() {
    editNote()
    checkMoved(scroll(by: -20), -20)
    checkStillEditing("a little")
    checkMoved(scroll(by: -150), -150)
    checkStillEditing("up")
    checkMoved(scroll(by: 100), 100)
    checkStillEditing("down")
    waitFor("values", "archived 0, dated false, Todo")
  }

  /// A touch that only stops the scrolling. The same one ends editing once nothing moves.
  func testStopsTheScrolling() {
    editNote()
    let margin = CGPoint(x: 6, y: 400)
    XCTAssertNil(fling(CGPoint(x: 200, y: 480), CGPoint(x: 200, y: 280)))
    XCTAssertNil(touchAt(margin))
    sleep(1)
    let phases = app.staticTexts["phases"].label
    let text = XCTAttachment(string: phases)
    text.name = "phases"
    text.lifetime = .keepAlways
    add(text)
    XCTAssertTrue(phases.contains("decelerating"), phases)
    checkStillEditing("stopped")
    XCTAssertNil(touchAt(margin))
    waitFor("focus", "note true false, title -, hidden 1", "at rest")
  }

  /// Drags the form and tells how far it moved against the sheet's header.
  private func scroll(by distance: CGFloat) -> CGFloat {
    func top() -> CGFloat { app.buttons["Archive"].frame.minY - app.staticTexts["Details"].frame.minY }
    let old = top()
    // Between the header and the keyboard.
    let start = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: 200, dy: distance < 0 ? 480 : 250))
    start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: distance)), withVelocity: 300, thenHoldForDuration: 0.3)
    sleep(1)
    return top() - old
  }

  /// The first 10 pt or so of a drag don't scroll.
  private func checkMoved(_ moved: CGFloat, _ distance: CGFloat, line: UInt = #line) {
    XCTAssertGreaterThan(moved / distance, 0.3, "dragged by \(distance), moved by \(moved)", line: line)
  }

  func testSwipeDown() {
    editNote()
    let header = app.staticTexts["Details"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    header.press(forDuration: 0.05, thenDragTo: header.withOffset(CGVector(dx: 0, dy: 600)), withVelocity: 1500, thenHoldForDuration: 0)
    waitFor("state", "closed")
    waitFor("log", "-, 0 left")
  }
}
