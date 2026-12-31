import SwiftUI
import UIKit

/// On a text field: a tap outside it, in the same sheet or screen, ends its editing. Not a SwiftUI
/// gesture on the form, which would take the tap from the controls in it.
struct EndEditingOnTapOutside: ViewModifier {
  func body(content: Content) -> some View {
    content.background { OutsideTapMarkerView().allowsHitTesting(false) }
  }
}

/// Only watches: it never takes a touch from others, and gives way to scrolling and swipes. A touch
/// that stops a running scroll is one too: the list's pan takes it at once.
final class OutsideTap: UITapGestureRecognizer {
  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
}

/// Behind the field and as large as it.
final class OutsideTapMarker: UIView, UIGestureRecognizerDelegate {
  private var tap: OutsideTap?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if let tap { tap.view?.removeGestureRecognizer(tap) }
    tap = nil
    guard let window else { return }
    let tap = OutsideTap(target: self, action: #selector(tapped))
    tap.cancelsTouchesInView = false
    tap.delaysTouchesEnded = false
    tap.delegate = self
    window.addGestureRecognizer(tap)
    self.tap = tap
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let view = touch.view, editedField != nil else { return false }
    let ancestors = Array(sequence(first: view, next: { $0.superview }))
    // Menus and the edit menu are beside the screen in the window, and so are sheets above it.
    guard ancestors.contains(screen) else { return false }
    // A touch just beside the text is meant for it. One on a header is not, even if the field is
    // scrolled up behind it.
    let isOnTheList = list.map { ancestors.contains($0) } ?? true
    if isOnTheList, bounds.insetBy(dx: -10, dy: -10).contains(touch.location(in: self)) { return false }
    // Another field takes the focus over by itself.
    return !ancestors.contains { $0 is UITextInput }
  }

  @objc private func tapped() { editedField?.resignFirstResponder() }

  /// The marked field, while it is being edited.
  private var editedField: UIView? {
    guard let field = (list ?? screen).firstResponder, bounds.contains(field.convert(field.bounds, to: self).center) else { return nil }
    return field
  }

  /// The form or list that the field is in.
  private var list: UIScrollView? {
    sequence(first: self as UIView, next: { $0.superview }).lazy.compactMap { $0 as? UIScrollView }.first
  }

  /// All of the sheet or screen: the outermost view below the window.
  private var screen: UIView {
    var view: UIView = self
    while let next = view.superview, !(next is UIWindow) { view = next }
    return view
  }
}

private extension CGRect {
  var center: CGPoint { CGPoint(x: midX, y: midY) }
}

private extension UIView {
  /// This view or one inside it.
  var firstResponder: UIView? {
    if isFirstResponder { return self }
    for view in subviews {
      if let found = view.firstResponder { return found }
    }
    return nil
  }
}

private struct OutsideTapMarkerView: UIViewRepresentable {
  func makeUIView(context: Context) -> OutsideTapMarker {
    let marker = OutsideTapMarker()
    marker.isUserInteractionEnabled = false
    return marker
  }

  func updateUIView(_ marker: OutsideTapMarker, context: Context) {}
}
