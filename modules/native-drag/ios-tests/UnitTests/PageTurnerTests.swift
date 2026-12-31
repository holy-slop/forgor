import UIKit
import XCTest

/// Pages that change their mind right after a turn began, when the offset hasn't moved yet.
@MainActor
final class PageTurnerTests: XCTestCase {
  private let width: CGFloat = 390
  private var window: UIWindow!
  private var scroll: UIScrollView!
  private var pages: PageTurner!

  override func setUp() async throws {
    let frame = CGRect(x: 0, y: 0, width: width, height: 800)
    window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
    scroll = UIScrollView(frame: frame)
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.isPagingEnabled = true
    scroll.contentSize = CGSize(width: 3 * width, height: 800)
    window.addSubview(scroll)
    window.isHidden = false
    pages = PageTurner()
    pages.start(scroll)
  }

  override func tearDown() async throws { window.isHidden = true }

  /// Holds a row at the right edge until the turn to the second page has just begun.
  private func beginTurn() {
    pages.hold(at: width - 1, width: width)
    wait(0.3)
    pages.hold(at: width - 1, width: width)
    XCTAssertEqual(scroll.contentOffset.x, 0)
    XCTAssertTrue(pages.isTurning)
  }

  private func wait(_ seconds: TimeInterval) { RunLoop.current.run(until: Date() + seconds) }

  func testTurns() {
    beginTurn()
    wait(2)
    XCTAssertEqual(scroll.contentOffset.x, width)
    XCTAssertFalse(pages.isTurning)
  }

  func testSettleOnTheOldPage() {
    beginTurn()
    XCTAssertEqual(pages.settle(at: width / 2), 0)
    wait(2)
    XCTAssertEqual(scroll.contentOffset.x, 0)
  }

  func testTurnBackAtOnce() {
    beginTurn()
    pages.turnBack()
    wait(2)
    XCTAssertEqual(scroll.contentOffset.x, 0)
  }

  /// The lists on the pages, also below something that covers them.
  func testListAtAPoint() {
    let lists = (0..<3).map { UITableView(frame: CGRect(x: CGFloat($0) * width, y: 100, width: width, height: 700)) }
    for list in lists {
      // As in SwiftUI: views in between, whose own size says nothing.
      let page = UIView()
      page.addSubview(list)
      scroll.addSubview(page)
    }
    let cover = UIButton(frame: CGRect(x: 0, y: 700, width: width, height: 100))
    window.addSubview(cover)
    let point = CGPoint(x: width / 2, y: 750)
    XCTAssertIdentical(window.hitTest(point, with: nil), cover)
    XCTAssertIdentical(pages.list(at: point), lists[0])
    XCTAssertNil(pages.list(at: CGPoint(x: width / 2, y: 50)), "above the list")
    XCTAssertIdentical(lists[0].list(at: point), lists[0])
    XCTAssertNil(lists[1].list(at: point), "on another page")
    scroll.contentOffset.x = width
    XCTAssertIdentical(pages.list(at: point), lists[1])
  }

  func testHasMoved() {
    XCTAssertFalse(pages.hasMoved)
    beginTurn()
    XCTAssertTrue(pages.hasMoved)
    _ = pages.settle(at: width / 2)
    XCTAssertFalse(pages.hasMoved, "back before it began")
    scroll.contentOffset.x = 0.4 * width
    pages.start(scroll)
    XCTAssertTrue(pages.hasMoved, "stopped halfway")
    pages.start(nil)
    XCTAssertFalse(pages.hasMoved)
  }

  private func beginTurnAndMove() {
    beginTurn()
    let deadline = Date() + 1
    while scroll.contentOffset.x < 40, Date() < deadline { wait(0.01) }
  }

  /// The column ends where `settle` says.
  func testSettleHalfway() {
    beginTurnAndMove()
    let offset = scroll.contentOffset.x
    XCTAssertEqual(pages.settle(at: width - offset / 2), offset - width)
    wait(2)
    XCTAssertEqual(scroll.contentOffset.x, width)
  }

  func testTurnBackHalfway() {
    beginTurnAndMove()
    pages.turnBack()
    wait(2)
    XCTAssertEqual(scroll.contentOffset.x, 0)
  }
}
