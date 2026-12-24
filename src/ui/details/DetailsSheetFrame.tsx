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
import { useState, type ReactNode } from 'react';

import { useEditingActivity } from '../editingActivity';

interface FrameProps {
  isPresented: boolean;
  /** Discard the draft and close. With unsaved changes it runs only after the user confirms. */
  onCancel(): void;
  /** Save and close. */
  onDone(): void;
  /** The sheet has fully gone. */
  onDismiss?(): void;
  doneDisabled?: boolean;
  cancelDisabled?: boolean;
  /** The draft has unsaved changes: swipe-down is blocked and Cancel asks first. */
  dirty: boolean;
  /** Other reasons to block swipe-down (a save in progress, a nested draft). */
  dismissDisabled?: boolean;
  /** Disables everything in the form (read-only, saving). */
  formDisabled?: boolean;
  /** Accent colour of the controls. */
  tint?: string;
  /** Changing it remounts the header and the form (a different draft, e.g. a subtask). */
  contentKey?: string;
  /** Anchors that sit next to the form, not in it (alerts). */
  footer?: ReactNode;
  /** `${testIDPrefix}-cancel` (unless `cancelTestID`), `-done`, and the discard dialog's `-discard` and `-keep`. */
  testIDPrefix: string;
  /** The leading button's id when it isn't `${testIDPrefix}-cancel` (the conflict editor's Later). */
  cancelTestID?: string;
  /** The headline; "Details" by default. */
  title?: string;
  /** The leading button's word; "Cancel" by default (the conflict editor's "Later"). */
  cancelLabel?: string;
  /**
   * While presented the sheet counts as an editor (`editingActivity`), so the conflict editor
   * doesn't open over it. Off for the conflict editor itself.
   */
  editing?: boolean;
  /** The form's sections. */
  children: ReactNode;
}

/** The ids of the header's controls and of the discard dialog's buttons. */
export interface HeaderTestIDs { cancel: string; done: string; discard: string; keep: string }

/**
 * The header of the details sheets, like Reminders: Cancel, a headline title and a bold Done.
 * With unsaved changes (`dirty`), Cancel asks before discarding. Other sheets that should look
 * the same (the New Tag page) use it on its own.
 */
export function SheetHeader({
  title, cancelLabel = 'Cancel', onCancel, onDone, doneDisabled = false, cancelDisabled = false, dirty, testIDs,
}: {
  title: string;
  cancelLabel?: string;
  /** Discard and close. With `dirty` it runs only after the user confirms. */
  onCancel(): void;
  onDone(): void;
  doneDisabled?: boolean;
  cancelDisabled?: boolean;
  dirty: boolean;
  testIDs: HeaderTestIDs;
}) {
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
            onPress={() => { setConfirming(false); onCancel(); }} />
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
 * asks before discarding, and swipe-down is blocked while there are changes.
 */
export function DetailsSheetFrame({
  isPresented, onCancel, onDone, onDismiss, doneDisabled = false, cancelDisabled = false, dirty,
  dismissDisabled = false, formDisabled = false, tint, contentKey, footer, testIDPrefix, cancelTestID, title = 'Details',
  cancelLabel, editing = true, children,
}: FrameProps) {
  useEditingActivity(editing && isPresented);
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
        <SheetHeader title={title} cancelLabel={cancelLabel} onCancel={onCancel} onDone={onDone} doneDisabled={doneDisabled}
          cancelDisabled={cancelDisabled} dirty={dirty} testIDs={{
            cancel: cancelTestID ?? `${testIDPrefix}-cancel`, done: `${testIDPrefix}-done`,
            discard: `${testIDPrefix}-discard`, keep: `${testIDPrefix}-keep`,
          }} />
        <Form modifiers={[disabled(formDisabled)]}>{children}</Form>
        {footer}
      </VStack>
    </BottomSheet>
  );
}
