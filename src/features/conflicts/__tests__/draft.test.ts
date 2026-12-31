import { draftKey, resolutionOf } from '../draft';
import { MOVING_ON } from './helpers/movingOn';

/** A choice counts for the question it was made for (docs/behaviour-rules.md, "The editor gate"), as the real engine asks it. */

test.each(MOVING_ON)('a choice is not kept for %s: the id and the options are the same', async (_name, start) => {
  const { option, conflict, moveOn } = await start();
  const before = conflict();
  expect(resolutionOf(before, { choice: option })).toEqual({ kind: 'option', option });
  await moveOn();
  const after = conflict();
  expect([after.id, after.options, after.fields]).toEqual([before.id, before.options, before.fields]);
  expect(draftKey(after)).not.toBe(draftKey(before));
});

test.each(MOVING_ON)('a choice is kept over a sync that changes nothing, and over a restart: %s', async (_name, start) => {
  const { h, conflict } = await start();
  const key = draftKey(conflict());
  await h.pass({ full: true });
  expect(draftKey(conflict())).toBe(key);
  await h.center.record(conflict());
  await h.center.update(conflict().id, { object: { ...conflict().object, title: 'Renamed' } });
  expect(draftKey(conflict())).toBe(key);
  await h.restart();
  expect(draftKey(conflict())).toBe(key);
});
