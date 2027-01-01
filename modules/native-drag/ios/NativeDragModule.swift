import ExpoModulesCore
import ExpoUI
import SwiftUI

public class NativeDragModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NativeDrag")

    // Never unregistered, although @expo/ui recommends it: the registry is shared, and after a reload the
    // old module can go after the new one has registered. Unknown modifiers are ignored without an error.
    OnCreate {
      ViewModifierRegistry.register("dragContainer") { params, appContext, dispatcher in
        var modifier = try DragContainerModifier(from: params, appContext: appContext)
        modifier.dispatcher = dispatcher
        return modifier
      }
      ViewModifierRegistry.register("dropZone") { params, appContext, _ in
        try DropZoneModifier(from: params, appContext: appContext)
      }
      ViewModifierRegistry.register("endEditingOnTapOutside") { _, _, _ in EndEditingOnTapOutside() }
    }

    ExpoUIView(DragRowsView.self)
    View(DragRowView.self)
    ExpoUIView(FlowRowView.self)

    ExpoUIView(EntryFieldView.self) {
      AsyncFunction("clear") { (view: EntryFieldView) in
        view.clear()
      }
      AsyncFunction("blur") { (view: EntryFieldView) in
        view.blur()
      }
    }
  }
}

// MARK: Modifiers

struct DragContainerModifier: ViewModifier, Record {
  @Field var nesting: Bool = false
  @Field var enabled: Bool = true
  var dispatcher: EventDispatcher?

  init() {}

  func body(content: Content) -> some View {
    content.modifier(DragContainer(nesting: nesting, enabled: enabled) { [dispatcher] move in
      var event: [String: Any] = ["id": move.id, "collection": move.collection]
      if let before = move.before { event["before"] = before }
      if let parent = move.parent { event["parent"] = parent }
      dispatcher?(["dragContainer": event])
    })
  }
}

struct DropZoneModifier: ViewModifier, Record {
  @Field var collection: String = ""
  @Field var placeholder: Bool = false

  init() {}

  func body(content: Content) -> some View {
    content.modifier(DropZone(collection: collection, placeholder: placeholder))
  }
}

// MARK: Rows

final class DragRowsProps: UIBaseViewProps {
  @Field var collection: String = ""
  @Field var itemKeys: [String] = []
  @Field var depths: [Int] = []
}

struct DragRowsView: ExpoSwiftUI.View {
  @ObservedObject var props: DragRowsProps

  init(props: DragRowsProps) {
    self.props = props
  }

  var body: some View {
    let rows = Dictionary(
      (props.children ?? []).compactMap { $0.childView as? DragRowView }.map { ($0.props.itemKey, $0) },
      uniquingKeysWith: { $1 }
    )
    DragRows(collection: props.collection, outline: outline { rows[$0] != nil }) { id in rows[id] }
  }

  /// Keys and rows can arrive in separate updates, so only the keys whose row is there.
  private func outline(where isMounted: (String) -> Bool) -> Outline {
    let all = Outline(ids: props.itemKeys, depths: props.depths)
    let shown = all.ids.indices.filter { isMounted(all.ids[$0]) }
    return Outline(ids: shown.map { all.ids[$0] }, depths: shown.map { all.depths[$0] })
  }
}

final class DragRowProps: ExpoSwiftUI.ViewProps {
  @Field var itemKey: String = ""
}

struct DragRowView: ExpoSwiftUI.View {
  @ObservedObject var props: DragRowProps

  init(props: DragRowProps) {
    self.props = props
  }

  // The one child is the row's root itself, so that its insets and swipe actions reach the List.
  @ViewBuilder
  var body: some View {
    if let child = props.children?.first {
      let view: any View = child.childView
      AnyView(view)
    }
  }
}

// MARK: Pills

final class FlowRowProps: UIBaseViewProps {
  @Field var spacing: Double = 4
}

struct FlowRowView: ExpoSwiftUI.View {
  @ObservedObject var props: FlowRowProps

  init(props: FlowRowProps) {
    self.props = props
  }

  // `Children` is a `ForEach`, so every child is a view of its own to the layout.
  var body: some View {
    FlowRow(spacing: props.spacing) { Children() }
  }
}

// MARK: Entry field

final class EntryFieldProps: UIBaseViewProps {
  @Field var label: String = ""
  @Field var placeholder: String = ""
  @Field var entries: Int = 0
  @Field var handled: Int = 0
  @Field var initialText: String = ""
  @Field var autocorrect: Bool = true
  @Field var blurOnEmptyReturn: Bool = false
  var onSubmitText = EventDispatcher()
  var onChangeText = EventDispatcher()
  var onFocusChange = EventDispatcher()
}

struct EntryFieldView: ExpoSwiftUI.View, ExpoSwiftUI.FocusableView {
  @ObservedObject var props: EntryFieldProps
  private let controller = EntryFieldController()

  init(props: EntryFieldProps) {
    self.props = props
  }

  func clear() { controller.clear() }

  func blur() { controller.blur() }

  func forceResignFirstResponder() { controller.blur() }

  var body: some View {
    EntryField(
      controller: controller, label: props.label, placeholder: props.placeholder, entries: props.entries,
      handled: props.handled, initialText: props.initialText, autocorrect: props.autocorrect,
      blurOnEmptyReturn: props.blurOnEmptyReturn,
      onSubmit: { [props] text, number in props.onSubmitText(["value": text, "number": number]) },
      onChangeText: { [props] text in props.onChangeText(["value": text]) },
      onFocusChange: { [props] focused in props.onFocusChange(["value": focused]) }
    )
    .frame(maxWidth: .infinity)
  }
}
