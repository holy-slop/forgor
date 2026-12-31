import UIKit
import XCTest

@MainActor
final class OutsideTapTests: XCTestCase {
  private var window: UIWindow!

  override func setUp() async throws {
    window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
  }

  private var taps: [OutsideTap] { window.gestureRecognizers?.compactMap { $0 as? OutsideTap } ?? [] }

  func testOnlyWhileTheFieldIsThere() {
    let sheet = UIView()
    let marker = OutsideTapMarker()
    sheet.addSubview(marker)
    XCTAssertEqual(taps.count, 0)
    window.addSubview(sheet)
    XCTAssertEqual(taps.count, 1)
    marker.removeFromSuperview()
    XCTAssertEqual(taps.count, 0, "the field went")
    sheet.addSubview(marker)
    XCTAssertEqual(taps.count, 1)
    sheet.removeFromSuperview()
    XCTAssertEqual(taps.count, 0, "the sheet went")
  }

  func testStopsNoOtherGesture() throws {
    window.addSubview(OutsideTapMarker())
    let tap = try XCTUnwrap(taps.first)
    XCTAssertFalse(tap.cancelsTouchesInView || tap.delaysTouchesBegan || tap.delaysTouchesEnded)
    for other in [UITapGestureRecognizer(), UILongPressGestureRecognizer(), UIPanGestureRecognizer()] {
      XCTAssertFalse(tap.canPrevent(other))
      XCTAssertEqual(tap.canBePrevented(by: other), other is UIPanGestureRecognizer)
    }
  }
}
