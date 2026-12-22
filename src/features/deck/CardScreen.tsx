import {
  Alert, Button, DatePicker, List, Menu, Picker, Section, Text, TextField, type TextFieldRef, Toolbar, ToolbarItem, useNativeState, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, datePickerStyle, font, lineLimit, tint, listStyle, navigationTitle, onSubmit, pickerStyle, refreshable,
  scrollDismissesKeyboard,
  submitLabel, tag, textInputAutocapitalization, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Clipboard, useWindowDimensions } from 'react-native';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { type DeckBoardController, toDeckDate } from '../../data/deck';
import { DetailToggle } from '../../ui/components/DetailToggle';
import { useDeckNotices } from './useDeckNotices';
import { ErrorBanner, LoadingState } from '../../ui/components/States';
import { useReturnKey } from '../../ui/returnKey';
import { rowChrome } from '../../ui/theme';
import { displayColor, refreshBoard } from './board';
import { CommentField, Comments, useDiscussion } from './CardComments';
import { CardDescriptionField } from './CardDescriptionField';
import { CardLabels } from './CardLabels';
import { changeDue, titleSession } from './details';
import { decideSave } from './editor/dirty';

function Due({ accent, due, save }: { accent: string; due: string | null; save: (value: string | null) => void }) {
  const timed = !!due?.includes('T');
  const selection = due ? new Date(toDeckDate(due)) : undefined;
  function change(part: 'date' | 'time', value?: Date) {
    const next = changeDue(due, part, value);
    if (next !== due) save(next);
  }
  return (
    <>
      <DetailToggle label="Date" systemImage="calendar" testID="card-date" isOn={!!due}
        modifiers={[...rowChrome(10), tint(accent)]}
        onIsOnChange={on => change('date', on ? new Date() : undefined)} />
      {due ? (
        <DatePicker title="Due" testID="card-date-picker" selection={selection} displayedComponents={['date']}
          modifiers={[...rowChrome(10), accessibilityLabel('Choose due date'), datePickerStyle('compact')]}
          onDateChange={date => change('date', date)} />
      ) : null}
      {due ? (
        <DetailToggle label="Time" systemImage="clock" testID="card-time" isOn={timed}
          modifiers={[...rowChrome(10), tint(accent)]}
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

/**
 * Interim, until the card details sheet (Task 15) holds the description in its draft: the edit
 * started by the first change is saved when the field loses focus or the screen closes, and only
 * when the text differs from the server text it started from.
 */
function descriptionSession(controller: DeckBoardController, id: number) {
  let edit: { original: string; baseline: string; text: string } | undefined;
  return {
    change(text: string) {
      const markdown = controller.card(id)?.description ?? '';
      edit ??= { original: controller.descriptionDraft(id)?.original ?? markdown, baseline: markdown, text };
      edit.text = text;
    },
    save() {
      const current = edit;
      edit = undefined;
      if (!current) return;
      const decision = decideSave(current.baseline, current.baseline, current.text);
      if (decision.write) {
        controller.saveDescription(id, { original: current.original, markdown: decision.markdown, plain: true });
      }
    },
  };
}

export function CardScreenDescription({ controller, id }: { controller: DeckBoardController; id: number }) {
  const markdown = controller.card(id)?.description ?? '';
  const failed = controller.descriptionDraft(id);
  const [session] = useState(() => descriptionSession(controller, id));
  const [text, setText] = useState<string>();
  useEffect(() => session.save, [session]);
  return (
    <CardDescriptionField markdown={markdown} draft={text ?? markdown} docKey={controller.boardId + ':' + id}
      onChange={value => {
        session.change(value);
        setText(value);
      }}
      onBlur={() => {
        session.save();
        setText(undefined);
      }}
      recovery={failed && {
        pending: failed.pending, markdown: failed.markdown, onDiscard: () => controller.discardDescription(id),
      }} />
  );
}

export function CardScreen({ controller, id, close }: {
  controller: DeckBoardController; id: number; close: () => void;
}) {
  const { board, stacks, error } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const accent = displayColor(board.color);
  const large = useWindowDimensions().fontScale >= 1.35;
  const titleField = useRef<TextFieldRef>(null);
  const [labels, setLabels] = useState<'picker' | 'new'>();
  const card = controller.card(id);
  const title = card?.title;
  const text = useNativeState(title ?? '');
  const [session] = useState(() => titleSession(controller, id));
  // Large text wraps the title (vertical axis), where Return arrives as "\n". The worklet turns it
  // into a space on the UI thread before it is drawn (`useReturnKey`); then the title is saved and
  // editing ends. A horizontal field never reports a newline.
  const onTitleText = useReturnKey(text, 'space', (value, returned) => {
    if (!returned) return session.change(value);
    session.finish(text);
    void titleField.current?.blur().catch(() => {});
  });
  const { alert, notify } = useDeckNotices(controller);
  const discussion = useDiscussion(controller, id, notify);
  const [confirm, setConfirm] = useState<'Archive' | 'Delete'>();
  const [removing, setRemoving] = useState(false);

  useEffect(() => session.save, [session]);
  useEffect(() => session.sync(text, title), [session, text, title]);

  async function refresh() {
    session.save();
    await refreshBoard(controller, notify);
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
      notify('Could not confirm the card change. Refresh the board to check.');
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
              <TextField ref={titleField} axis={large ? 'vertical' : 'horizontal'} testID="card-title" placeholder="Title" text={text}
                onTextChange={onTitleText}
                onFocusChange={focused => { if (!focused) session.finish(text); }}
                modifiers={[...rowChrome(10), accessibilityLabel('Card title'), ...(large ? [lineLimit()] : []),
                  font({ textStyle: 'title2', weight: 'bold' }),
                  textInputAutocapitalization('never'), submitLabel('done'), onSubmit(() => session.finish(text))]} />
              <CardScreenDescription controller={controller} id={id} />
              <CardLabels panel={labels} show={setLabels} alert={alert} controller={controller} id={id} />
            </Section>
            <Section>
              <Due accent={accent} due={card.duedate} save={duedate => controller.updateCard(id, { duedate })} />
              <DetailToggle testID="card-done" label="Done" isOn={card.done !== null}
                modifiers={[...rowChrome(10), tint(accent)]}
                onIsOnChange={done => controller.setDone(id, done)} />
              <Picker testID="card-column" label="Column" selection={card.stackId}
                modifiers={[...rowChrome(10), accessibilityLabel('Column'), pickerStyle('menu')]}
                onSelectionChange={(stack: number) => {
                  if (stack !== card.stackId) controller.moveCardToStackEnd(id, stack);
                }}>
                {stacks.map(s => <Text key={s.id} modifiers={[tag(s.id)]}>{s.title}</Text>)}
              </Picker>
            </Section>
            <Section><Comments large={large} discussion={discussion} /></Section>
            {large ? <Section><CommentField key={id} large discussion={discussion} /></Section> : null}
          </List>
          {!large ? <CommentField key={id} discussion={discussion} /> : null}
        </VStack>
        {!confirm && !labels ? alert : null}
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
