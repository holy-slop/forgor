import ExpoModulesCore
import ExpoUI

/// Registers the custom SwiftUI modifiers with Expo UI and exposes the frame monitor.
public class UiExtrasModule: Module {
  public func definition() -> ModuleDefinition {
    Name("UiExtras")

    OnCreate {
      ViewModifierRegistry.register("taskDraggable") { params, appContext, _ in
        try TaskDraggableModifier(from: params, appContext: appContext)
      }
      ViewModifierRegistry.register("taskDropTarget") { params, appContext, eventDispatcher in
        try TaskDropTargetModifier(from: params, appContext: appContext, eventDispatcher: eventDispatcher)
      }
    }

    OnDestroy {
      ViewModifierRegistry.unregister("taskDraggable")
      ViewModifierRegistry.unregister("taskDropTarget")
    }

    Function("frameMonitorStart") {
      FrameMonitor.shared.start()
    }

    Function("frameMonitorStop") {
      FrameMonitor.shared.stop()
    }

    Function("frameMonitorSnapshot") { () -> [String: Any] in
      FrameMonitor.shared.snapshot()
    }
  }
}
