import { createElement, type ReactNode } from 'react';

import type { Workspace } from '../../../data/workspace';
import { WorkspaceContext } from '../../../ui/WorkspaceContext';

/**
 * `node` under the workspace's provider, as Root renders the screens (`useQuery` reads from it).
 * Apart from `workspaceSource` so tests that mock React can still use those fixtures.
 */
export function withWorkspace(workspace: Workspace, node: ReactNode) {
  return createElement(WorkspaceContext.Provider, { value: workspace }, node);
}
