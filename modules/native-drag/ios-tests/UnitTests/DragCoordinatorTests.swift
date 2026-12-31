import UIKit
import XCTest

/// When a dropped row has arrived.
@MainActor
final class DragCoordinatorTests: XCTestCase {
  private var drag: DragCoordinator!

  override func setUp() async throws {
    drag = DragCoordinator()
    drag.update(Outline(ids: ["Alpha", "Bravo", "Charlie"]), of: "Todo")
    drag.update(Outline(ids: ["Delta"]), of: "Done")
  }

  private func hasArrived(_ id: String, in target: String, since old: Outline?) -> Bool {
    drag.hasArrived(id, in: target, from: "Todo", since: old)
  }

  func testInAnotherCollection() {
    let old = drag.outlines["Todo"]
    XCTAssertFalse(hasArrived("Alpha", in: "Done", since: old))
    // A sync just after the drop.
    drag.update(Outline(ids: ["Delta", "Echo"]), of: "Done")
    drag.update(Outline(ids: ["Alpha", "Bravo"]), of: "Todo")
    XCTAssertFalse(hasArrived("Alpha", in: "Done", since: old))
    // The two columns can be updated one after the other.
    drag.update(Outline(ids: ["Bravo"]), of: "Todo")
    XCTAssertFalse(hasArrived("Alpha", in: "Done", since: old))
    drag.update(Outline(ids: ["Delta", "Alpha", "Echo"]), of: "Done")
    XCTAssertTrue(hasArrived("Alpha", in: "Done", since: old))
  }

  func testInItsOwnCollection() {
    let old = drag.outlines["Todo"]
    drag.update(Outline(ids: ["Delta", "Echo"]), of: "Done")
    drag.update(Outline(ids: ["Alpha", "Bravo", "Charlie", "Foxtrot"]), of: "Todo")
    XCTAssertFalse(hasArrived("Alpha", in: "Todo", since: old))
    drag.update(Outline(ids: ["Bravo", "Alpha", "Charlie", "Foxtrot"]), of: "Todo")
    XCTAssertTrue(hasArrived("Alpha", in: "Todo", since: old))
  }

  func testOnlyItsLevelChanged() {
    let old = drag.outlines["Todo"]
    drag.update(Outline(ids: ["Alpha", "Bravo", "Charlie"], depths: [0, 1, 0]), of: "Todo")
    XCTAssertTrue(hasArrived("Bravo", in: "Todo", since: old))
  }

  /// A sync can add or remove the very row that the lifted one was in front of.
  func testOnlyItsNeighbourChanged() {
    let old = drag.outlines["Todo"]
    drag.update(Outline(ids: ["Alpha", "Xray", "Bravo", "Charlie"]), of: "Todo")
    XCTAssertFalse(hasArrived("Alpha", in: "Todo", since: old), "added")
    drag.update(Outline(ids: ["Alpha", "Charlie"]), of: "Todo")
    XCTAssertFalse(hasArrived("Alpha", in: "Todo", since: old), "removed")
    drag.update(Outline(ids: ["Charlie", "Alpha"]), of: "Todo")
    XCTAssertTrue(hasArrived("Alpha", in: "Todo", since: old))
  }

  private func stays(_ id: String, at landing: Landing?, in collection: String, liftedFrom: Place) throws -> Bool {
    drag.stays(id, at: Place(collection: collection, landing: try XCTUnwrap(landing)), liftedFrom: liftedFrom)
  }

  func testStaysInItsPlace() throws {
    let home = Place(collection: "Todo", landing: Landing(before: "Bravo", depth: 0))
    XCTAssertTrue(try stays("Alpha", at: home.landing, in: "Todo", liftedFrom: home))
    XCTAssertFalse(try stays("Alpha", at: Landing(before: "Charlie", depth: 0), in: "Todo", liftedFrom: home))
    XCTAssertFalse(try stays("Alpha", at: Landing(before: nil, depth: 0), in: "Done", liftedFrom: home))
    XCTAssertFalse(try stays("Bravo", at: Landing(before: "Charlie", parent: "Alpha", depth: 1), in: "Todo",
      liftedFrom: Place(collection: "Todo", landing: Landing(before: "Charlie", depth: 0))), "another level")
  }

  /// Neither the place it was lifted from nor the one it has now is a move.
  func testStaysAfterASync() throws {
    let home = Place(collection: "Todo", landing: Landing(before: "Bravo", depth: 0))
    drag.update(Outline(ids: ["Alpha", "Xray", "Bravo", "Charlie"]), of: "Todo")
    XCTAssertTrue(try stays("Alpha", at: home.landing, in: "Todo", liftedFrom: home), "a row was added")
    XCTAssertTrue(try stays("Alpha", at: drag.outlines["Todo"]?.place(of: "Alpha"), in: "Todo", liftedFrom: home))
    XCTAssertEqual(drag.collection(of: "Alpha", last: "Todo"), "Todo")

    drag.update(Outline(ids: ["Xray", "Bravo", "Charlie"]), of: "Todo")
    drag.update(Outline(ids: ["Delta", "Alpha", "Echo"]), of: "Done")
    XCTAssertTrue(try stays("Alpha", at: home.landing, in: "Todo", liftedFrom: home), "it was moved away")
    XCTAssertTrue(try stays("Alpha", at: Landing(before: "Echo", depth: 0), in: "Done", liftedFrom: home))
    XCTAssertFalse(try stays("Alpha", at: Landing(before: "Delta", depth: 0), in: "Done", liftedFrom: home))
    XCTAssertFalse(try stays("Alpha", at: Landing(before: "Charlie", depth: 0), in: "Todo", liftedFrom: home))
    XCTAssertEqual(drag.collection(of: "Alpha", last: "Todo"), "Done")
  }

  /// A removed row's view can stay on screen for a moment. Nothing can land beside it.
  func testMarkerOfARemovedRow() throws {
    let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
    for (id, collection) in [("Alpha", "Todo"), ("Zulu", "Todo"), ("Alpha", "Done"), (nil, "Done")] {
      let marker = DragMarker()
      marker.id = id
      marker.collection = collection
      window.addSubview(marker)
      drag.markers.add(marker)
    }
    let live = drag.liveMarkers.map { "\($0.collection) \($0.id ?? "zone")" }
    XCTAssertEqual(live.sorted(), ["Done zone", "Todo Alpha"])
  }
}
