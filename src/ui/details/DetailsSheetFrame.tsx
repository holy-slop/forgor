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
  /** `${testIDPrefix}-cancel`, `-done`, and the discard dialog's `-discard` and `-keep`. */
  testIDPrefix: string;
  /** The form's sections. */
  children: ReactNode;
}

/**
 * The details sheet shared by tasks and cards, like Reminders: Cancel, "Details" and a bold Done
 * over a `Form`. Edits stay a draft until Done. Cancel without changes closes; with changes it
 * asks before discarding, and swipe-down is blocked while there are changes.
 */
export function DetailsSheetFrame({
  isPresented, onCancel, onDone, onDismiss, doneDisabled = false, cancelDisabled = false, dirty,
  dismissDisabled = false, formDisabled = false, tint, contentKey, footer, testIDPrefix, children,
}: FrameProps) {
  const [confirming, setConfirming] = useState(false);
  const cancel = () => (dirty ? setConfirming(true) : onCancel());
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
        <HStack modifiers={[padding({ horizontal: 20, top: 18, bottom: 8 })]}>
          <ConfirmationDialog title="Discard changes?" titleVisibility="hidden"
            isPresented={confirming} onIsPresentedChange={setConfirming}>
            <ConfirmationDialog.Trigger>
              <Button label="Cancel" testID={`${testIDPrefix}-cancel`} onPress={cancel}
                modifiers={[buttonStyle('borderless'), disabled(cancelDisabled), accessibilityLabel('Cancel')]} />
            </ConfirmationDialog.Trigger>
            <ConfirmationDialog.Actions>
              <Button label="Discard Changes" role="destructive" testID={`${testIDPrefix}-discard`}
                modifiers={[accessibilityLabel('Discard Changes')]}
                onPress={() => { setConfirming(false); onCancel(); }} />
              <Button label="Keep Editing" role="cancel" testID={`${testIDPrefix}-keep`}
                modifiers={[accessibilityLabel('Keep Editing')]} onPress={() => setConfirming(false)} />
            </ConfirmationDialog.Actions>
          </ConfirmationDialog>
          <Spacer />
          <Text modifiers={[font({ textStyle: 'headline' })]}>Details</Text>
          <Spacer />
          <Button label="Done" testID={`${testIDPrefix}-done`} onPress={onDone}
            modifiers={[buttonStyle('borderless'), bold(), disabled(doneDisabled), accessibilityLabel('Done')]} />
        </HStack>
        <Form modifiers={[disabled(formDisabled)]}>{children}</Form>
        {footer}
      </VStack>
    </BottomSheet>
  );
}
