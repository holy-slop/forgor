/**
 * The demo server ("Use Demo Server"): sample lists, tasks and boards on memory servers, saved in
 * the device's records (`server.ts`), with the Demo menu's faults. Tests and the agents' visual
 * checks run against it, so they need no Nextcloud credentials and hold no personal data.
 */
export * from './sampleTasks';
export * from './store';
export * from './collections';
export * from './deckBoard';
export * from './conflictSeed';
export * from './server';
