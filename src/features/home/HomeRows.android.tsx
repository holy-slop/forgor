import { Column, Row as ComposeRow, Shape, Spacer, Surface, Text } from '@expo/ui/jetpack-compose';
import {
  alpha, clickable, defaultMinSize, fillMaxWidth, padding, semantics, testID, weight,
} from '@expo/ui/jetpack-compose/modifiers';

import { spoken, unspoken } from '../../../modules/forgor-compose';
import { Badge } from '../../ui/components/Badge';
import { BarButton } from '../../ui/components/BarButton';
import { Glyph } from '../../ui/components/Glyph';
import { ROW_HEIGHT, ROW_SIDE_INSET, rowChrome, useColors } from '../../ui/theme';

const tiles = [
  ['today', 'Today', 'calendar', '#007AFF'],
  ['scheduled', 'Scheduled', 'calendar.badge.clock', '#FF3B30'],
  ['all', 'All', 'tray.fill', '#48484A'],
  ['completed', 'Completed', 'checkmark', '#8E8E93'],
] as const;

const TILE = { topStart: 20, topEnd: 20, bottomStart: 20, bottomEnd: 20 };

export function Tiles({ counts, navigate }: {
  counts: Record<typeof tiles[number][0], number>;
  navigate: (value: string) => void;
}) {
  const { surfaceContainer, onSurface, onSurfaceVariant } = useColors();
  return (
    <Column verticalArrangement={{ spacedBy: 8 }} modifiers={rowChrome(8)}>
      {[0, 2].map(start => (
        <ComposeRow horizontalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth()]} key={start}>
          {tiles.slice(start, start + 2).map(([key, title, icon, color]) => (
            <Surface key={key} color={surfaceContainer} contentColor={onSurface} shape={Shape.RoundedCorner({ cornerRadii: TILE })}
              onClick={() => navigate('smart:' + title)}
              modifiers={[testID('tile-' + key), weight(1), semantics({ contentDescription: `${title}, ${counts[key] ?? 0}` }), spoken({ button: true })]}>
              <Column verticalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth(), padding(12, 12, 16, 12), unspoken()]}>
                <ComposeRow verticalAlignment="center" modifiers={[fillMaxWidth()]}>
                  <Badge icon={icon} color={color} size={36} glyphSize={20} />
                  <Spacer modifiers={[weight(1)]} />
                  <Text maxLines={1} style={{ typography: 'headlineSmall', fontWeight: 'bold' }}>{String(counts[key] ?? 0)}</Text>
                </ComposeRow>
                <Text color={onSurfaceVariant} maxLines={1} overflow="ellipsis" style={{ typography: 'titleSmall', fontWeight: '600' }}>{title}</Text>
              </Column>
            </Surface>
          ))}
        </ComposeRow>
      ))}
    </Column>
  );
}

/** Opens the search, which takes the place of the top bar. */
export function SearchPill({ onPress }: { onPress(): void }) {
  const { surfaceContainerHigh, onSurfaceVariant } = useColors();
  return (
    <Column modifiers={rowChrome(4)}>
      <Surface color={surfaceContainerHigh} contentColor={onSurfaceVariant} onClick={onPress} shape={Shape.Pill({})}
        modifiers={[testID('home-search'), fillMaxWidth(), spoken({ button: true })]}>
        <ComposeRow verticalAlignment="center" horizontalArrangement={{ spacedBy: 12 }}
          modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 48 }), padding(16, 8, 16, 8)]}>
          <Glyph name="magnifyingglass" />
          <Text style={{ typography: 'bodyLarge' }}>Search</Text>
        </ComposeRow>
      </Surface>
    </Column>
  );
}

export function Heading({ children }: { children: string }) {
  const { onSurface } = useColors();
  return (
    <Text color={onSurface} style={{ typography: 'titleMedium', fontSize: 18, fontWeight: 'bold' }}
      modifiers={[spoken({ heading: true }), fillMaxWidth(), padding(ROW_SIDE_INSET, 24, ROW_SIDE_INSET, 4)]}>
      {children}
    </Text>
  );
}

export function Row({ title, icon, color, count, status, id, action, indent, expanded, edit: opensEditor, editing, inactive, glyphSize }: {
  /** `status`: shown at the end, also in Edit mode (what the row waits for). */
  title: string; icon: string; color?: string; count?: number; status?: string; id: string; action: () => void;
  indent?: boolean; expanded?: boolean; edit?: boolean; inactive?: boolean; glyphSize?: number;
  editing: boolean;
}) {
  const { onSurface, onSurfaceVariant } = useColors();
  const folds = expanded !== undefined && !opensEditor;
  // In Edit mode the gear is its own control beside the row's button, with its own testID.
  return (
    <ComposeRow verticalAlignment="center" modifiers={[fillMaxWidth()]}>
      <ComposeRow verticalAlignment="center" horizontalArrangement={{ spacedBy: 16 }} modifiers={[
        testID(id), weight(1), ...(opensEditor ? [semantics({ contentDescription: 'Edit ' + title })] : []),
        spoken({ button: true, disabled: !!inactive, ...(folds && { state: expanded ? 'Expanded' : 'Collapsed' }), ...(opensEditor && status && { state: status }) }),
        ...(inactive ? [] : [clickable(action)]), defaultMinSize({ minHeight: ROW_HEIGHT }),
        padding(ROW_SIDE_INSET + (indent ? 28 : 0), 6, editing ? 0 : ROW_SIDE_INSET, 6), ...(inactive ? [alpha(0.38)] : []), ...(opensEditor ? [unspoken()] : []),
      ]}>
        <Badge icon={icon} color={color} glyphSize={glyphSize} />
        <Text color={onSurface} style={{ typography: 'bodyLarge' }} modifiers={[weight(1)]}>{title}</Text>
        {status ? <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{status}</Text> : null}
        {count !== undefined && !editing ? <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{String(count)}</Text> : null}
        {folds ? <Glyph name={expanded ? 'chevron.up' : 'chevron.down'} size={20} tint={onSurfaceVariant} /> : null}
      </ComposeRow>
      {opensEditor ? (
        <Column modifiers={[padding(0, 0, 4, 0)]}>
          <BarButton icon="gearshape" label={title + ' Settings'} testID={'settings-' + id} tint={onSurfaceVariant} enabled={!inactive} onPress={action} />
        </Column>
      ) : null}
    </ComposeRow>
  );
}
