import ExpoModulesCore
import SwiftUI

/// `.draggable(uid)`: Expo UI has no drag-source modifier.
internal struct TaskDraggableModifier: ViewModifier, Record {
  @Field var uid: String = ""

  init() {}

  func body(content: Content) -> some View {
    content.draggable(uid)
  }
}

/// `.dropDestination(for: String.self)` with a highlight while targeted.
/// Dispatches `{ dragged, target }` to JS; JS decides what the drop means (make subtask).
internal struct TaskDropTargetModifier: ViewModifier, Record {
  @Field var uid: String = ""
  var eventDispatcher: EventDispatcher?
  @State private var isTargeted = false

  init() {}

  init(from params: Dict, appContext: AppContext, eventDispatcher: EventDispatcher) throws {
    try self = .init(from: params, appContext: appContext)
    self.eventDispatcher = eventDispatcher
  }

  func body(content: Content) -> some View {
    content
      .background(
        RoundedRectangle(cornerRadius: 8)
          .fill(Color.accentColor.opacity(isTargeted ? 0.18 : 0))
      )
      .dropDestination(for: String.self) { items, _ in
        guard let dragged = items.first, dragged != uid else { return false }
        eventDispatcher?(["taskDropTarget": ["dragged": dragged, "target": uid]])
        return true
      } isTargeted: { targeted in
        isTargeted = targeted
      }
  }
}
