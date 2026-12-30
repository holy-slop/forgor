import { memo, type ReactNode } from 'react';

/**
 * Keeps showing what it showed last while not `live`: for what is on its way out, whose own data the
 * screen has usually forgotten by then.
 */
export const Held = memo(function Held({ children }: { live: boolean; children: ReactNode }) {
  return children;
}, (_, next) => !next.live);
