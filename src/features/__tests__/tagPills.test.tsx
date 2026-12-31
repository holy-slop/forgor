import { act, type ReactElement } from 'react';
import { createRoot } from 'test-renderer';

import type { Task } from '../../model';
import { TagColorContext } from '../../ui/TagColorContext';
import { CardLines } from '../deck/CardLines';
import { launchPlan } from '../deck/__tests__/helpers/launch';
import { TaggedCards } from '../smart/TaggedCards';
import { TaskRowDetails } from '../tasks/TaskRowDetails';

/** Rows show their tags as whole pills, on as many lines as they need. */

jest.mock('../../../modules/native-drag');
jest.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove() {} }) }, PlatformColor: String, useWindowDimensions: () => ({ fontScale: 1 }),
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes'
    ? { rectangle: () => 'rectangle', roundedRectangle: () => 'roundedRectangle' }
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, key) => key }));
jest.mock('../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle' }));

type Root = ReturnType<typeof createRoot>;
type Node = ReturnType<Root['container']['queryAll']>[number];
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
});

async function render(element: ReactElement) {
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(element));
  return root.container;
}

/** The texts in the only `FlowRow`; checks that they are its direct children, each on one line. */
function pills(container: Node) {
  const rows = container.queryAll(i => i.type === 'FlowRow');
  expect(rows.map(i => i.props.spacing)).toEqual([4]);
  return (rows[0].children as Node[]).map(pill => {
    expect(pill.type).toBe('Text');
    expect(pill.props.modifiers).toContainEqual({ lineLimit: 1 });
    return pill.props.children;
  });
}

const task = (tags: string[]): Task => ({ uid: 'a', title: 'A', completed: false, tags, sortOrder: 1 });

test('a task row', async () => {
  const container = await render(
    <TagColorContext.Provider value={[{ title: 'home', color: '#112233' }] as never}>
      <TaskRowDetails task={task(['snacks', 'home'])} />
    </TagColorContext.Provider>);
  expect(pills(container)).toEqual(['snacks', 'home']);
});

test('a card row', async () => {
  const { session, cards } = await launchPlan();
  const container = await render(
    <CardLines card={session.card(cards.pricing)!} labels={session.getSnapshot().labels} session={session} />);
  expect(pills(container)).toEqual(['Design', 'To review']);
});

test('a card in a tag view, which says its tags in its label as before', async () => {
  const { session, cards } = await launchPlan();
  const container = await render(
    <TaggedCards cards={[session.card(cards.pricing)!]} boards={[session.getSnapshot()]} sessions={[session]}
      open={jest.fn()} onLead={jest.fn()} />);
  expect(pills(container)).toEqual(['Design', 'To review']);
  const [row] = container.queryAll(i => i.props.testID === 'tag-card-' + cards.pricing);
  expect(row.props.modifiers.find((m: object) => 'accessibilityLabel' in m).accessibilityLabel)
    .toMatch(/^Review the pricing page, Design, To review, Due /);
});

test('no tags, no row', async () => {
  const { session, cards } = await launchPlan();
  const flows = async (element: ReactElement) => (await render(element)).queryAll(i => i.type === 'FlowRow').length;
  expect(await flows(<TaskRowDetails task={task([])} />)).toBe(0);
  expect(await flows(<CardLines card={session.card(cards.analytics)!} labels={[]} session={session} />)).toBe(0);
});
