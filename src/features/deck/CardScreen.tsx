import {
  Alert, Button, DatePicker, List, Menu, Picker, Section, Text, TextField, Toggle, Toolbar, ToolbarItem, useNativeState, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, datePickerStyle, font, listStyle, navigationTitle, onSubmit, pickerStyle, refreshable,
  submitLabel, tag, textInputAutocapitalization, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { type DeckBoardController, toDeckDate } from '../../data/deck';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { ErrorBanner, LoadingState } from '../../ui/components/States';
import { rowChrome } from '../../ui/theme';
import { CommentField, Comments, useDiscussion } from './CardComments';
import { CardDescription } from './CardDescription';
import { CardLabels } from './CardLabels';
import { changeDue } from './details';
import { replaceText } from './nativeText';

function Due({ due, save }: { due: string | null; save: (value: string | null) => void }) {
  const timed = !!due?.includes('T');
  const selection = due ? new Date(toDeckDate(due)) : undefined;
  function change(part: 'date' | 'time', value?: Date) {
    const next = changeDue(due, part, value);
    if (next !== due) save(next);
  }
  return (
    <>
      <Toggle label="Date" systemImage="calendar" testID="card-date" isOn={!!due}
        modifiers={[...rowChrome(10), accessibilityLabel('Due date')]}
        onIsOnChange={on => change('date', on ? new Date() : undefined)} />
      {due ? (
        <DatePicker title="Due" testID="card-date-picker" selection={selection} displayedComponents={['date']}
          modifiers={[...rowChrome(10), accessibilityLabel('Choose due date'), datePickerStyle('compact')]}
          onDateChange={date => change('date', date)} />
      ) : null}
      {due ? (
        <Toggle label="Time" systemImage="clock" testID="card-time" isOn={timed}
          modifiers={[...rowChrome(10), accessibilityLabel('Due time')]}
          onIsOnChange={on => change('time', on ? new Date(2000, 0, 1, 9) : undefined)} />
      ) : null}
      {timed ? (
        <DatePicker title="At" testID="card-time-picker" selection={selection} displayedComponents={['hourAndMinute']}
          modifiers={[...rowChrome(10), accessibilityLabel('Choose due time'), datePickerStyle('compact')]}
          onDateChange={time => change('time', time)} />
      ) : null}
    </>
  );
}

/** Keep a JS mirror for unmount, when native text is no longer available. */
function titleSession(controller: DeckBoardController, id: number) {
  let draft: string | undefined;
  function save() {
    const value = draft?.trim();
    draft = undefined;
    const current = controller.card(id);
    if (value && !current) controller.recoverTitle(value);
    else if (value && value !== current?.title) controller.updateCard(id, { title: value });
  }
  return {
    save,
    change(value: string) { draft = value; },
    sync(field: { value: string }, title?: string) {
      if (title !== undefined && draft === undefined) replaceText(field, title);
    },
    finish(field: { value: string }) {
      if (!controller.card(id)) return;
      draft = field.value;
      save();
      replaceText(field, controller.card(id)?.title ?? '');
    },
  };
}

export function CardScreen({ controller, id, close }: {
  controller: DeckBoardController; id: number; close: () => void;
}) {
  const { stacks, notice, error } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const card = controller.card(id);
  const title = card?.title;
  const text = useNativeState(title ?? '');
  const [session] = useState(() => titleSession(controller, id));
  const discussion = useDiscussion(controller, id);
  const [confirm, setConfirm] = useState<'Archive' | 'Delete'>();
  const [removing, setRemoving] = useState(false);

  useEffect(() => session.save, [session]);
  useEffect(() => session.sync(text, title), [session, text, title]);

  async function refresh() {
    session.save();
    await controller.flush();
    await controller.refresh().catch(() => {});
    await discussion.reload();
  }

  async function remove(action: 'Archive' | 'Delete') {
    session.save();
    setRemoving(true);
    if (action === 'Archive') controller.archiveCard(id);
    else controller.deleteCard(id);
    await controller.flush();
    if (!controller.card(id)) close();
    else setRemoving(false);
  }

  if (removing) return <LoadingState />;
  if (!card) return <Text>Card unavailable</Text>;

  return (
    <Toolbar modifiers={[navigationTitle('Card Details'), toolbarTitleDisplayMode('inline')]}>
      <ZStack>
        <VStack spacing={0}>
          <List modifiers={[listStyle('insetGrouped'), refreshable(() => refresh())]}>
            {error ? <ErrorBanner message={error} onRetry={refresh} onDismiss={() => controller.clearError()} /> : null}
            <Section>
              <TextField testID="card-title" placeholder="Title" text={text}
                onTextChange={session.change}
                onFocusChange={focused => { if (!focused) session.finish(text); }}
                modifiers={[...rowChrome(10), accessibilityLabel('Card title'), font({ textStyle: 'title2', weight: 'bold' }),
                  textInputAutocapitalization('never'), submitLabel('done'), onSubmit(() => session.finish(text))]} />
              <CardDescription markdown={card.description} docKey={controller.boardId + ':' + id}
                save={description => controller.updateCard(id, { description })} />
              <CardLabels controller={controller} id={id} />
            </Section>
            <Section>
              <Due due={card.duedate} save={duedate => controller.updateCard(id, { duedate })} />
              <Toggle testID="card-done" label="Done" isOn={card.done !== null}
                modifiers={[...rowChrome(10), accessibilityLabel('Done')]}
                onIsOnChange={done => controller.setDone(id, done)} />
              <Picker testID="card-column" label="Column" selection={card.stackId}
                modifiers={[...rowChrome(10), accessibilityLabel('Column'), pickerStyle('menu')]}
                onSelectionChange={(stack: number) => {
                  if (stack !== card.stackId) controller.moveCardToStackEnd(id, stack);
                }}>
                {stacks.map(s => <Text key={s.id} modifiers={[tag(s.id)]}>{s.title}</Text>)}
              </Picker>
            </Section>
            <Section><Comments discussion={discussion} /></Section>
          </List>
          <CommentField discussion={discussion} />
        </VStack>
        <NoticeAlert title="Deck" message={notice} onDismiss={() => controller.clearNotice()} />
        <Alert title={(confirm ?? 'Remove') + ' card?'} isPresented={!!confirm}
          onIsPresentedChange={shown => { if (!shown) setConfirm(undefined); }}>
          <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
          <Alert.Message><Text>{card.title}</Text></Alert.Message>
          <Alert.Actions>
            <Button label="Cancel" testID="cancel-remove-card" role="cancel" modifiers={[accessibilityLabel('Cancel')]}
              onPress={() => setConfirm(undefined)} />
            <Button label={confirm ?? 'Remove'} testID="confirm-remove-card" role="destructive"
              modifiers={[accessibilityLabel((confirm ?? 'Remove') + ' card')]}
              onPress={() => { if (confirm) void remove(confirm); setConfirm(undefined); }} />
          </Alert.Actions>
        </Alert>
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Menu label="Card options" systemImage="ellipsis" testID="card-options" modifiers={[accessibilityLabel('Card options')]}>
            <Button label="Archive" testID="archive-card" modifiers={[accessibilityLabel('Archive card')]}
              onPress={() => setConfirm('Archive')} />
            <Button label="Delete" testID="delete-card" role="destructive" modifiers={[accessibilityLabel('Delete card')]}
              onPress={() => setConfirm('Delete')} />
          </Menu>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}
