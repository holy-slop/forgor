import { Box, Column, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxSize, fillMaxWidth, padding, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import { useMemo, useState, type ReactNode } from 'react';

import { Sheet, spoken, steadyScroll, systemBarsPadding, useSheetBack, useSheetGuard } from '../../../modules/forgor-compose';
import { BarButton } from '../components/BarButton';
import { Dialog } from '../components/Dialog';
import { FormContext } from '../components/Form';
import { useEditingActivity } from '../editingActivity';
import { ROW_SIDE_INSET, useColors } from '../theme';
import type { FrameProps, SheetHeaderProps } from './frameProps';
import { SheetFieldsContext, useSheetFields } from './sheetFields';

export type { HeaderTestIDs } from './frameProps';

/**
 * The header of a sheet: Cancel (a cross), the title and Done. With unsaved changes (`dirty`) Cancel asks
 * before discarding, and so do Android's other ways to close the sheet: swiping it down, Back and a tap
 * beside it. `guarded` asks for those only, for a page whose Cancel closes at once. With `isDirty` Cancel and
 * Back ask it instead of `dirty`, which is as old as what is drawn.
 */
export function SheetHeader({
  title, cancelLabel = 'Cancel', onCancel, onDone, doneDisabled = false, cancelDisabled = false, dirty, isDirty, guarded = dirty, doneLabel = 'Done', testIDs,
}: SheetHeaderProps & { isDirty?(): boolean; guarded?: boolean; doneLabel?: string }) {
  const [confirming, setConfirming] = useState(false);
  const ask = () => { if (!cancelDisabled) setConfirming(true); };
  useSheetGuard(guarded, ask);
  const cancel = () => (isDirty?.() ?? dirty ? ask : onCancel)();
  useSheetBack(isDirty !== undefined && !cancelDisabled, cancel);
  const { onSurface } = useColors();
  return (
    <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(4, 0, 8, 8)]}>
      {cancelLabel === 'Cancel'
        ? <BarButton icon="xmark" label="Cancel" testID={testIDs.cancel} enabled={!cancelDisabled} onPress={cancel} />
        : <TextButton enabled={!cancelDisabled} onClick={cancel} modifiers={[testID(testIDs.cancel)]}><Text>{cancelLabel}</Text></TextButton>}
      <Box modifiers={[weight(1), padding(8, 0, 8, 0)]}>
        <Text color={onSurface} maxLines={1} overflow="ellipsis" style={{ typography: 'titleLarge' }} modifiers={[spoken({ heading: true })]}>
          {title}
        </Text>
      </Box>
      <TextButton enabled={!doneDisabled} onClick={onDone} modifiers={[testID(testIDs.done)]}>
        <Text style={{ typography: 'labelLarge', fontWeight: 'bold' }}>{doneLabel}</Text>
      </TextButton>
      <Dialog isPresented={confirming} title="Discard changes?" onDismiss={() => setConfirming(false)}
        confirm={{
          label: 'Discard', accessibilityLabel: 'Discard Changes', role: 'destructive', testID: testIDs.discard,
          onPress: () => { setConfirming(false); onCancel(true); },
        }}
        cancel={{ label: 'Keep Editing', testID: testIDs.keep, onPress: () => setConfirming(false) }} />
    </Row>
  );
}

/** What is below a `SheetHeader`: cards (`FormSection`) in a column that scrolls and fills the sheet. */
export function SheetBody({ children }: { children: ReactNode }) {
  return (
    <Column verticalArrangement={{ spacedBy: 16 }}
      modifiers={[weight(1), fillMaxWidth(), steadyScroll(), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 8)]}>
      {children}
      {/* It scrolls behind the navigation bar. */}
      <Box modifiers={[systemBarsPadding({ bottom: true })]} />
    </Column>
  );
}

/**
 * The details sheet shared by tasks and cards: Cancel, "Details" and Done over the form's sections. Edits
 * stay a draft until Done. Without changes every way to close it does; with changes it asks before
 * discarding them. Text left in Add Tag or Add Subtask is a change too, and Done adds it. `dismissDisabled`
 * alone keeps it open without a question.
 */
export function DetailsSheetFrame({ isPresented, onCancel, onDismiss, ...props }: FrameProps) {
  useEditingActivity((props.editing ?? true) && isPresented);
  const { surfaceContainer } = useColors();
  return (
    <Sheet isPresented={isPresented} onClose={onCancel} onDismiss={onDismiss} containerColor={surfaceContainer}>
      <Frame key={props.contentKey} {...props} onCancel={onCancel} />
    </Sheet>
  );
}

function Frame({
  onCancel, onDone, doneDisabled = false, cancelDisabled = false, dirty: isDraftDirty, isDirty, dismissDisabled = false, formDisabled = false, tint,
  footer, testIDPrefix, cancelTestID, title = 'Details', cancelLabel, children,
}: Omit<FrameProps, 'isPresented' | 'onDismiss'>) {
  const { fields, hasText } = useSheetFields();
  const dirty = isDraftDirty || hasText;
  // With changes the header's own guard asks. This one must not come after it, as the last one is used.
  useSheetGuard(dismissDisabled && !dirty, () => {});
  const done = () => {
    fields.finish();
    onDone();
  };
  const form = useMemo(() => ({ disabled: formDisabled, tint }), [formDisabled, tint]);
  return (
    <Column modifiers={[fillMaxSize()]}>
      <SheetHeader title={title} cancelLabel={cancelLabel} onCancel={onCancel} onDone={done} doneDisabled={doneDisabled}
        cancelDisabled={cancelDisabled} dirty={dirty} isDirty={isDirty && (() => { fields.hear(); return fields.hasText() || isDirty(); })} testIDs={{
          cancel: cancelTestID ?? `${testIDPrefix}-cancel`, done: `${testIDPrefix}-done`,
          discard: `${testIDPrefix}-discard`, keep: `${testIDPrefix}-keep`,
        }} />
      <SheetFieldsContext.Provider value={fields}>
        <FormContext.Provider value={form}><SheetBody>{children}</SheetBody></FormContext.Provider>
      </SheetFieldsContext.Provider>
      {footer}
    </Column>
  );
}
