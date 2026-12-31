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
  expect(onChange).toHaveBeenCalledWith(null);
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
