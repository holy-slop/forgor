import { DeckClient } from './client';
import { MemoryDeckServer } from './memoryServer';

/**
 * `DeckApi` in memory: the real Deck client over the memory server, so it has the server's
 * full-PUT, ordering, label and comment behaviour. Backs the demo mode and the tests; `server`
 * seeds data, simulates edits made elsewhere (`tamper`) and takes a `beforeRequest` seam for tests (`RequestGate`).
 */
export class MemoryDeckStore extends DeckClient {
  constructor(readonly server: MemoryDeckServer = new MemoryDeckServer()) {
    super(server.transport, { now: server.now });
  }
}
