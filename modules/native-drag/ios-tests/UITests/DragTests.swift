import XCTest

/// The names in a state line, in order: "Todo:A,B Doing:" and "A >B" alike.
func names(_ state: String) -> [String] {
  state.split { ": ,>".contains($0) }.map(String.init)
}

/// The same names as they are on screen, top to bottom; a row drawn twice counts twice.
func onScreen(_ app: XCUIApplication, _ names: [String]) -> [String] {
  names.flatMap { name -> [(String, CGFloat)] in
    let title = NSPredicate(format: "label == %@", name)
    let buttons = app.buttons.matching(title).allElementsBoundByIndex
    let found = buttons.isEmpty ? app.staticTexts.matching(title).allElementsBoundByIndex : buttons
    return found.map { (name, $0.frame.minY) }
  }.sorted { $0.1 < $1.1 }.map(\.0)
}

/// Real long-press drags. Each keeps a screenshot of how it ended.
final class DragTests: XCTestCase {
  private var app = XCUIApplication()

  override func setUp() { continueAfterFailure = true }

  private func open(_ scene: String, _ arguments: [String] = []) {
    app = XCUIApplication()
    app.launchArguments = ["-scene", scene] + arguments
    app.launch()
    XCTAssertTrue(app.staticTexts["state"].waitForExistence(timeout: 120))
  }

  private func row(_ title: String) -> XCUIElement {
    let button = app.buttons[title].firstMatch
    return button.exists ? button : app.staticTexts[title].firstMatch
  }

  private func at(_ title: String, dx: CGFloat = 0, dy: CGFloat = 0) -> XCUICoordinate {
    row(title).coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
      .withOffset(CGVector(dx: 40 + dx, dy: dy))
  }

  private func drag(_ from: XCUICoordinate, _ to: XCUICoordinate, hold: TimeInterval = 5) {
    from.press(forDuration: 1.5, thenDragTo: to, withVelocity: 120, thenHoldForDuration: hold)
    sleep(3)
  }

  @discardableResult
  private func state(after name: String) -> String {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "\(name), landing \(app.staticTexts["landing"].label)"
    shot.lifetime = .keepAlways
    add(shot)
    return app.staticTexts["state"].label
  }

  /// The data is as expected, and so is every row on screen.
  private func check(_ name: String, _ expected: String, line: UInt = #line) {
    let order = state(after: name)
    XCTAssertEqual(order, expected, line: line)
    XCTAssertEqual(onScreen(app, names(order)), names(order), name, line: line)
  }

  /// The dropped row flew to where the row then was. Changing its level moves it `x` to the side.
  private func checkLanding(x: Double = 0, line: UInt = #line) {
    let landing = app.staticTexts["landing"].label
    let off = landing.split(separator: " ").compactMap { Double($0) }
    guard off.count == 2 else { return XCTFail("landing: \(landing)", line: line) }
    XCTAssertEqual(off[0], x, accuracy: 1, landing, line: line)
    XCTAssertEqual(off[1], 0, accuracy: 1, landing, line: line)
  }

  /// After a drop nothing that stays on screen moves down and up again, or the other way round, and
  /// `card` flies to where its row is then.
  private func checkMotion(_ name: String, of card: String, line: UInt = #line) {
    let motion = app.staticTexts["motion"].label
    let text = XCTAttachment(string: motion)
    text.name = "\(name), motion"
    text.lifetime = .keepAlways
    add(text)
    var last: [String: Double] = [:]
    for path in motion.components(separatedBy: "; ") {
      let parts = path.split(separator: " ")
      let steps = parts.filter { $0.contains(">") }
      let tops = steps.compactMap { $0.split(separator: ">").last.flatMap { Double($0) } }
      last[parts.dropLast(steps.count).joined(separator: " ")] = tops.last
      if path.hasPrefix("goal") { continue }
      let moves = zip(tops.dropFirst(), tops).map { $0 - $1 }
      let back = min(moves.filter { $0 > 0 }.reduce(0, +), -moves.filter { $0 < 0 }.reduce(0, +))
      XCTAssertLessThanOrEqual(back, 2, "\(name): \(path)", line: line)
    }
    guard let goal = last["goal"], let row = last["row \(card)"] else { return XCTFail(motion, line: line) }
    XCTAssertEqual(goal, row, accuracy: 1, "\(name): \(motion)", line: line)
  }

  /// Right by 60 pt, just under Banana.
  func testSlideNest() {
    open("nest")
    drag(at("Elder"), at("Banana", dx: 60, dy: 23))
    XCTAssertEqual(state(after: "slide nest up"), "Apple Banana >Elder Cherry Date Fig")
    checkLanding(x: 30)
    drag(at("Apple"), at("Date", dx: 60, dy: 23))
    XCTAssertEqual(state(after: "slide nest down"), "Banana >Elder Cherry Date >Apple Fig")
    checkLanding(x: 30)
  }

  /// Beside a subtask, out again, and a task that takes its subtasks along.
  func testOutline() {
    open("nest")
    drag(at("Elder"), at("Banana", dx: 60, dy: 23))
    drag(at("Fig"), at("Elder", dx: 5, dy: 23))
    XCTAssertEqual(state(after: "outline sibling"), "Apple Banana >Elder >Fig Cherry Date")
    checkLanding(x: 30)
    drag(at("Fig"), at("Fig", dx: -38))
    XCTAssertEqual(state(after: "outline out in place"), "Apple Banana >Elder Fig Cherry Date")
    checkLanding(x: -30)
    drag(at("Banana"), at("Date", dy: 23))
    check("outline with subtasks", "Apple Fig Cherry Date Banana >Elder")
    checkLanding()
  }

  /// As a finger does it: a short press and a quick, slanted drag.
  func testQuickNest() {
    open("nest")
    at("Date").press(forDuration: 0.6, thenDragTo: at("Banana", dx: 45, dy: 18), withVelocity: 500, thenHoldForDuration: 0.1)
    sleep(2)
    XCTAssertEqual(state(after: "quick nest"), "Apple Banana >Date Cherry Elder Fig")
  }

  func testSlideReorder() {
    open("nest")
    drag(at("Elder"), at("Banana", dy: -23))
    XCTAssertEqual(state(after: "slide reorder up"), "Apple Elder Banana Cherry Date Fig")
    checkLanding()
    drag(at("Apple"), at("Date", dy: 23))
    XCTAssertEqual(state(after: "slide reorder down"), "Elder Banana Cherry Date Apple Fig")
    checkLanding()
  }

  /// Held near the bottom, the list scrolls under the row.
  func testAutoscroll() {
    open("long")
    drag(at("Row 3"), app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.95)))
    state(after: "autoscroll")
    let log = app.staticTexts["log"].label
    XCTAssertTrue(log.contains("before Row") || log.contains("before end"), log)
    XCTAssertFalse(row("Row 2").exists, "scrolled away from the top")
    checkLanding()
  }

  /// As in testAutoscroll, but held over the + bubble and over the page dots.
  func testAutoscrollUnderAButton() {
    for name in ["bubble", "dots"] {
      open("long-covered")
      let cover = app.descendants(matching: .any)[name].firstMatch
      drag(at("Row 3"), cover.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
      state(after: "autoscroll under the \(name)")
      let log = app.staticTexts["log"].label
      XCTAssertTrue(log.contains("before Row") || log.contains("before end"), log)
      XCTAssertFalse(row("Row 2").exists, "\(name): scrolled away from the top")
    }
  }

  /// Dropped halfway down the list, with the old place scrolled away.
  func testAutoscrollMidway() {
    open("long")
    let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.93))
    at("Row 3").press(forDuration: 1, thenDragTo: bottom, withVelocity: 800, thenHoldForDuration: 0.8)
    sleep(3)
    state(after: "autoscroll midway")
    let log = app.staticTexts["log"].label
    XCTAssertTrue(log.contains("before Row"), log)
    XCTAssertFalse(row("Row 2").exists, "scrolled away from the top")
    checkLanding()
  }

  /// Switched off with the row in the air: it comes back, and letting go moves nothing.
  func testLockedWhileLifted() {
    open("lock")
    at("Cherry").press(forDuration: 5, thenDragTo: at("Apple", dy: -23), withVelocity: 120, thenHoldForDuration: 1)
    sleep(2)
    check("locked while lifted", "Apple Banana Cherry Date Elder Fig")
    XCTAssertEqual(app.staticTexts["events"].label, "lifted, locked, released")
    XCTAssertEqual(app.staticTexts["log"].label, "-")
  }

  func testDisabled() {
    open("disabled")
    drag(at("Cherry"), at("Apple", dy: -23), hold: 1)
    XCTAssertEqual(state(after: "disabled"), "Apple Banana Cherry Date Elder Fig")
    XCTAssertEqual(app.staticTexts["log"].label, "-")
  }

  /// What VoiceOver's Move Up and Move Down do.
  func testStepActions() {
    open("steps")
    app.buttons["Down Banana"].tap()
    sleep(1)
    XCTAssertEqual(state(after: "step down"), "Apple Cherry Banana Date Elder Fig")
    app.buttons["Up Banana"].tap()
    sleep(1)
    XCTAssertEqual(state(after: "step up"), "Apple Banana Cherry Date Elder Fig")
    app.buttons["Up Apple"].tap()
    sleep(1)
    XCTAssertEqual(app.staticTexts["log"].label, "Banana -> before Cherry in list", "the first row has nowhere to go")
  }

  func testTapStillWorks() {
    open("nest")
    row("Cherry").tap()
    sleep(1)
    state(after: "tap")
    XCTAssertEqual(app.staticTexts["log"].label, "tap Cherry")
  }

  /// Let go on the row itself: a drop, not a tap.
  func testDropInPlace() {
    open("nest")
    // Nearest to the row below, then to the row above.
    for dy: CGFloat in [4, -4] {
      drag(at("Cherry"), at("Cherry", dy: dy), hold: 1)
      XCTAssertEqual(state(after: "drop in place"), "Apple Banana Cherry Date Elder Fig")
      XCTAssertEqual(app.staticTexts["log"].label, "-", "neither a tap nor a move")
      checkLanding()
    }
  }

  /// A plain scroll must not lift anything.
  func testScrollDoesNotLift() {
    open("long")
    app.swipeUp()
    sleep(1)
    state(after: "scroll")
    XCTAssertEqual(app.staticTexts["log"].label, "-")
    XCTAssertFalse(row("Row 1").exists)
  }

  func testSwipeStillWorks() {
    open("nest")
    row("Cherry").swipeRight()
    let indent = app.buttons["Indent"].firstMatch
    XCTAssertTrue(indent.waitForExistence(timeout: 15))
    if indent.exists { indent.tap() }
    sleep(1)
    state(after: "swipe")
    XCTAssertEqual(app.staticTexts["log"].label, "indent Cherry")
  }

  func testBoardList() {
    open("board-list")
    drag(at("Delta"), at("Doing"))
    check("list up to empty column", "Todo:Alpha,Bravo,Charlie Doing:Delta Done:Echo")
    checkLanding()
    drag(at("Bravo"), at("Delta", dy: 8))
    check("list to column with one card", "Todo:Alpha,Charlie Doing:Delta,Bravo Done:Echo")
    checkLanding()
    drag(at("Alpha"), at("Echo", dy: 8))
    check("list past it", "Todo:Charlie Doing:Delta,Bravo Done:Echo,Alpha")
    checkLanding()
    drag(at("Echo"), at("Todo"))
    check("list up to the top", "Todo:Echo,Charlie Doing:Delta,Bravo Done:Alpha")
    checkLanding()
  }

  /// "No cards" gives way to the first card, and comes back when the last one leaves. Rows and titles
  /// below move once, by the difference in height.
  func testBoardListNoCards() {
    open("board-list", ["-applyAfter", "100"])
    drag(at("Delta"), at("No cards"))
    check("onto No cards", "Todo:Alpha,Bravo,Charlie Doing:Delta Done:Echo")
    checkLanding()
    checkMotion("onto No cards", of: "Delta")
    XCTAssertFalse(row("No cards").exists)
    drag(at("Delta"), at("Echo", dy: 8))
    check("the last card down", "Todo:Alpha,Bravo,Charlie Doing: Done:Echo,Delta")
    checkLanding()
    checkMotion("the last card down", of: "Delta")
    XCTAssertTrue(row("No cards").exists)
    drag(at("Echo"), at("Doing"))
    check("onto the title above No cards", "Todo:Alpha,Bravo,Charlie Doing:Echo Done:Delta")
    checkLanding()
    checkMotion("onto the title above No cards", of: "Echo")
    drag(at("Delta"), at("Todo"))
    check("the last card up", "Todo:Delta,Alpha,Bravo,Charlie Doing:Echo Done:")
    checkLanding()
    checkMotion("the last card up", of: "Delta")
  }

  /// No column is empty yet, so no "No cards" row was ever on screen. The card is taller than one.
  func testBoardListFirstNoCards() {
    for size in ["L", "AccessibilityM"] {
      open("board-list-full", ["-applyAfter", "100", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size])
      drag(at("Foxtrot"), at("Echo", dy: 10))
      check("the only card down \(size)", "Todo:Alpha,Bravo,Charlie Doing: Done:Delta,Echo,Foxtrot")
      checkLanding()
      checkMotion("the only card down \(size)", of: "Foxtrot")
      XCTAssertTrue(row("No cards").exists)
    }
  }

  /// A sync moves the card to another column while the finger only holds it: letting go must not bring
  /// it back. Then another card is under the finger, in its lower or its upper half.
  func testHeldWhileASyncMovesIt() {
    for dy: CGFloat in [10, -10] {
      open("board-list", ["-sync", "move"])
      at("Alpha", dy: dy).press(forDuration: 4)
      sleep(2)
      check("held while a sync moves it", "Todo:Bravo,Charlie Doing: Done:Delta,Echo,Alpha")
      XCTAssertEqual(app.staticTexts["log"].label, "-")
      checkLanding()
    }
  }

  func testHeldWhileASyncAddsARow() {
    for dy: CGFloat in [10, -10] {
      open("board-list", ["-sync", "insert"])
      at("Alpha", dy: dy).press(forDuration: 4)
      sleep(2)
      check("held while a sync adds a row", "Todo:Alpha,Golf,Bravo,Charlie Doing: Done:Delta,Echo")
      XCTAssertEqual(app.staticTexts["log"].label, "-")
      checkLanding()
    }
  }

  /// Dropped elsewhere, in the very column that a sync moved it to. By then every row below is a row
  /// (52 pt) further up.
  func testDroppedAfterASyncMovedIt() {
    open("board-list", ["-sync", "move", "-applyAfter", "100"])
    drag(at("Alpha"), at("Done", dy: -52))
    check("dropped after a sync moved it", "Todo:Bravo,Charlie Doing: Done:Alpha,Delta,Echo")
    checkLanding()
    checkMotion("dropped after a sync moved it", of: "Alpha")
  }

  /// The new order comes just before the drop would give up, and the card isn't where it belongs yet:
  /// it still gets there before it disappears.
  func testLateOrder() {
    open("board-columns", ["-applyAfter", "500"])
    let right = app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.4))
    drag(at("Alpha"), right, hold: 0.5)
    state(after: "late order")
    checkMotion("late order", of: "Alpha")
    let motion = app.staticTexts["motion"].label
    func last(_ name: String) -> Int? {
      motion.components(separatedBy: "; ").first { $0.hasPrefix(name + " ") }?
        .split(separator: " ").last?.split(separator: ">").first.flatMap { Int($0) }
    }
    guard let corrected = last("goal"), let end = last("end") else { return XCTFail(motion) }
    XCTAssertGreaterThan(corrected, 400, motion)
    XCTAssertGreaterThan(end - corrected, 130, motion)
  }

  /// One turn, then let go: exactly the next column, filling the screen.
  func testColumnsNext() {
    open("board-columns")
    let right = app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.4))
    drag(at("Alpha"), right, hold: 0.5)
    XCTAssertEqual(state(after: "columns to the next"), "Todo:Bravo,Charlie Doing:Alpha Done:Delta,Echo")
    checkMotion("columns to the next", of: "Alpha")
    XCTAssertEqual(app.staticTexts["Doing"].firstMatch.frame.minX, 16, accuracy: 2)
    XCTAssertEqual(app.staticTexts["page"].label, "page Doing")
  }

  func testColumnsEdge() {
    open("board-columns")
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.4))
    drag(at("Alpha"), edge)
    XCTAssertEqual(state(after: "columns held at the edge"), "Todo:Bravo,Charlie Doing: Done:Delta,Echo,Alpha")
    XCTAssertEqual(app.staticTexts["Done"].firstMatch.frame.minX, 16, accuracy: 2)
    XCTAssertEqual(app.staticTexts["page"].label, "page Done")
    checkLanding()
  }

  /// Let go while the page turns. How far it is by then varies, the screenshot's name says whether
  /// it was still turning.
  func testReleasedWhileTurning() {
    for hold in [0.25, 0.35, 0.45] {
      open("board-columns-full")
      let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.4))
      at("Alpha").press(forDuration: 1, thenDragTo: edge, withVelocity: 800, thenHoldForDuration: hold)
      sleep(3)
      let order = state(after: "released after \(hold) s")
      let landing = app.staticTexts["landing"].label
      let inDoing = order == "Todo:Bravo,Charlie Doing:Foxtrot,Alpha Done:Delta,Echo"
      XCTAssertTrue(inDoing || order == "Todo:Bravo,Charlie,Alpha Doing:Foxtrot Done:Delta,Echo", order)
      XCTAssertEqual(app.staticTexts[inDoing ? "Doing" : "Todo"].firstMatch.frame.minX, 16, accuracy: 2, landing)
      checkLanding()
    }
  }

  /// Switched off two pages further on: back to the card's column, where nothing moved.
  func testColumnsLocked() {
    open("board-columns-lock")
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.4))
    at("Alpha").press(forDuration: 1, thenDragTo: edge, withVelocity: 500, thenHoldForDuration: 4)
    sleep(2)
    XCTAssertEqual(state(after: "columns locked"), "Todo:Alpha,Bravo,Charlie Doing: Done:Delta,Echo")
    XCTAssertEqual(app.staticTexts["events"].label, "lifted, locked, released")
    XCTAssertEqual(app.staticTexts["log"].label, "-")
    XCTAssertEqual(app.staticTexts["Todo"].firstMatch.frame.minX, 16, accuracy: 2)
  }
}
