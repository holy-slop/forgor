import {
  Alert, Button, DatePicker, List, Menu, Picker, Section, Text, TextField, Toolbar, ToolbarItem, useNativeState, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, datePickerStyle, font, listStyle, navigationTitle, onSubmit, pickerStyle, refreshable,
  scrollDismissesKeyboard,
  submitLabel, tag, textInputAutocapitalization, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Clipboard } from 'react-native';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { type DeckBoardController, toDeckDate } from '../../data/deck';
import { DetailToggle } from '../../ui/components/DetailToggle';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { ErrorBanner, LoadingState } from '../../ui/components/States';
import { rowChrome } from '../../ui/theme';
import { refreshBoard } from './board';
import { CommentField, Comments, useDiscussion } from './CardComments';
import { CardDescription, type OpenDescription } from './CardDescription';
import { CardLabels } from './CardLabels';
import { changeDue, titleSession } from './details';

function Due({ due, save }: { due: string | null; save: (value: string | null) => void }) {
  const timed = !!due?.includes('T');
  const selection = due ? new Date(toDeckDate(due)) : undefined;
  function change(part: 'date' | 'time', value?: Date) {
    const next = changeDue(due, part, value);
    if (next !== due) save(next);
  }
  return (
    <>
      <DetailToggle label="Date" systemImage="calendar" testID="card-date" isOn={!!due}
        modifiers={rowChrome(10)}
        onIsOnChange={on => change('date', on ? new Date() : undefined)} />
      {due ? (
        <DatePicker title="Due" testID="card-date-picker" selection={selection} displayedComponents={['date']}
          modifiers={[...rowChrome(10), accessibilityLabel('Choose due date'), datePickerStyle('compact')]}
          onDateChange={date => change('date', date)} />
      ) : null}
      {due ? (
        <DetailToggle label="Time" systemImage="clock" testID="card-time" isOn={timed}
          modifiers={rowChrome(10)}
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

export function CardScreen({ controller, id, close, openDescription }: {
  controller: DeckBoardController; id: number; close: () => void; openDescription: OpenDescription;
}) {
  const { stacks, notice, error } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const card = controller.card(id);
  const title = card?.title;
  const text = useNativeState(title ?? '');
  const [session] = useState(() => titleSession(controller, id));
  const [message, setMessage] = useState<string>();
  const discussion = useDiscussion(controller, id, setMessage);
  const alert = <NoticeAlert title="Deck" message={notice ?? message}
    onDismiss={() => { if (notice) controller.clearNotice(); else setMessage(undefined); }} />;
  const [confirm, setConfirm] = useState<'Archive' | 'Delete'>();
  const [removing, setRemoving] = useState(false);

  useEffect(() => session.save, [session]);
  useEffect(() => session.sync(text, title), [session, text, title]);

  async function refresh() {
    session.save();
    await refreshBoard(controller, setMessage);
    await discussion.reload();
  }

  async function remove(action: 'Archive' | 'Delete') {
    session.save();
    setRemoving(true);
    try {
      if (action === 'Archive') controller.archiveCard(id);
      else controller.deleteCard(id);
      await controller.flush();
      if (!controller.card(id)) close();
      else setRemoving(false);
    } catch {
      setMessage('Could not confirm the card change. Refresh the board to check.');
      setRemoving(false);
    }
  }

  if (removing) return <LoadingState />;
  const draft = controller.commentDraft(id);
  if (!card) return (
    <ZStack>
      {alert}
      <List>
        <Text>Card unavailable</Text>
        {draft ? (
          <Section header={<Text>Unsent comment</Text>}>
            <Text>{draft}</Text>
            <Button label="Copy" onPress={() => Clipboard.setString(draft)} />
          </Section>
        ) : null}
      </List>
    </ZStack>
  );

  return (
    <Toolbar modifiers={[navigationTitle('Card Details'), toolbarTitleDisplayMode('inline')]}>
      <ZStack>
        <VStack spacing={0}>
          <List modifiers={[listStyle('insetGrouped'), scrollDismissesKeyboard('interactively'), refreshable(() => refresh())]}>
            {error ? <ErrorBanner message={error} onRetry={refresh} onDismiss={() => controller.clearError()} /> : null}
            <Section>
              <TextField testID="card-title" placeholder="Title" text={text}
                onTextChange={session.change}
                onFocusChange={focused => { if (!focused) session.finish(text); }}
                modifiers={[...rowChrome(10), accessibilityLabel('Card title'), font({ textStyle: 'title2', weight: 'bold' }),
                  textInputAutocapitalization('never'), submitLabel('done'), onSubmit(() => session.finish(text))]} />
              <CardDescription controller={controller} id={id} open={openDescription} />
              <CardLabels controller={controller} id={id} />
            </Section>
            <Section>
              <Due due={card.duedate} save={duedate => controller.updateCard(id, { duedate })} />
              <DetailToggle testID="card-done" label="Done" isOn={card.done !== null}
                modifiers={rowChrome(10)}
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
          <CommentField key={id} discussion={discussion} initial={draft} onDraft={value => controller.setCommentDraft(id, value)} />
        </VStack>
        {alert}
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
