import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { MoveCheck } from '../../../data/workspace';
import { LocationRow } from '../LocationRow';

/** Location in Compose: what is found out before a move to the device, and the question. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

const OPTIONS = [{ id: null, label: 'On This Device' }, { id: 'demo', label: 'Demo Server' }];
const onChange = jest.fn();
let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let answer: (check: MoveCheck) => void;

/** On This Device was chosen, and the check of it runs. */
async function choose() {
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(
    <LocationRow value="demo" options={OPTIONS} onChange={onChange} testID="location-row" name="Work"
      check={() => new Promise((resolve) => { answer = resolve; })} />,
  ));
  await screen.press('location-row');
  await screen.press('location-option-device');
}
const texts = () => root.container.queryAll((i) => i.type === 'TextView').map((i) => i.props.text);
afterEach(async () => {
  await act(async () => root.unmount());
  jest.clearAllMocks();
});

test('it says so while it checks, then asks', async () => {
  await choose();
  expect(texts()).toContain('Checking…');
  expect(screen.has('location-confirm')).toBe(false);
  await act(async () => answer({}));
  expect(texts()).toEqual(expect.arrayContaining(['Demo Server', 'Move to This Device?', '"Work" will be deleted from Demo Server, and your other devices will lose it.']));
  await screen.press('location-confirm');
  expect(onChange).toHaveBeenCalledWith(null, undefined);
});

test('what can’t move says why instead', async () => {
  await choose();
  await act(async () => answer({ refused: 'It holds events.' }));
  expect(texts()).toEqual(expect.arrayContaining(['“Work” Can’t Be Moved', 'It holds events.', 'OK']));
  expect(screen.has('location-confirm')).toBe(false);
  await screen.press('location-cancel');
  expect(texts()).not.toContain('It holds events.');
  expect(onChange).not.toHaveBeenCalled();
});

test('a board: the question names what goes with it, and the answer tells the engine so', async () => {
  const losses = ['archived:1', 'archived:2', 'archived:3', 'attachment:4:1', 'attachment:4:2', 'person:4:0:alex', 'person:5:0:alex', 'share:0:alex', 'share:0:sam'];
  await choose();
  await act(async () => answer({ losses }));
  expect(texts()).toContain('"Work" will be deleted from Demo Server, and your other devices will lose it. 3 archived cards with any comments and assigned people, 2 attachments, and the assigned people will be deleted. It’s shared with 2 people, who will lose it too.');
  await screen.press('location-confirm');
  expect(onChange).toHaveBeenCalledWith(null, losses);
});

test('a board that can’t be checked now: the question says so, and what could go', async () => {
  await choose();
  await act(async () => answer({ unknown: true }));
  expect(texts()).toContain('"Work" will be deleted from Demo Server, and your other devices will lose it. Forgor can’t check right now what else is on it: archived cards, attachments, assigned people and start dates would be deleted too, and anyone it is shared with would lose it. It moves once that is checked, and you’re asked first if there are any.');
  await screen.press('location-confirm');
  expect(onChange).toHaveBeenCalledWith(null, undefined);
});
