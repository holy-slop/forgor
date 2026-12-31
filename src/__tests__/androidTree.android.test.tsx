import { Text } from '@expo/ui/jetpack-compose';
import { semantics } from '@expo/ui/jetpack-compose/modifiers';
import { act } from 'react';
import { createRoot } from 'test-renderer';

import { spoken, unspoken } from '../../modules/forgor-compose';
import { androidTree } from './helpers/androidTree';

jest.mock('expo', () => jest.requireActual('./helpers/androidTree').mockExpo());
jest.mock('../../modules/forgor-compose');

test.each([['hidden', spoken({ hidden: true })], ['unspoken', unspoken()]])('a text that is %s counts as said only if something says it', async (_, silent) => {
  const root = createRoot();
  await act(async () => root.render(<>
    <Text modifiers={[silent]}>Lost</Text>
    <Text modifiers={[semantics({ contentDescription: 'Named' }), silent]}>Named</Text>
    <Text>Read</Text>
  </>));
  expect(androidTree(root).saidNowhere()).toEqual(['Lost']);
  await act(async () => root.unmount());
});
