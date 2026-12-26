import { Button, HStack, Image, Menu, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';

import type { StorageIssue } from '../../data/store/localStore';
import { rowChrome, secondaryText } from '../../ui/theme';
import { GREEN, ORANGE, small } from './ConflictRow';

/** What happens next, under the issue's message. */
const DETAIL: Record<StorageIssue['kind'], string> = {
  saving: 'Forgor keeps trying until they’re saved',
  unreadable: 'Kept as they are until you discard them',
  reset: 'Its sample lists and boards were set up again.',
};

/** The header line of a Discard menu. */
const HEADER: Record<Exclude<StorageIssue['kind'], 'saving'>, string> = {
  unreadable: 'Discarding deletes what couldn’t be read. It can’t be undone.',
  reset: 'Discarding dismisses this note.',
};

/**
 * A storage issue in Sync Issues, laid out like a conflict row: the status icon, the issue's
 * message over what happens next. A failed save has nothing to choose (it goes once saving
 * recovers); unreadable saved items and a demo server reset have a menu with **Discard** (deletes
 * them, dismisses it), applied on Done.
 */
export function StorageIssueRow({ issue, discard, onDiscard, error }: {
  issue: StorageIssue;
  /** Discard is chosen. */
  discard: boolean;
  /** Choosing Discard (not for a failed save). */
  onDiscard?: () => void;
  /** Why discarding failed last time. */
  error?: string;
}) {
  const { kind, message } = issue;
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <Image systemName={discard ? 'checkmark' : 'exclamationmark.triangle'} size={17} color={discard ? GREEN : ORANGE}
        modifiers={[accessibilityLabel(discard ? 'Chosen' : onDiscard ? 'Needs a choice' : 'Waiting')]} />
      <VStack alignment="leading" spacing={2} testID={`storage-issue-${kind}`}>
        <Text modifiers={[foregroundStyle('primary'), lineLimit(2)]}>{message}</Text>
        <Text modifiers={[small, secondaryText, lineLimit(2)]}>{DETAIL[kind]}</Text>
        {error ? <Text modifiers={[small, foregroundStyle('red')]}>{error}</Text> : null}
      </VStack>
      <Spacer />
      {onDiscard && kind !== 'saving' ? (
        <Menu testID={`storage-option-${kind}`} label={
          <HStack spacing={4}>
            <Text modifiers={[lineLimit(1)]}>{discard ? 'Discard' : 'Choose'}</Text>
            <Image systemName="chevron.up.chevron.down" size={12} />
          </HStack>
        } modifiers={[buttonStyle('borderless'), accessibilityLabel('Choose for ' + message)]}>
          <Section title={HEADER[kind]}>
            <Button testID={`storage-option-${kind}-discard`} label="Discard" role="destructive"
              systemImage={discard ? 'checkmark' : undefined} onPress={onDiscard} />
          </Section>
        </Menu>
      ) : null}
    </HStack>
  );
}
