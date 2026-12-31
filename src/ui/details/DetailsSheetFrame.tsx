import { BottomSheet, Button, ConfirmationDialog, Form, HStack, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  bold,
  buttonStyle,
  disabled,
  font,
  interactiveDismissDisabled,
  padding,
  presentationDetents,
  tint as tintModifier,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { useEditingActivity } from '../editingActivity';
import type { FrameProps, SheetHeaderProps } from './frameProps';
import { SheetFieldsContext, useSheetFields } from './sheetFields';

export type { HeaderTestIDs } from './frameProps';

/**
 * The header of the details sheets, like Reminders: Cancel, a headline title and a bold Done.
 * With unsaved changes (`dirty`), Cancel asks before discarding. Other sheets that should look
 * the same (the New Tag page) use it on its own.
 */
export function SheetHeader({
  title, cancelLabel = 'Cancel', onCancel, onDone, doneDisabled = false, cancelDisabled = false, dirty, testIDs,
}: SheetHeaderProps) {
  const [confirming, setConfirming] = useState(false);
  const cancel = () => (dirty ? setConfirming(true) : onCancel());
  return (
    <HStack modifiers={[padding({ horizontal: 20, top: 18, bottom: 8 })]}>
      <ConfirmationDialog title="Discard changes?" titleVisibility="hidden"
        isPresented={confirming} onIsPresentedChange={setConfirming}>
        <ConfirmationDialog.Trigger>
          <Button label={cancelLabel} testID={testIDs.cancel} onPress={cancel}
            modifiers={[buttonStyle('borderless'), disabled(cancelDisabled), accessibilityLabel(cancelLabel)]} />
        </ConfirmationDialog.Trigger>
        <ConfirmationDialog.Actions>
          <Button label="Discard Changes" role="destructive" testID={testIDs.discard}
            modifiers={[accessibilityLabel('Discard Changes')]}
            onPress={() => { setConfirming(false); onCancel(true); }} />
          <Button label="Keep Editing" role="cancel" testID={testIDs.keep}
            modifiers={[accessibilityLabel('Keep Editing')]} onPress={() => setConfirming(false)} />
        </ConfirmationDialog.Actions>
      </ConfirmationDialog>
      <Spacer />
      <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
      <Spacer />
      <Button label="Done" testID={testIDs.done} onPress={onDone}
        modifiers={[buttonStyle('borderless'), bold(), disabled(doneDisabled), accessibilityLabel('Done')]} />
    </HStack>
  );
}

/**
 * The details sheet shared by tasks and cards, like Reminders: Cancel, "Details" and a bold Done
 * over a `Form`. Edits stay a draft until Done. Cancel without changes closes; with changes it
 * asks before discarding, and swipe-down is blocked while there are changes. Text left in Add Tag or Add Subtask
 * is a change too, and Done adds it.
 */
export function DetailsSheetFrame({
  isPresented, onCancel, onDone, onDismiss, doneDisabled = false, cancelDisabled = false, dirty: isDraftDirty,
  dismissDisabled = false, formDisabled = false, tint, contentKey, footer, testIDPrefix, cancelTestID, title = 'Details',
  cancelLabel, editing = true, children,
}: FrameProps) {
  useEditingActivity(editing && isPresented);
  const { fields, hasText } = useSheetFields();
  const dirty = isDraftDirty || hasText;
  return (
    <BottomSheet
      isPresented={isPresented}
      onIsPresentedChange={shown => { if (!shown) onCancel(); }}
      onDismiss={onDismiss}>
      <VStack key={contentKey} spacing={0} modifiers={[
        ...(tint ? [tintModifier(tint)] : []),
        presentationDetents(['large']),
        interactiveDismissDisabled(dirty || dismissDisabled),
      ]}>
        <SheetHeader title={title} cancelLabel={cancelLabel} onCancel={onCancel} doneDisabled={doneDisabled}
          onDone={() => { fields.finish(); onDone(); }} cancelDisabled={cancelDisabled} dirty={dirty} testIDs={{
            cancel: cancelTestID ?? `${testIDPrefix}-cancel`, done: `${testIDPrefix}-done`,
            discard: `${testIDPrefix}-discard`, keep: `${testIDPrefix}-keep`,
          }} />
        <SheetFieldsContext.Provider value={fields}>
          <Form modifiers={[disabled(formDisabled)]}>{children}</Form>
        </SheetFieldsContext.Provider>
        {footer}
      </VStack>
    </BottomSheet>
  );
}
