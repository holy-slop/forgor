import { useContext, useRef, useState, useSyncExternalStore } from 'react';

import { DEVICE_NAME } from '../../data/deviceName';
import { LOSSES_UNKNOWN, lossesText, sharesText } from '../../data/losses';
import type { Location, MoveCheck } from '../../data/workspace';
import { WorkspaceContext } from '../WorkspaceContext';

export interface LocationRowProps {
  /** The backend's id, or null for On This iPhone. */
  value: string | null;
  options: readonly Location[];
  /** `told`: what the question said is deleted with a board (`MoveCheck.losses`). */
  onChange(id: string | null, told?: string[]): void;
  /** Asked before the question of a move to the device: why it can't move, or what else goes. */
  check?(): Promise<MoveCheck>;
  /** The list or board doesn't exist yet: nothing is moved, so choosing the device asks nothing. */
  isNew?: boolean;
  testID: string;
  /** The list's or board's name, for the question. */
  name: string;
}

/** The menu item's testID: `location-option-device`, or `location-option-<backend id>`. */
export const optionId = (id: string | null) => 'location-option-' + (id ?? 'device');

/**
 * What the row shows, and the question before a move to the device. What `check` finds out comes
 * first: meanwhile the row says so, and what can't move is told instead of asked (`refused`).
 */
export function useLocationRow({ value, options, onChange, check, isNew, name }: Omit<LocationRowProps, 'testID'>) {
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<MoveCheck>({});
  const working = useRef(false);
  // A value no option offers (its backend isn't connected now) shows the device, not the first option.
  const current = options.find((o) => o.id === value) ?? options.find((o) => o.id === null);
  const onDevice = !current || current.id === null;
  const choose = (id: string | null) => {
    // In a new item's page the ticked place is only preselected: tapping it chooses it.
    if ((id === value && !isNew) || working.current) return;
    if (id === null && !isNew) void ask();
    else onChange(id);
  };
  const ask = async () => {
    working.current = true;
    setChecking(true);
    const result = (await check?.().catch(() => undefined)) ?? {};
    working.current = false;
    setChecking(false);
    setFound(result);
    setAsking(true);
  };
  const confirm = () => {
    setAsking(false);
    onChange(null, found.losses);
  };
  const losses = lossesText(found.losses ?? []);
  const shares = sharesText(found.losses ?? []);
  const more = found.unknown ? ' ' + LOSSES_UNKNOWN
    : (losses && ` ${losses[0].toUpperCase()}${losses.slice(1)} will be deleted.`) + (shares && ` It’s shared with ${shares}, who will lose it too.`);
  return {
    asking, setAsking, onDevice, choose, confirm, label: checking ? 'Checking…' : current?.label ?? '',
    /** It can't move: `question` says why, and there is nothing to confirm. */
    refused: !!found.refused,
    title: found.refused ? `“${name}” Can’t Be Moved` : `Move to This ${DEVICE_NAME}?`,
    question: found.refused ?? `"${name}" will be deleted from ${onDevice ? 'its server' : current.label}, and your other devices will lose it.${more}`,
  };
}

const NO_STATUS = () => () => undefined;

/** The places for a list or board, as of the last connecting or disconnecting. */
function useLocations(kind: 'list' | 'board') {
  const workspace = useContext(WorkspaceContext);
  // Connecting and disconnecting change the status: read the locations again then.
  useSyncExternalStore(workspace?.subscribeStatus ?? NO_STATUS, () => workspace?.status);
  return { workspace, options: workspace?.locations(kind) ?? [] };
}

/**
 * The Location of a list or board that is being created (`kind`; undefined: of none), part of its page's
 * draft. Until one is chosen it is where `Workspace.newLocation` puts it, and a chosen one that is gone
 * shows the device, where the new list or board then goes.
 */
export function useNewLocation(kind: 'list' | 'board' | undefined) {
  const { workspace, options } = useLocations(kind ?? 'list');
  const [chosen, setChosen] = useState<string | null>();
  if (!workspace || !kind || options.length < 2) return { chosen, changed: false };
  const value = workspace.newLocation(kind, chosen);
  return {
    /** For creating it: undefined until the user chose. */
    chosen,
    /** The row shows another place than it opened with. */
    changed: value !== workspace.newLocation(kind),
    row: { value, options, onChange: (to: string | null) => setChosen(to), isNew: true, name: '' },
  };
}

/** Where a list or board lives, and where else it can: undefined unless a backend that has the part is connected. */
export function useContainerLocation(kind: 'list' | 'board', id: string) {
  const { workspace, options } = useLocations(kind);
  const value = useSyncExternalStore(workspace?.store.subscribe ?? NO_STATUS, () => {
    const row = workspace?.store.getState().tables[kind === 'list' ? 'lists' : 'boards'].get(id);
    // Moved back after its move's delete was sent (`relocating.back`): it shows the backend again.
    return !row?.sync || row.sync.deleted || (row.sync.relocating && !row.sync.relocating.back) ? null : row.sync.backend;
  });
  if (!workspace || options.length < 2) return undefined;
  return { value, options, onChange: (to: string | null, told?: string[]) => workspace.setLocation(kind, id, to, told), check: () => workspace.checkMove(kind, id) };
}
