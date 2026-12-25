import { makeWorkspace } from './fixtures';

describe('makeWorkspace', () => {
  it('throws on duplicate seed names', async () => {
    await expect(makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'A' }] }))
      .rejects.toThrow('makeWorkspace: duplicate seed name "A"');
    await expect(makeWorkspace({ boards: [{ title: 'P', columns: [{ title: 'C', cards: [{ title: 'C' }] }] }] }))
      .rejects.toThrow('duplicate seed name "C"');
  });
});
