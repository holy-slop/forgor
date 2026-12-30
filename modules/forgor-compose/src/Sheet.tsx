import { ModalBottomSheet } from '@expo/ui/jetpack-compose';
import { requireNativeView } from 'expo';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type Ref } from 'react';
import type { ColorValue } from 'react-native';

import { Held } from './Held';
import { SheetContext, useSheetHandlers } from './sheetHandlers';

export interface SheetProps {
  isPresented: boolean;
  /** The user closed it. Set `isPresented` to false; if it stays true the sheet comes back. */
  onClose(): void;
  /** It has fully gone, whoever closed it. */
  onDismiss?(): void;
  containerColor?: ColorValue;
  children: ReactNode;
}

interface NativeSheetProps {
  blocked: boolean;
  handlesBack: boolean;
  containerColor?: ColorValue;
  onHidden(): void;
  onBlocked(): void;
  onBack(): void;
  ref: Ref<{ hide(): Promise<void> }>;
  children: ReactNode;
}

const NativeSheet: ComponentType<NativeSheetProps> = requireNativeView('ForgorCompose', 'SheetView');

/**
 * Tells `RNHostView`s that they are in a window of their own, without which touches don't reach them.
 * `@expo/ui` doesn't export it, so it is taken from its own sheet.
 */
const PresentedContent = (ModalBottomSheet({ children: null, onDismissRequest() {} }).props as {
  children: { type: ComponentType<{ children: ReactNode }> };
}).children.type;

/**
 * A modal sheet over the whole screen below the status bar. It slides out when `isPresented` turns false and
 * keeps showing its last content on the way. Give it content that fills the height, or it is only as high.
 */
export function Sheet({ isPresented, ...props }: SheetProps) {
  // A new sheet each time: Material's own can't come back once it was closed.
  const [{ id, state }, setSheet] = useState({ id: 0, state: isPresented ? 'open' : 'gone' });
  if (isPresented && state !== 'open') setSheet({ id: id + 1, state: 'open' });
  if (!isPresented && state === 'open') setSheet({ id, state: 'closing' });
  const gone = (closed: number) => setSheet(now => now.id === closed ? { ...now, state: 'gone' } : now);
  if (state === 'gone') return null;
  return <Presented key={id} {...props} live={isPresented} gone={() => gone(id)} />;
}

function Presented({ live, gone, onClose, onDismiss, containerColor, children }: Omit<SheetProps, 'isPresented'> & {
  live: boolean; gone(): void;
}) {
  const native = useRef<{ hide(): Promise<void> }>(null);
  const { ask, onBack, handlers } = useSheetHandlers();
  const finish = useRef(() => {});
  const finished = useRef(false);
  useLayoutEffect(() => {
    finish.current = () => {
      // The user and the app can close it at the same moment.
      if (finished.current) return;
      finished.current = true;
      gone();
      onDismiss?.();
    };
  });
  useEffect(() => {
    if (live) return;
    const hidden = () => finish.current();
    native.current?.hide().then(hidden, hidden);
  }, [live]);
  return (
    <NativeSheet ref={native} blocked={ask !== undefined} handlesBack={onBack !== undefined} containerColor={containerColor}
      onHidden={() => { onClose(); finish.current(); }}
      onBlocked={() => ask?.()}
      onBack={() => (onBack ?? ask)?.()}>
      <PresentedContent>
        <SheetContext.Provider value={handlers}>
          <Held live={live}>{children}</Held>
        </SheetContext.Provider>
      </PresentedContent>
    </NativeSheet>
  );
}
