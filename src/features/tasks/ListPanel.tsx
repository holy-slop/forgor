import { BottomSheet, Button, Form, HStack, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  disabled,
  font,
  interactiveDismissDisabled,
  padding,
  presentationDetents,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { isAllDay } from '../../model';
import { HomeEditor } from '../home/Editor';
import { destructivePrompt } from '../../ui/components/confirm';
import { SheetFieldsContext } from '../../ui/details/sheetFields';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { DueDatePicker } from './details/DueDatePicker';
import { ListPicker } from './details/ListPicker';
import { useListPanel } from './useListPanel';
import type { ListPanelProps } from './panelProps';

export function ListPanel(props: ListPanelProps) {
  const { panel, batch, accent } = props;
  const {
    lists, presented, close, title, done, destructive, count, locked, error, readOnly, doneDisabled, submit, dismissed,
    due, setDue, tags, setTags, latestTags, tagField, list, setList, refused, destination, settings, fields,
  } = useListPanel(props);
  return (
    <BottomSheet
      isPresented={presented}
      onIsPresentedChange={(shown) => {
        if (!shown) close();
      }}
      onDismiss={dismissed}
    >
      <VStack
        modifiers={[
          presentationDetents([destructive ? 'medium' : 'large']),
          interactiveDismissDisabled(locked),
          tint(accent),
        ]}
      >
        {settings ? (
          <HomeEditor
            editor={{ kind: 'List', item: settings.item }}
            lists={lists}
            blocked={locked || readOnly}
            waiting={settings.waiting}
            error={error}
            close={close}
            remove={settings.remove}
            save={settings.save}
          />
        ) : (
          <>
            <HStack modifiers={[padding({ all: 16 })]}>
              <Button
                label="Cancel"
                testID="panel-cancel"
                modifiers={[buttonStyle('borderless'), accessibilityLabel('Cancel'), disabled(locked)]}
                onPress={close}
              />
              <Spacer />
              <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
              <Spacer />
              <Button
                label={done}
                role={destructive ? 'destructive' : undefined}
                testID="panel-done"
                modifiers={[buttonStyle('borderless'),
                  accessibilityLabel(done + ' ' + title),
                  disabled(doneDisabled),
                ]}
                onPress={submit}
              />
            </HStack>
            {error ? <Text>{error}</Text> : null}
            <SheetFieldsContext.Provider value={fields}><Form modifiers={[disabled(locked)]}>
              {destructive ? <Text>{destructivePrompt(panel.kind === 'delete' ? 'delete' : 'clear', count)}</Text> : null}
              {panel.kind === 'tag' ? (
                <Section title="Tags">
                  <TagCombobox
                    testID="tag"
                    applied={tags}
                    current={latestTags}
                    onChange={setTags}
                    placeholder="Add Tag"
                    {...tagField}
                  />
                </Section>
              ) : null}
              {panel.kind === 'date' && !due ? (
                <Button
                  label={
                    due === null
                      ? 'Will remove due dates and their repeats'
                      : 'Remove Due Dates and Their Repeats'
                  }
                  testID="clear-due"
                  modifiers={[accessibilityLabel('Remove due dates and their repeats')]}
                  onPress={() => setDue(null)}
                />
              ) : null}
              {panel.kind === 'date' ? (
                <>
                  {due && isAllDay(due) ? <Text>Leave Time off to keep individual reminder times.</Text> : null}
                  <DueDatePicker value={due ?? undefined} onChange={setDue} accent={accent} />
                </>
              ) : null}
              {panel.kind === 'move' && !batch ? (
                <ListPicker lists={lists} value={list} onChange={setList} />
              ) : null}
              {batch ? (
                <Text>
                  {'Destination: ' + destination}
                </Text>
              ) : null}
              {batch?.message ? <Text>{batch.message}</Text> : null}
              {batch?.items.map((i) => (
                <Text key={i.uid}>{i.title + ' — ' + i.status}</Text>
              ))}
              {refused ? <Text>Resolve the unsaved title edit before moving.</Text> : null}
            </Form></SheetFieldsContext.Provider>
          </>
        )}
      </VStack>
    </BottomSheet>
  );
}
