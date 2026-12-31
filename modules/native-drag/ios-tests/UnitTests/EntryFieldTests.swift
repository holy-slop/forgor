import UIKit
import XCTest

/// Which text leaves the field when. The UI tests can't time a second Return to fall between a
/// submission and its row.
@MainActor
final class EntryFieldTests: XCTestCase {
  private var controller: EntryFieldController!
  private var field: SubmittedTextField!
  private var submitted: [String] = []
  private var typed: [String] = []
  private var queuedKey: String?

  override func setUp() async throws {
    controller = EntryFieldController()
    field = controller.makeField(initialText: "")
    controller.onSubmit = { [unowned self] text, _ in submitted.append(text) }
    controller.onChangeText = { [unowned self] in typed.append($0) }
  }

  private func type(_ text: String) {
    field.text = (field.text ?? "") + text
    controller.edited(field)
  }

  /// What the line shows.
  private var shown: String { field.submitted + (field.text ?? "") }

  private func pressReturn() { _ = controller.textFieldShouldReturn(field) }

  func testTextStaysUntilItsRowIsThere() {
    type("milk")
    pressReturn()
    XCTAssertEqual(shown, "milk")
    type("eg")
    XCTAssertEqual(shown, "milkeg")
    controller.confirm(entries: 1, handled: 1)
    XCTAssertEqual(shown, "eg")
    XCTAssertEqual(typed, ["milk", "eg"], "only what follows the submitted text, and once")
  }

  /// The first text's row must not release the second text.
  func testSecondReturnBeforeTheFirstRow() {
    type("milk")
    pressReturn()
    type("milk")
    pressReturn()
    XCTAssertEqual(submitted, ["milk", "milk"])
    XCTAssertEqual(shown, "milk", "the first text is handed over at once")
    controller.confirm(entries: 1, handled: 1)
    XCTAssertEqual(shown, "milk")
    type("eggs")
    pressReturn()
    controller.confirm(entries: 2, handled: 2)
    XCTAssertEqual(shown, "eggs")
    controller.confirm(entries: 3, handled: 3)
    XCTAssertEqual(shown, "")
    XCTAssertEqual(submitted, ["milk", "milk", "eggs"])
  }

  /// The accent belongs to the new text, not to the submitted one's last character.
  func testAccentRightAfterTheSubmittedText() {
    type("cafe")
    pressReturn()
    type("\u{301}")
    type("x")
    XCTAssertEqual(typed.last, "\u{301}x")
    controller.confirm(entries: 1, handled: 1)
    XCTAssertEqual(shown, "\u{301}x")
    XCTAssertEqual(submitted, ["cafe"])
  }

  func testRowsAloneConfirm() {
    type("milk")
    pressReturn()
    type("eggs")
    pressReturn()
    controller.confirm(entries: 1, handled: 0)
    XCTAssertEqual(shown, "eggs")
    controller.confirm(entries: 2, handled: 0)
    XCTAssertEqual(shown, "")
  }

  func testConfirmedWithoutARow() {
    type("dup")
    pressReturn()
    controller.confirm(entries: 0, handled: 1)
    XCTAssertEqual(shown, "")
  }

  func testNeverConfirmed() async throws {
    type("milk")
    pressReturn()
    type("eg")
    try await Task.sleep(for: .milliseconds(800))
    XCTAssertEqual(shown, "eg")
  }

  /// Backspace, autocorrection and the next Return can't reach a text that isn't in the field.
  func testSubmittedTextIsNotInTheField() {
    type("milk")
    pressReturn()
    XCTAssertEqual(field.text, "")
    pressReturn()
    XCTAssertEqual(submitted, ["milk"])
  }

  /// The next text starts where the submitted one ends, and the placeholder isn't behind them.
  func testLayout() {
    controller.showPlaceholder("Add Subtask")
    field.frame = CGRect(x: 0, y: 0, width: 300, height: 24)
    let start = field.editingRect(forBounds: field.bounds).minX
    type("milk")
    pressReturn()
    let width = ("milk" as NSString).size(withAttributes: [.font: field.font!]).width
    XCTAssertEqual(field.editingRect(forBounds: field.bounds).minX, start + width, accuracy: 1)
    XCTAssertNil(field.placeholder)
    controller.confirm(entries: 1, handled: 1)
    XCTAssertEqual(field.editingRect(forBounds: field.bounds).minX, start)
    XCTAssertEqual(field.placeholder, "Add Subtask")
    type(String(repeating: "long ", count: 40))
    pressReturn()
    XCTAssertGreaterThanOrEqual(field.editingRect(forBounds: field.bounds).width, 50, "room to type after a long text")
  }

  func testClear() {
    type("mil")
    controller.clear()
    XCTAssertEqual(shown, "")
    pressReturn()
    XCTAssertEqual(submitted, [])
    type("milk")
    pressReturn()
    controller.clear()
    XCTAssertEqual(shown, "")
  }

  /// Its own row, half a second late, must not release the next text.
  func testRowAfterTheTimeLimit() async throws {
    type("milk")
    pressReturn()
    try await Task.sleep(for: .milliseconds(700))
    XCTAssertEqual(shown, "")
    type("eggs")
    pressReturn()
    controller.confirm(entries: 1, handled: 1)
    XCTAssertEqual(shown, "eggs")
    controller.confirm(entries: 2, handled: 2)
    XCTAssertEqual(shown, "")
  }

  /// The late one added nothing: then the next row is the next text's.
  func testNoRowAfterTheTimeLimit() async throws {
    type("dup")
    pressReturn()
    try await Task.sleep(for: .milliseconds(700))
    type("eggs")
    pressReturn()
    controller.confirm(entries: 0, handled: 1)
    XCTAssertEqual(shown, "eggs")
    controller.confirm(entries: 1, handled: 2)
    XCTAssertEqual(shown, "")
  }

  /// UIKit can handle the next key while Return empties the field.
  func testKeyInsideReturn() {
    type("milk")
    queuedKey = "e"
    let observation = field.observe(\.text) { [unowned self] field, _ in
      MainActor.assumeIsolated {
        guard field.text?.isEmpty != false, let key = queuedKey else { return }
        queuedKey = nil
        field.text = key
      }
    }
    pressReturn()
    observation.invalidate()
    XCTAssertEqual(submitted, ["milk"])
    XCTAssertEqual(field.text, "e")
    XCTAssertEqual(controller.makeField(initialText: "").text, "e", "the text is kept when SwiftUI makes the field again")
  }

  /// Whatever UIKit still has queued: no key and no Return gets through.
  func testDisabled() {
    let delegate: UITextFieldDelegate = controller
    let end = NSRange(location: 3, length: 0)
    type("mil")
    controller.setEnabled(false)
    XCTAssertEqual(delegate.textField?(field, shouldChangeCharactersIn: end, replacementString: "k") ?? true, false)
    pressReturn()
    XCTAssertEqual(submitted, [])
    XCTAssertEqual(shown, "mil")
    controller.setEnabled(true)
    XCTAssertEqual(delegate.textField?(field, shouldChangeCharactersIn: end, replacementString: "k") ?? true, true)
    type("k")
    pressReturn()
    XCTAssertEqual(submitted, ["milk"])
  }

  /// SwiftUI disables the field during an update, in which `onFocusChange` must not change state.
  func testDisabledWhileFocused() async throws {
    let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
    window.rootViewController = UIViewController()
    window.rootViewController?.view.addSubview(field)
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    var focus: [Bool] = []
    controller.onFocusChange = { focus.append($0) }
    type("mil")
    XCTAssertTrue(field.becomeFirstResponder())
    controller.setEnabled(false)
    XCTAssertEqual(focus, [true], "not inside the update")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(focus, [true, false])
    XCTAssertFalse(field.isFirstResponder)
    XCTAssertFalse(field.isEnabled)
    XCTAssertFalse(controller.makeField(initialText: "").isEnabled)
    XCTAssertEqual(shown, "mil")
    controller.setEnabled(true)
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertTrue(controller.makeField(initialText: "").isEnabled)
  }
}
