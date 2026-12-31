import { Button, HStack, Image, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityHint, accessibilityLabel, accessibilityRemoveTraits, accessibilityValue,
  background, buttonStyle, disabled, font, foregroundStyle, frame, hidden, lineLimit, minimumScaleFactor,
  listRowBackground, listRowInsets, listRowSeparator, listRowSeparatorTint, moveDisabled, padding, shapes,
} from '@expo/ui/swift-ui/modifiers';
import { PlatformColor } from 'react-native';
import { Badge } from '../../ui/components/Badge';
import { rowChrome, rowHitShape, secondaryText } from '../../ui/theme';

const tiles = [
  ['today', 'Today', 'calendar', '#007AFF'],
  ['scheduled', 'Scheduled', 'calendar', '#FF3B30'],
  ['all', 'All', 'tray.fill', '#48484A'],
  ['completed', 'Completed', 'checkmark', '#8E8E93'],
] as const;

// Reserve a full Dynamic Type line even when a long label or count scales down.
function TileText({ children, count = false }: { children: string; count?: boolean }) {
  return (
    <ZStack alignment={count ? 'trailing' : 'leading'} modifiers={[
      count ? font({ textStyle: 'title', weight: 'bold' }) : font({ textStyle: 'subheadline', weight: 'semibold' }),
    ]}>
      <Text modifiers={[hidden()]}>M</Text>
      <Text modifiers={[lineLimit(1), minimumScaleFactor(0.5), ...(count ? [] : [secondaryText])]}>{children}</Text>
    </ZStack>
  );
}

export function Tiles({ counts, navigate }: {
  counts: Record<typeof tiles[number][0], number>;
  navigate: (value: string) => void;
}) {
  return (
    // No side insets: the grid's outer edges line up with the sections' edges. (`listRowInsets({})`
    // is a no-op, so the rowChrome 16 pt sides used to apply.)
    <VStack spacing={10} modifiers={[
      listRowSeparator('hidden'), listRowSeparatorTint('clear'),
      listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 }), listRowBackground('clear'),
    ]}>
      {[0, 2].map(start => (
        <HStack spacing={10} key={start}>
          {tiles.slice(start, start + 2).map(([key, title, icon, color]) => (
            <Button key={key} testID={'tile-' + key} onPress={() => navigate('smart:' + title)}
              modifiers={[buttonStyle('plain'), accessibilityElement('combine'), accessibilityRemoveTraits(['isSelected']),
                accessibilityLabel(title), accessibilityValue(String(counts[key]))]}>
              <VStack alignment="leading" spacing={8} modifiers={[
                frame({ maxWidth: Infinity, alignment: 'leading' }), padding({ all: 12 }),
                background(PlatformColor('secondarySystemGroupedBackground'), shapes.roundedRectangle({ cornerRadius: 16 })),
                rowHitShape(),
              ]}>
                <HStack>
                  <Badge icon={icon} color={color} size={30} glyphSize={17} />
                  <Spacer />
                  <TileText count>{String(counts[key])}</TileText>
                </HStack>
                <TileText>{title}</TileText>
              </VStack>
            </Button>
          ))}
        </HStack>
      ))}
    </VStack>
  );
}

export function Heading({ children }: { children: string }) {
  return <Text modifiers={[font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle('primary')]}>{children}</Text>;
}

export function Row({ title, icon, color, count, status, id, action, indent, expanded, edit: opensEditor, editing, accessibilitySize, inactive, glyphSize }: {
  /** `status`: shown at the end, also in Edit mode (what the row waits for). */
  title: string; icon: string; color?: string; count?: number; status?: string; id: string; action: () => void;
  indent?: boolean; expanded?: boolean; edit?: boolean; inactive?: boolean; glyphSize?: number;
  editing: boolean; accessibilitySize: boolean;
}) {
  const constrainTitle = editing && accessibilitySize;
  const fixedIcon = editing && !accessibilitySize;
  const hint = expanded === undefined ? '' : expanded ? 'Collapse ' : 'Expand ';
  // The same wrapper in and out of edit mode, so Edit and Done don't remount the rows. In edit mode
  // the gear is its own control beside the row's button (Task 3 carry-forward): a control inside the
  // row's button would share its accessibility element and testID.
  return (
    <HStack spacing={8} modifiers={[...rowChrome(0), moveDisabled(!!inactive)]}>
      <Button testID={id} onPress={action} modifiers={[
        frame({ maxWidth: Infinity, alignment: 'leading' }), buttonStyle('plain'), rowHitShape(), disabled(!!inactive),
        accessibilityElement('combine'), accessibilityLabel((opensEditor ? '' : hint) + title),
        ...(opensEditor ? [accessibilityHint('Edit ' + title)] : []),
        accessibilityValue(status ?? (count === undefined || editing ? '' : String(count))),
      ]}>
        <HStack spacing={constrainTitle ? 8 : 12} modifiers={[
          padding({ top: 10, bottom: 10, leading: indent ? 26 : 0 }), frame({ maxWidth: Infinity, alignment: 'leading' }),
          rowHitShape(),
        ]}>
          <Badge icon={icon} color={color} glyphSize={glyphSize} />
          <Text modifiers={constrainTitle ? [
            lineLimit(1), minimumScaleFactor(0.5), frame({ maxWidth: Infinity, alignment: 'leading' }),
          ] : []}>{title}</Text>
          {!constrainTitle ? <Spacer /> : null}
          {status ? <Text modifiers={[secondaryText]}>{status}</Text> : null}
          {count !== undefined && !editing ? <Text modifiers={[secondaryText]}>{String(count)}</Text> : null}
          {!opensEditor ? (
            <Image systemName={expanded ? 'chevron.down' : 'chevron.right'} size={fixedIcon ? 13 : undefined}
              modifiers={fixedIcon ? [secondaryText] : [secondaryText, font({ textStyle: 'footnote' })]} />
          ) : null}
        </HStack>
      </Button>
      {opensEditor ? (
        <Button testID={'settings-' + id} onPress={action}
          modifiers={[buttonStyle('plain'), disabled(!!inactive), accessibilityLabel(title + ' Settings')]}>
          <Image systemName="gearshape" size={fixedIcon ? 18 : undefined}
            modifiers={fixedIcon ? [secondaryText] : [secondaryText, font({ textStyle: 'body' })]} />
        </Button>
      ) : null}
    </HStack>
  );
}
