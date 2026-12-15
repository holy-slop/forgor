import { MemoryTodoStore } from '../memoryStore';

/** The demo store, pointed at a URL that passes the write guard's shape. */
export class FakeStore extends MemoryTodoStore {
  constructor(listUrl = 'https://cloud.test/remote.php/dav/calendars/u/spike-test/') {
    super(listUrl);
  }
}
