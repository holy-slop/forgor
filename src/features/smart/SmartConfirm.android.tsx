import { Dialog } from '../../ui/components/Dialog';
import { confirmWords, type SmartConfirmProps } from './smartProps';

/** Confirms deleting the Smart List ('delete') or clearing completed reminders (the months to keep). */
export function SmartConfirm({ choice, cancel, confirm }: SmartConfirmProps) {
  const { destructive, message } = confirmWords(choice);
  return (
    <Dialog isPresented={choice !== undefined} title={destructive + '?'} message={message} onDismiss={cancel}
      confirm={{ label: destructive, role: 'destructive', testID: 'smart-confirm', onPress: confirm }}
      cancel={{ label: 'Cancel', testID: 'smart-cancel', onPress: cancel }} />
  );
}
