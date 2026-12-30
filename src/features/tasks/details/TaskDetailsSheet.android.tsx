import { NotYetSheet } from '../../../ui/components/NotYet';
import type { DetailsEnv, DetailsTarget } from './session';

export type { DetailsEnv, DetailsTarget };

/** Stands in until the details sheet has its Android view; the props are iOS's. */
export function TaskDetailsSheet({ target, onClose }: {
  env: DetailsEnv;
  target: DetailsTarget | null;
  onClose: () => void;
  onUnavailable?: (message: string) => void;
}) {
  return <NotYetSheet title="Details" isPresented={target !== null} onClose={onClose} />;
}
