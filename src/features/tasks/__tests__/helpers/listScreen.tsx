import { act, type ComponentProps } from 'react';
import { createRoot } from 'test-renderer';
import type { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { TaskListScreen } from '../../TaskListScreen';

type Props = ComponentProps<typeof TaskListScreen>;

/** Renders the list screen over a `listFixture`; `get` finds a node by type or testID. */
export async function renderList(
  fx: Pick<Awaited<ReturnType<typeof listFixture>>, 'source' | 'account' | 'meta'>,
  props: Partial<Props> = {},
) {
  const root = createRoot();
  const element = () => (
    <TaskListScreen title="Test" source={fx.source} account={fx.account} meta={fx.meta} saveList={jest.fn()} {...props} />
  );
  await act(async () => root.render(element()));
  const get = (id: string): any => root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  const rerender = () => act(async () => root.render(element()));
  return { root, get, rerender };
}
