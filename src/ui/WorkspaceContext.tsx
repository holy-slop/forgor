import { createContext, useContext } from 'react';

import type { Workspace } from '../data/workspace';

/** The device's workspace (the local store, its sessions and the device metadata); Root provides it. */
export const WorkspaceContext = createContext<Workspace | null>(null);

/** The provided workspace; throws outside a `WorkspaceContext.Provider`. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error('useWorkspace needs a WorkspaceContext.Provider');
  return workspace;
}
