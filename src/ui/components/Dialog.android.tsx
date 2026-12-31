import { AlertDialog, Column, Text, TextButton } from '@expo/ui/jetpack-compose';
import { semantics, testID, verticalScroll } from '@expo/ui/jetpack-compose/modifiers';
import type { ReactNode } from 'react';

import { unspoken } from '../../../modules/forgor-compose';
import { useColors } from '../theme';

interface DialogAction {
  label: string;
  testID: string;
  /** What TalkBack says instead of `label`. */
  accessibilityLabel?: string;
  role?: 'destructive';
  disabled?: boolean;
  onPress(): void;
}

/** A Material dialog. Back and a tap beside it call `onDismiss`, as `cancel` usually does. */
export function Dialog({ isPresented, title, message, confirm, cancel, onDismiss, children }: {
  isPresented: boolean;
  title: string;
  message?: string;
  /** The answer it is about; more than one are put below each other. */
  confirm: DialogAction | readonly DialogAction[];
  cancel?: DialogAction;
  onDismiss(): void;
  /** Below the message. */
  children?: ReactNode;
}) {
  if (!isPresented) return null;
  const answers = 'label' in confirm ? [confirm] : confirm;
  return (
    <AlertDialog onDismissRequest={onDismiss}>
      <AlertDialog.Title><Text style={{ typography: 'headlineSmall' }}>{title}</Text></AlertDialog.Title>
      {message || children ? (
        <AlertDialog.Text>
          <Column verticalArrangement={{ spacedBy: 16 }} modifiers={[verticalScroll()]}>
            {message ? <Text style={{ typography: 'bodyMedium' }}>{message}</Text> : null}
            {children}
          </Column>
        </AlertDialog.Text>
      ) : null}
      <AlertDialog.ConfirmButton>
        {answers.length === 1 ? <Answer {...answers[0]} /> : (
          <Column horizontalAlignment="end">{answers.map(answer => <Answer key={answer.testID} {...answer} />)}</Column>
        )}
      </AlertDialog.ConfirmButton>
      {cancel ? <AlertDialog.DismissButton><Answer {...cancel} /></AlertDialog.DismissButton> : null}
    </AlertDialog>
  );
}

function Answer({ label, testID: id, accessibilityLabel, role, disabled = false, onPress }: DialogAction) {
  const { error } = useColors();
  return (
    <TextButton enabled={!disabled} onClick={onPress} colors={role === 'destructive' ? { contentColor: error } : undefined}
      modifiers={[testID(id), ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : [])]}>
      <Text style={{ typography: 'labelLarge' }} modifiers={accessibilityLabel ? [unspoken()] : []}>{label}</Text>
    </TextButton>
  );
}
