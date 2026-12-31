import { Column, Text } from '@expo/ui/jetpack-compose';
import { fillMaxSize, padding } from '@expo/ui/jetpack-compose/modifiers';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Sheet, useSheetGuard } from '../../../modules/forgor-compose';
import { isAllDay } from '../../model';
import { destructivePrompt } from '../../ui/components/confirm';
import { Dialog } from '../../ui/components/Dialog';
import { FormContext, FormRow, FormSection } from '../../ui/components/Form';
import { SheetBody, SheetHeader } from '../../ui/details/DetailsSheetFrame';
import { LastLetters } from '../../ui/details/lastLetters';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { HomeEditor } from '../home/Editor';
import { DueDatePicker } from './details/DueDatePicker';
import { ListPicker } from './details/ListPicker';
import type { ListPanelProps } from './panelProps';
import { useListPanel } from './useListPanel';

const IDS = { cancel: 'panel-cancel', done: 'panel-done', discard: 'panel-discard', keep: 'panel-keep' };

/** What a list screen opens over itself. Delete and Clear Completed only ask, so they are dialogs; the others are sheets. */
export function ListPanel(props: ListPanelProps) {
  const { panel, batch, accent } = props;
  const { surfaceContainer } = useColors();
  const state = useListPanel(props);
  const {
    lists, presented, close, title, done, destructive, count, locked, error, readOnly, doneDisabled, submit, dismissed,
    due, setDue, tags, setTags, latestTags, tagField, list, setList, refused, destination, settings,
  } = state;
  const [fields] = useState(() => new Set<() => void>());
  const form = useMemo(() => ({ disabled: locked, tint: accent }), [locked, accent]);
  if (destructive) {
    return (
      <>
        <Dialog isPresented={presented} title={title} message={destructivePrompt(panel.kind === 'delete' ? 'delete' : 'clear', count)} onDismiss={close}
          confirm={{
            label: done, accessibilityLabel: done + ' ' + title, role: 'destructive', testID: IDS.done, disabled: doneDisabled, onPress: submit,
          }}
          cancel={{ label: 'Cancel', testID: IDS.cancel, disabled: locked, onPress: close }}>
          {error ? <ErrorText>{error}</ErrorText> : null}
        </Dialog>
        {presented ? null : <Gone onGone={dismissed} />}
      </>
    );
  }
  // Something was chosen that closing would lose. A move that has begun has nothing more to lose.
  const changed = due !== undefined || tags.length > 0 || (list !== props.source.listId && !batch);
  return (
    <Sheet isPresented={presented} onClose={close} onDismiss={dismissed} containerColor={surfaceContainer}>
      <Locked locked={locked}>
        {settings ? (
          <HomeEditor editor={{ kind: 'List', item: settings.item }} lists={lists} blocked={locked || readOnly} error={error}
            close={close} remove={settings.remove} save={settings.save} />
        ) : (
          <Column modifiers={[fillMaxSize()]}>
            <SheetHeader title={title} dirty={false} guarded={changed && !locked} onCancel={close} cancelDisabled={locked}
              onDone={() => { fields.forEach(report => report()); submit(); }} doneDisabled={doneDisabled} doneLabel={done} testIDs={IDS} />
            <LastLetters.Provider value={fields}><FormContext.Provider value={form}>
              <SheetBody>
                {error ? <ErrorText>{error}</ErrorText> : null}
                {panel.kind === 'tag' ? (
                  <FormSection title="Tags">
                    <TagCombobox testID="tag" applied={tags} current={latestTags} onChange={setTags} placeholder="Add Tag" {...tagField} />
                  </FormSection>
                ) : null}
                {panel.kind === 'date' ? (
                  <>
                    <DueDatePicker value={due ?? undefined} onChange={setDue} accent={accent} />
                    {due && isAllDay(due) ? <Hint>Leave Time off to keep individual reminder times.</Hint> : null}
                    {due ? null : (
                      <FormSection>
                        <FormRow testID="clear-due" accessibilityLabel="Remove due dates and their repeats"
                          accessibilityState={due === null ? 'Will remove due dates and their repeats' : undefined} labelColor={due === null ? undefined : accent}
                          label={due === null ? 'Will remove due dates and their repeats' : 'Remove Due Dates and Their Repeats'}
                          onPress={() => setDue(null)} />
                      </FormSection>
                    )}
                  </>
                ) : null}
                {panel.kind === 'move' && !batch ? <ListPicker lists={lists} value={list} onChange={setList} /> : null}
                {batch ? (
                  <FormSection title={'Destination: ' + destination}>
                    {batch.items.map(({ uid, title: moved, status }) => <FormRow key={uid} label={moved} subtitle={status} />)}
                  </FormSection>
                ) : null}
                {batch?.message ? <ErrorText>{batch.message}</ErrorText> : null}
                {refused ? <ErrorText>Resolve the unsaved title edit before moving.</ErrorText> : null}
              </SheetBody>
            </FormContext.Provider></LastLetters.Provider>
          </Column>
        )}
      </Locked>
    </Sheet>
  );
}

function Hint({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return <Text color={onSurfaceVariant} style={{ typography: 'bodySmall' }} modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>{children}</Text>;
}

function ErrorText({ children }: { children: string }) {
  const { error } = useColors();
  return <Text color={error} style={{ typography: 'bodyMedium' }} modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>{children}</Text>;
}

/** Around a sheet's content: nothing closes the sheet while its action runs, and there is nothing to ask. */
function Locked({ locked, children }: { locked: boolean; children: ReactNode }) {
  useSheetGuard(locked, () => {});
  return children;
}

/** A dialog goes at once, unlike a sheet, which reports when it has slid out. */
function Gone({ onGone }: { onGone(): void }) {
  const latest = useRef(onGone);
  useEffect(() => latest.current(), []);
  return null;
}
