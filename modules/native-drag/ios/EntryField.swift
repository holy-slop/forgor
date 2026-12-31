import SwiftUI
import UIKit

/// A text field for adding several things in a row, which never gives up the keyboard.
///
/// Return submits the text, but the line shows it until its row is there. So the text moves into
/// its row, and the cursor to the start of the line, in one frame.
struct EntryField: UIViewRepresentable {
  let controller: EntryFieldController
  let label: String
  let placeholder: String
  /// How many entries are listed. Each new one confirms a submission.
  let entries: Int
  /// The last submission that was dealt with, also if it added nothing.
  let handled: Int
  var initialText = ""
  var autocorrect = true
  var blurOnEmptyReturn = false
  /// The trimmed text and the submission's number, counted from 1.
  let onSubmit: (String, Int) -> Void
  /// What was typed and not submitted yet, on every edit.
  var onChangeText: (String) -> Void = { _ in }
  var onFocusChange: (Bool) -> Void = { _ in }

  func makeCoordinator() -> EntryFieldController { controller }

  func makeUIView(context: Context) -> UITextField { controller.makeField(initialText: initialText) }

  func updateUIView(_ field: UITextField, context: Context) {
    controller.showPlaceholder(placeholder)
    field.accessibilityLabel = label
    let autocorrection: UITextAutocorrectionType = autocorrect ? .default : .no
    if field.autocorrectionType != autocorrection { field.autocorrectionType = autocorrection }
    controller.blurOnEmptyReturn = blurOnEmptyReturn
    controller.onSubmit = onSubmit
    controller.onChangeText = onChangeText
    controller.onFocusChange = onFocusChange
    controller.setEnabled(context.environment.isEnabled)
    controller.confirm(entries: entries, handled: handled)
  }
}

/// Draws the submitted text in front of its own text, which no longer contains it. Taking it out of
/// `text` only when its row appears doesn't work: UIKit handles the keys that are still queued
/// inside such an assignment, so with fast typing the next Return submitted both texts as one.
final class SubmittedTextField: UITextField {
  private let label = UILabel()

  var submitted = "" {
    didSet {
      label.font = font
      label.text = submitted
      setNeedsLayout()
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    label.lineBreakMode = .byTruncatingHead
    addSubview(label)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /// A long text leaves room for the cursor and what is typed next.
  private func labelWidth(in bounds: CGRect) -> CGFloat {
    submitted.isEmpty ? 0 : min(label.intrinsicContentSize.width, max(bounds.width - 60, 0))
  }

  override func textRect(forBounds bounds: CGRect) -> CGRect {
    super.textRect(forBounds: bounds).divided(atDistance: labelWidth(in: bounds), from: .minXEdge).remainder
  }

  override func editingRect(forBounds bounds: CGRect) -> CGRect {
    super.editingRect(forBounds: bounds).divided(atDistance: labelWidth(in: bounds), from: .minXEdge).remainder
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    label.frame = CGRect(x: 0, y: 0, width: labelWidth(in: bounds), height: bounds.height)
  }
}

@MainActor
final class EntryFieldController: NSObject, UITextFieldDelegate {
  var blurOnEmptyReturn = false
  var onSubmit: (String, Int) -> Void = { _, _ in }
  var onChangeText: (String) -> Void = { _ in }
  var onFocusChange: (Bool) -> Void = { _ in }

  private weak var field: SubmittedTextField?
  private var placeholder = ""
  /// The field's text; nil before there was a field.
  private var typed: String?
  private var isEnabled = true
  private var entries = 0
  /// How many texts were submitted, and how many of them are not confirmed yet. Return can be
  /// pressed again before the first row is there, and that row must not release the second text.
  private var sent = 0
  private var open = 0
  /// How many weren't confirmed in time. Their rows can still come, and confirm no later text.
  private var late = 0

  private var link: CADisplayLink?
  private var followUntil: CFTimeInterval = 0
  private var scrolledAt: CFTimeInterval = 0

  /// SwiftUI may make the view again, for example when its row was scrolled away: the text is kept.
  func makeField(initialText: String) -> SubmittedTextField {
    let field = SubmittedTextField()
    field.font = .preferredFont(forTextStyle: .body)
    field.adjustsFontForContentSizeCategory = true
    field.autocapitalizationType = .none
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    field.setContentHuggingPriority(.required, for: .vertical)
    field.delegate = self
    field.addTarget(self, action: #selector(edited), for: .editingChanged)
    let text = typed ?? initialText
    field.text = text
    field.isEnabled = isEnabled
    typed = text
    self.field = field
    return field
  }

  func clear() {
    handOver()
    field?.text = ""
    typed = field?.text ?? ""
  }

  /// Not behind a submitted text.
  func showPlaceholder(_ text: String) {
    placeholder = text
    guard let field else { return }
    field.placeholder = field.submitted.isEmpty ? text : nil
  }

  /// Disabled, it refuses keys and Return at once, also those that UIKit still has queued, and
  /// keeps its text. The keyboard goes after SwiftUI's update, because that calls `onFocusChange`.
  func setEnabled(_ enabled: Bool) {
    guard enabled != isEnabled else { return }
    isEnabled = enabled
    DispatchQueue.main.async { [weak self] in
      guard let self, let field else { return }
      if !isEnabled { field.resignFirstResponder() }
      field.isEnabled = isEnabled
    }
  }

  func blur() { field?.resignFirstResponder() }

  // MARK: Submitting

  func textFieldShouldReturn(_ field: UITextField) -> Bool {
    guard isEnabled else { return false }
    let raw = field.text ?? ""
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      if blurOnEmptyReturn { field.resignFirstResponder() }
      return false
    }
    self.field?.submitted = raw
    field.placeholder = nil
    // Safe here: Return is a queued key itself, the next ones wait for it. Should one not, it's kept.
    field.text = ""
    typed = field.text ?? ""
    sent += 1
    open += 1
    let number = sent
    onSubmit(text, number)
    follow(for: 0.6)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      guard let self, self.sent == number else { return }
      late += open
      open = 0
      handOver()
    }
    return false
  }

  /// A submission is confirmed by its row or by its number, whichever is there first.
  func confirm(entries: Int, handled: Int) {
    let added = max(entries - self.entries, 0)
    self.entries = entries
    let overdue = min(added, late)
    open = max(min(open - (added - overdue), sent - handled), 0)
    late = max(min(late - overdue, sent - handled - open), 0)
    if open == 0 { handOver() }
  }

  /// The submitted text's row is there.
  private func handOver() {
    guard let field, !field.submitted.isEmpty else { return }
    field.submitted = ""
    showPlaceholder(placeholder)
  }

  // MARK: Typing

  func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString: String) -> Bool {
    isEnabled
  }

  @objc func edited(_ field: UITextField) {
    let text = field.text ?? ""
    typed = text
    onChangeText(text)
  }

  func textFieldDidBeginEditing(_ field: UITextField) {
    onFocusChange(true)
    follow(for: 1)
  }

  func textFieldDidEndEditing(_ field: UITextField) { onFocusChange(false) }

  // MARK: Staying in sight

  /// For a while, keeps the field above the keyboard with room for one more row, so that the cursor
  /// stays in sight when a new row pushes the field down.
  private func follow(for seconds: CFTimeInterval) {
    followUntil = CACurrentMediaTime() + seconds
    guard link == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(scrollIntoSight))
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  @objc private func scrollIntoSight() {
    let now = CACurrentMediaTime()
    guard now < followUntil, let field, field.isFirstResponder else {
      link?.invalidate()
      link = nil
      return
    }
    // An animated scroll takes about 0.3 s.
    guard let scroll = scrollView(around: field), !scroll.isDragging, now - scrolledAt > 0.3 else { return }
    let row = field.convert(field.bounds, to: scroll).insetBy(dx: 0, dy: -10)
    let insets = scroll.adjustedContentInset
    let visible = scroll.bounds.inset(by: insets)
    let bottom = scroll.contentSize.height + insets.bottom - scroll.bounds.height
    let offset = min(row.maxY + row.height - visible.height - insets.top, bottom)
    guard offset > scroll.contentOffset.y + 1 else { return }
    scrolledAt = now
    scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: offset), animated: true)
  }

  private func scrollView(around field: UITextField) -> UIScrollView? {
    for case let scroll as UIScrollView in sequence(first: field as UIView, next: { $0.superview }) { return scroll }
    return nil
  }
}
