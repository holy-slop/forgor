import { requireOptionalNativeModule } from 'expo';
import { createModifier, createModifierWithEventListener } from '@expo/ui/swift-ui/modifiers';

/**
 * Minimal escape hatch for SwiftUI pieces that @expo/ui (SDK 58) does not expose.
 * iOS only; on other platforms the modifiers are ignored and FrameMonitor returns null.
 */
interface UiExtrasNative {
  frameMonitorStart(): void;
  frameMonitorStop(): void;
  frameMonitorSnapshot(): FrameStats;
}

export interface FrameStats {
  fps: number;
  hitches: number;
  hitchMs: number;
  worstFrameMs: number;
  seconds: number;
  maxFps: number;
}

const native = requireOptionalNativeModule<UiExtrasNative>('UiExtras');

/** SwiftUI `.draggable(uid)`. */
export const taskDraggable = (uid: string) => createModifier('taskDraggable', { uid });

/** SwiftUI `.dropDestination(for: String.self)` that reports which uid was dropped onto which. */
export const taskDropTarget = (
  uid: string,
  onDrop: (event: { dragged: string; target: string }) => void
) => createModifierWithEventListener('taskDropTarget', onDrop, { uid });

export const FrameMonitor = {
  available: native != null,
  start: () => native?.frameMonitorStart(),
  stop: () => native?.frameMonitorStop(),
  snapshot: (): FrameStats | null => native?.frameMonitorSnapshot() ?? null,
};
