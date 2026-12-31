import XCTest

/// Typing into the entry field with the software keyboard.
final class EntryTests: XCTestCase {
  private var app = XCUIApplication()
  private var field: XCUIElement { app.textFields["entry"] }

  override func setUp() { continueAfterFailure = false }

  private func open(_ scene: String, _ arguments: [String] = []) {
    app = XCUIApplication()
    app.launchArguments = ["-scene", scene] + arguments
    app.launch()
    XCTAssertTrue(field.waitForExistence(timeout: 120))
    field.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 30))
  }

  private func waitFor(_ identifier: String, _ expected: String, line: UInt = #line) {
    let label = app.staticTexts[identifier]
    let reached = label.wait(for: \.label, toEqual: expected, timeout: 10)
    XCTAssertTrue(reached, "\(identifier) is \(label.label), not \(expected)", line: line)
  }

  /// XCTest reports an empty field's value as "" or as its placeholder.
  private func checkEmpty(line: UInt = #line) {
    let value = field.value as? String ?? ""
    XCTAssertTrue(["", "Add Subtask"].contains(value), "the field holds \(value)", line: line)
  }

  private func shoot(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  func testSteady() {
    open("entry")
    var rows: [String] = []
    for text in ["test", "a", "b", "c", "d"] {
      field.typeText(text)
      waitFor("typed", "typed \(text)")
      field.typeText("\n")
      rows.append(text)
      waitFor("state", rows.joined(separator: ","))
      checkEmpty()
    }
    shoot("entry steady")
    waitFor("log", "focused, hidden 0")
    XCTAssertTrue(app.keyboards.firstMatch.exists)
  }

  func testFast() {
    open("entry")
    field.typeText("milk\neggs\nmilk\nbread\n")
    waitFor("state", "milk,eggs,milk,bread")
    checkEmpty()
    waitFor("log", "focused, hidden 0")
    shoot("entry fast")
  }

  /// 100 different texts as fast as XCTest types, with rows that come at once, after 100 ms, or
  /// anywhere up to 0.6 s. A text that comes back or gets lost shows up as a row that isn't typed.
  func testFastManyTimes() {
    let texts = """
      milk eggs bread butter cheese apple pear plum grape lemon rice pasta salt sugar flour honey \
      tea coffee juice water soap towel brush paper pencil book lamp chair table door window garden \
      river stone cloud rain snow wind fire earth horse sheep goat duck goose mouse tiger lion bear \
      wolf red green blue white black brown pink gold silver iron one two three four five six seven \
      eight nine ten walk run jump swim climb read write sing dance play north south east west left \
      right spring summer autumn winter monday friday morning evening night bridge road train plane ship
      """.split(separator: " ").map(String.init)
    for delays in ["0", "100", "0,200,16,600,50,8,120,33,350,80"] {
      open("entry-stress", ["-delays", delays])
      for start in stride(from: 0, to: texts.count, by: 20) {
        field.typeText(texts[start..<min(start + 20, texts.count)].map { $0 + "\n" }.joined())
      }
      _ = app.staticTexts["log"].wait(for: \.label, toEqual: "\(texts.count)", timeout: 15)
      let rows = app.staticTexts["state"].label.split(separator: ",").map(String.init)
      let wrong = rows.filter { !texts.contains($0) }
      print("Delays \(delays): \(rows.count) of \(texts.count) rows, wrong: \(wrong)")
      XCTAssertEqual(rows, texts, "delays \(delays), wrong: \(wrong)")
      checkEmpty()
    }
  }

  /// Corrected or not, a text comes once and nothing of it stays behind.
  func testAutocorrection() {
    open("entry")
    field.typeText("teh\n")
    field.typeText("wierd\n")
    sleep(2)
    let rows = app.staticTexts["state"].label.lowercased().split(separator: ",").map(String.init)
    XCTAssertEqual(rows.count, 2, "\(rows)")
    XCTAssertTrue(["teh", "the"].contains(rows.first ?? "") && ["wierd", "weird"].contains(rows.last ?? ""), "\(rows)")
    checkEmpty()
  }

  /// Disabled like the details sheet's form: the keyboard goes, the text stays.
  func testDisabledWhileFocused() {
    open("entry-lock")
    field.typeText("mil")
    waitFor("typed", "typed mil")
    app.buttons["Lock"].tap()
    waitFor("log", "blurred, hidden 1")
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
    XCTAssertFalse(field.isEnabled)
    XCTAssertEqual(field.value as? String, "mil")
    shoot("entry disabled")
    app.buttons["Unlock"].tap()
    XCTAssertTrue(field.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    field.tap()
    field.typeText("k\n")
    waitFor("state", "milk")
    waitFor("refused", "refused none")
    checkEmpty()
  }

  /// Disabled with keys still queued: none of them submits a text that would be refused.
  func testDisabledWhileTyping() {
    let words = "milk eggs bread butter cheese apple pear plum grape lemon rice pasta salt sugar".split(separator: " ").map(String.init)
    let texts = words + words
    open("entry-lock", ["-lockAfter", "3"])
    field.typeText(texts.map { $0 + "\n" }.joined())
    waitFor("log", "blurred, hidden 1")
    sleep(1)
    waitFor("refused", "refused none")
    let rows = app.staticTexts["state"].label.split(separator: ",").map(String.init)
    let value = field.value as? String ?? ""
    let left = value == "Add Subtask" ? "" : value
    print("Disabled after \(rows), left in the field: \(left)")
    XCTAssertEqual(rows, Array(texts.prefix(rows.count)))
    XCTAssertTrue(rows.count < texts.count && texts[rows.count].hasPrefix(left), "\(rows), then \(left)")
  }

  func testNothingAdded() {
    open("entry")
    field.typeText("dup\n")
    sleep(1)
    checkEmpty()
    field.typeText("milk\n")
    waitFor("state", "milk")
    checkEmpty()
  }

  func testEmptyReturn() {
    open("entry")
    field.typeText("\n")
    sleep(1)
    waitFor("log", "focused, hidden 0")
    XCTAssertTrue(app.keyboards.firstMatch.exists)

    open("entry-blur")
    field.typeText("milk\n")
    waitFor("state", "milk")
    waitFor("log", "focused, hidden 0")
    field.typeText("\n")
    waitFor("log", "blurred, hidden 1")
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
    waitFor("state", "milk")
  }
}
