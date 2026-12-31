import SwiftUI

/// The scene to show: `-scene nest|long|long-covered|lock|disabled|steps|
/// board-list|board-list-full|board-columns|board-columns-full|board-columns-lock|entry|entry-blur|entry-lock|entry-stress|tags|form`.
@main
struct HostApp: App {
  var body: some Scene {
    WindowGroup {
      let scene = UserDefaults.standard.string(forKey: "scene") ?? "nest"
      switch scene {
      case "board-list": BoardScene(paged: false)
      case "board-list-full": BoardScene(paged: false, doing: ["Foxtrot"])
      case "board-columns": BoardScene(paged: true)
      case "board-columns-full": BoardScene(paged: true, doing: ["Foxtrot"])
      case "board-columns-lock": BoardScene(paged: true, locks: true)
      case "tags": TagScene()
      case "form": FormScene()
      case "entry": EntryScene(blurOnEmptyReturn: false)
      case "entry-lock": EntryScene(blurOnEmptyReturn: false, locks: true)
      case "entry-stress": EntryStressScene()
      case "entry-blur": EntryScene(blurOnEmptyReturn: true)
      default: NestScene(scene: scene)
      }
    }
  }
}

/// What the tests read: the data, and the last thing that happened to it.
struct StateLine: View {
  let text: String
  let log: String

  var body: some View {
    VStack(alignment: .leading) {
      Text(text).font(.caption).lineLimit(2).accessibilityIdentifier("state")
      Text(log).font(.caption2).accessibilityIdentifier("log")
    }
  }
}

/// Switches dragging off 3 s after a row is lifted. Counted from there, not from the launch: how
/// long XCTest takes to touch the row varies by seconds.
@MainActor @Observable
final class Lock {
  private(set) var enabled = true
  private(set) var events: [String] = []

  func liftChanged(_ lifted: [String]) {
    events.append(lifted.isEmpty ? "released" : "lifted")
    guard !lifted.isEmpty else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in
      events.append("locked")
      enabled = false
    }
  }
}

/// Inside the drag container: compares where a dropped row flew to with where the row itself is
/// once everything has settled. "off 0.0 0.0" is a drop without a jump. A row that changed its
/// level is 30 pt per level off to the side, because its indent is inside the row.
struct LandingLine: View {
  @State private var text = "-"
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  var body: some View {
    Text(text).font(.caption2).allowsHitTesting(false).accessibilityIdentifier("landing")
      .onChange(of: drag?.dropped ?? false) { _, dropped in if dropped { compare() } }
  }

  private func compare() {
    guard let drag, let lift = drag.dragger.lift else { return }
    // The end of its animation.
    let preview = lift.preview.frame
    let turning = drag.dragger.pages.isTurning ? " while turning" : ""
    text = "-"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      guard let row = drag.markers.allObjects.first(where: { $0.isLive && $0.id == lift.id })?.frameInWindow else {
        text = "gone"
        return
      }
      text = String(format: "off %.1f %.1f", preview.minX - row.minX, preview.minY - row.minY) + turning
    }
  }
}

/// What the lock did, and in which order.
struct LockLine: View {
  let lock: Lock

  var body: some View {
    Text(lock.events.joined(separator: ", ")).font(.caption2).accessibilityIdentifier("events")
  }
}

/// Inside the drag container.
struct LiftObserver: View {
  let changed: @MainActor ([String]) -> Void
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  var body: some View {
    Color.clear.allowsHitTesting(false).onChange(of: drag?.lifted ?? []) { _, lifted in changed(lifted) }
  }
}

func describe(_ move: DragMove) -> String {
  let parent = move.parent.map { "under \($0), " } ?? ""
  return "\(move.id) -> \(parent)before \(move.before ?? "end") in \(move.collection)"
}

// MARK: Task list

struct NestScene: View {
  let scene: String
  @State private var rows: [(id: String, depth: Int)]
  @State private var log = "-"
  @State private var lock = Lock()

  init(scene: String) {
    self.scene = scene
    let ids = scene.hasPrefix("long") ? (1...60).map { "Row \($0)" } : ["Apple", "Banana", "Cherry", "Date", "Elder", "Fig"]
    _rows = State(initialValue: ids.map { ($0, 0) })
  }

  var body: some View {
    VStack {
      StateLine(text: rows.map { String(repeating: ">", count: $0.depth) + $0.id }.joined(separator: " "), log: log)
      if scene == "lock" { LockLine(lock: lock) }
      if scene == "long-covered" {
        // Forgor's + bubble and page dots.
        ZStack(alignment: .bottomTrailing) {
          list
          Text("dots").padding(.horizontal, 10).padding(.vertical, 6).glassEffect(.regular, in: .capsule)
            .frame(maxWidth: .infinity, alignment: .bottom).padding(.bottom, 24)
          Button { log = "button" } label: {
            Image(systemName: "plus").font(.system(size: 24)).foregroundStyle(.white).frame(width: 40, height: 40)
          }
          .buttonStyle(.glassProminent).buttonBorderShape(.circle).tint(.orange)
          .accessibilityIdentifier("bubble").padding(.trailing, 20).padding(.bottom, 12)
        }
      } else {
        list
      }
    }
  }

  private var list: some View {
    List {
      DragRows(collection: "list", outline: Outline(ids: rows.map(\.id), depths: rows.map(\.depth))) { id in
        HStack {
          // A button, like Forgor's titles.
          Button { log = "tap \(id)" } label: {
            Text(id).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
          }
          .buttonStyle(.plain)
          if scene == "steps" { StepButtons(id: id) }
        }
        .padding(.vertical, 2)
        .padding(.leading, CGFloat(rows.first { $0.id == id }?.depth ?? 0) * 30)
        .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
        .swipeActions(edge: .leading) { Button("Indent") { log = "indent \(id)" } }
      }
    }
    .listStyle(.plain)
    .overlay { if scene == "lock" { LiftObserver(changed: lock.liftChanged) } }
    .overlay(alignment: .bottomTrailing) { LandingLine() }
    .modifier(DragContainer(nesting: true, enabled: scene != "disabled" && lock.enabled) { apply($0) })
  }

  private func apply(_ move: DragMove) {
    log = describe(move)
    guard let from = rows.firstIndex(where: { $0.id == move.id }) else { return }
    let parent = rows.first { $0.id == move.parent }
    let depth = parent.map { $0.depth + 1 } ?? 0
    let end = rows[(from + 1)...].firstIndex { $0.depth <= rows[from].depth } ?? rows.count
    let block = rows[from..<end].map { (id: $0.id, depth: $0.depth - rows[from].depth + depth) }
    rows.removeSubrange(from..<end)
    let below = rows.firstIndex { $0.id == move.before }
    rows.insert(contentsOf: block, at: below ?? rows.count)
  }
}

/// XCTest can't start a custom accessibility action, so these do what a row's Move Up and Move Down do.
struct StepButtons: View {
  let id: String
  @Environment(DragCoordinator.self) private var drag: DragCoordinator?

  var body: some View {
    Button("Up \(id)") { drag?.step(id, in: "list", by: -1) }.buttonStyle(.borderless)
    Button("Down \(id)") { drag?.step(id, in: "list", by: 1) }.buttonStyle(.borderless)
  }
}

// MARK: Board

/// Like Forgor's board, with its row heights: an empty column has a "No cards" row, which takes drops in the list. The
/// moved card is there `-applyAfter` ms after the drop, as slow as JavaScript. In the list a sync comes
/// 1 s after a lift: `-sync move` moves Alpha to the end of Done, `-sync insert` adds Golf after Alpha.
struct BoardScene: View {
  let paged: Bool
  let locks: Bool
  @State private var columns: [(id: String, cards: [String])]
  @State private var log = "-"
  @State private var page: String? = "Todo"
  @State private var lock = Lock()

  init(paged: Bool, doing: [String] = [], locks: Bool = false) {
    self.paged = paged
    self.locks = locks
    _columns = State(initialValue: [("Todo", ["Alpha", "Bravo", "Charlie"]), ("Doing", doing), ("Done", ["Delta", "Echo"])])
  }

  var body: some View {
    VStack {
      StateLine(text: columns.map { "\($0.id):\($0.cards.joined(separator: ","))" }.joined(separator: " "), log: log)
      if paged {
        Text("page \(page ?? "none")").font(.caption2).accessibilityIdentifier("page")
        if locks { LockLine(lock: lock) }
        pages
      } else {
        list
      }
    }
  }

  private var list: some View {
    List {
      ForEach(columns, id: \.id) { column in
        title(column.id).listRowInsets(insets).modifier(DropZone(collection: column.id))
        if column.cards.isEmpty { noCards.modifier(DropZone(collection: column.id, placeholder: true)) }
        cards(column)
      }
    }
    .listStyle(.plain)
    .overlay { LiftObserver { if !$0.isEmpty { sync() } } }
    .overlay(alignment: .bottomTrailing) { HStack { MotionLine(); LandingLine() } }
    .modifier(DragContainer { apply($0) })
  }

  private var pages: some View {
    GeometryReader { proxy in
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: 0) {
          ForEach(columns, id: \.id) { column in
            VStack(alignment: .leading, spacing: 0) {
              title(column.id).padding(.horizontal, 16)
              List {
                if column.cards.isEmpty { noCards }
                cards(column)
              }
              .listStyle(.plain).refreshable {}
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .modifier(DropZone(collection: column.id))
          }
        }
        .scrollTargetLayout()
      }
      .scrollTargetBehavior(.paging)
      .scrollPosition(id: $page)
      .overlay { if locks { LiftObserver(changed: lock.liftChanged) } }
      .overlay(alignment: .bottomTrailing) { HStack { MotionLine(); LandingLine() } }
      .modifier(DragContainer(enabled: lock.enabled) { apply($0) })
    }
  }

  private func title(_ id: String) -> some View {
    Text(id).font(.title2.bold()).frame(maxWidth: .infinity, alignment: .leading)
  }

  private var noCards: some View {
    Text("No cards").foregroundStyle(.secondary).listRowInsets(insets)
  }

  private var insets: EdgeInsets { EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16) }

  private func cards(_ column: (id: String, cards: [String])) -> some View {
    DragRows(collection: column.id, outline: Outline(ids: column.cards)) { id in
      VStack(alignment: .leading, spacing: 2) {
        Text(id)
        if id == "Foxtrot" { Text("a card with\nmore lines").font(.footnote) }
      }
      .padding(.vertical, 2).frame(maxWidth: .infinity, alignment: .leading)
      .listRowInsets(insets)
    }
  }

  private func apply(_ move: DragMove) {
    log = describe(move)
    let delay = UserDefaults.standard.double(forKey: "applyAfter")
    guard delay > 0 else { return place(move) }
    DispatchQueue.main.asyncAfter(deadline: .now() + delay / 1000) { place(move) }
  }

  private func sync() {
    guard let change = UserDefaults.standard.string(forKey: "sync") else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      if change == "move" {
        columns[0].cards.removeAll { $0 == "Alpha" }
        columns[2].cards.append("Alpha")
      } else {
        columns[0].cards.insert("Golf", at: 1)
      }
    }
  }

  private func place(_ move: DragMove) {
    for i in columns.indices { columns[i].cards.removeAll { $0 == move.id } }
    guard let to = columns.firstIndex(where: { $0.id == move.collection }) else { return }
    let below = columns[to].cards.firstIndex { $0 == move.before }
    columns[to].cards.insert(move.id, at: below ?? columns[to].cards.count)
    // `scrollPosition` doesn't follow the drag's page turns, so the drop says where it ended.
    // Not before the turn is over: SwiftUI would skip the rest of it, or start it again.
    Task {
      try? await Task.sleep(for: .milliseconds(500))
      page = move.collection
    }
  }
}

// MARK: Tags

/// Rows with tags as Forgor draws them. `state` names every row whose height changed after it first
/// appeared, also while scrolling.
struct TagScene: View {
  @State private var changed: [String] = []
  @State private var heights = Heights()

  private final class Heights { var first: [Int: CGFloat] = [:] }

  private static let kinds = [
    ["snacks", "vegetables", "weekend", "home", "urgent", "for the party", "later", "work", "snacks and drinks", "shopping"],
    ["snacks"],
    ["everything that is still missing for the party on Saturday evening", "home"],
    [],
  ]

  var body: some View {
    VStack {
      StateLine(text: changed.isEmpty ? "steady" : changed.joined(separator: ", "), log: "-")
      List(0..<60, id: \.self) { index in
        VStack(alignment: .leading, spacing: 2) {
          Text("Row \(index)")
          let tags = Self.kinds[index % Self.kinds.count]
          if !tags.isEmpty {
            FlowRow { ForEach(tags, id: \.self) { pill($0, in: index) } }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
          let first = heights.first[index] ?? height
          heights.first[index] = first
          if abs(first - height) > 0.5 { changed.append("\(index): \(first) \(height)") }
        }
      }
      .listStyle(.plain)
    }
  }

  private func pill(_ tag: String, in row: Int) -> some View {
    Text(tag).font(.caption.weight(.semibold)).lineLimit(1)
      .padding(.horizontal, 8).padding(.vertical, 3).background(.tint.opacity(0.2)).clipShape(.capsule)
      .accessibilityIdentifier("pill \(row)")
  }
}

// MARK: Entry field

/// Rows appear 100 ms after Return, as slow as a busy JavaScript thread. "dup" adds none.
/// With `locks` a button disables the list, and so does submission number `-lockAfter`. From then on
/// submissions are refused, as the details sheet does while it saves.
struct EntryScene: View {
  let blurOnEmptyReturn: Bool
  var locks = false
  @State private var controller = EntryFieldController()
  @State private var rows: [String] = []
  @State private var handled = 0
  @State private var typed = ""
  @State private var focused = false
  @State private var hides = 0
  @State private var locked = false
  @State private var refuses = false
  @State private var refused: [String] = []

  var body: some View {
    VStack {
      StateLine(text: rows.isEmpty ? "-" : rows.joined(separator: ","), log: "\(focused ? "focused" : "blurred"), hidden \(hides)")
      Text("typed \(typed)").font(.caption2).accessibilityIdentifier("typed")
      if locks {
        Button(locked ? "Unlock" : "Lock") { locked.toggle() }
        Text("refused \(refused.isEmpty ? "none" : refused.joined(separator: ","))").font(.caption2).accessibilityIdentifier("refused")
      }
      List {
        ForEach(Array(rows.enumerated()).suffix(5), id: \.offset) { Text($0.element) }
        EntryField(
          controller: controller, label: "New subtask", placeholder: "Add Subtask", entries: rows.count, handled: handled,
          blurOnEmptyReturn: blurOnEmptyReturn, onSubmit: submit, onChangeText: { typed = $0 }, onFocusChange: { focused = $0 }
        )
        .accessibilityIdentifier("entry")
      }
      .listStyle(.plain)
      .disabled(locked)
    }
    .onChange(of: locked) { refuses = locked }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in hides += 1 }
  }

  private func submit(_ text: String, _ number: Int) {
    if refuses {
      refused.append(text)
      handled = number
      return
    }
    if number == UserDefaults.standard.integer(forKey: "lockAfter") { locked = true }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
      if text != "dup" { rows.append(text) }
      handled = number
    }
  }
}

/// Every submission's row comes after the next delay of `-delays 0,100,…` (ms), in order. Only the
/// last rows are listed, `state` names all.
struct EntryStressScene: View {
  @State private var controller = EntryFieldController()
  @State private var rows: [String] = []
  @State private var waiting: [String] = []
  @State private var sent = 0
  @State private var due = Date.distantPast
  private let delays = (UserDefaults.standard.string(forKey: "delays") ?? "100").split(separator: ",").compactMap { Double($0) }

  var body: some View {
    VStack {
      StateLine(text: rows.isEmpty ? "-" : rows.joined(separator: ","), log: "\(rows.count)")
      List {
        ForEach(Array(rows.enumerated()).suffix(5), id: \.offset) { Text($0.element) }
        EntryField(
          controller: controller, label: "New subtask", placeholder: "Add Subtask", entries: rows.count, handled: rows.count,
          onSubmit: submit
        )
        .accessibilityIdentifier("entry")
      }
      .listStyle(.plain)
    }
  }

  private func submit(_ text: String, _ number: Int) {
    due = max(due, Date() + delays[sent % delays.count] / 1000)
    sent += 1
    waiting.append(text)
    DispatchQueue.main.asyncAfter(deadline: .now() + due.timeIntervalSinceNow) { rows.append(waiting.removeFirst()) }
  }
}
