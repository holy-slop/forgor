import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

type Handler = () => void;

/** The last one added is asked. */
interface Handlers { guard(ask: Handler): () => void; back(onBack: Handler): () => void }

export const SheetContext = createContext<Handlers | null>(null);

function useHandlers(): [Handler | undefined, (handler: Handler) => () => void] {
  const [handlers, setHandlers] = useState<readonly Handler[]>([]);
  const add = useCallback((handler: Handler) => {
    setHandlers(all => [...all, handler]);
    return () => setHandlers(all => all.filter(h => h !== handler));
  }, []);
  return [handlers.at(-1), add];
}

/** For the sheet itself: who is to be asked, and the context for its content. */
export function useSheetHandlers() {
  const [ask, guard] = useHandlers();
  const [onBack, back] = useHandlers();
  const handlers = useMemo(() => ({ guard, back }), [guard, back]);
  return { ask, onBack, handlers };
}

function useHandler(add: ((handler: Handler) => () => void) | undefined, enabled: boolean, handler: Handler) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; });
  useLayoutEffect(() => enabled && add ? add(() => latest.current()) : undefined, [enabled, add]);
}

/**
 * Keeps the sheet this is in open while `blocked`: swiping it down, Back and a tap beside it call `ask`
 * instead, which should put a question. Only the app itself closes the sheet then, with `isPresented`.
 */
export function useSheetGuard(blocked: boolean, ask: () => void): void {
  useHandler(useContext(SheetContext)?.guard, blocked, ask);
}

/** Back within the sheet this is in, whose window the system asks before the app. False: not in a sheet. */
export function useSheetBack(enabled: boolean, onBack: () => void): boolean {
  const sheet = useContext(SheetContext);
  useHandler(sheet?.back, enabled, onBack);
  return sheet !== null;
}
