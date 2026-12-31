import { Box, Column, Shape, Surface, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import type { ReactElement, ReactNode } from 'react';

import { ReorderableList, spoken, systemBarsPadding, useSheetGuard } from '../../../modules/forgor-compose';
import type { ColumnView } from '../../data/store/boardSession';
import { sameColor } from '../../model/color';
import { Badge } from '../../ui/components/Badge';
import { BarButton } from '../../ui/components/BarButton';
import { Dialog } from '../../ui/components/Dialog';
import { FormRow, FormSection } from '../../ui/components/Form';
import { Glyph } from '../../ui/components/Glyph';
import { ContainerLocation } from '../../ui/details/LocationRow';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { labelColor } from '../../ui/shownColor';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { LabelForm } from './LabelForm';
import { useBoardSettings, type BoardSettingsProps } from './useBoardSettings';

export type { BoardSettingsPage } from './useBoardSettings';

const GAP = 16;

type Item = { kind: 'column'; key: string; column: ColumnView; isFirst: boolean } | { kind: 'part'; key: string; element: ReactElement };
const part = (key: string, element: ReactElement): Item => ({ kind: 'part', key: 'forgor:' + key, element });
const keyOf = (item: Item) => item.key;
const sectionOf = (item: Item) => item.kind === 'column' ? 'columns' : undefined;

/**
 * Everything about a board on one page: the name and colour (saved on Done), the columns, the tags, the
 * Location, then Archive Board and Delete Board. Columns, tags and the board change at once; deleting and
 * archiving ask first. Put it in a `Sheet`.
 *
 * The page is one `ReorderableList`, whose rows are its parts, so that columns can be dragged while it
 * scrolls: a list of its own for them couldn't scroll within the page.
 */
export function BoardSettings(props: BoardSettingsProps) {
  const { session, onClose, alert } = props;
  const { error } = useColors();
  const {
    board, columns, labels, archivable, accent, draft, setDraft, opened, page, setPage, main, setConfirm, question, saveColumn, dropColumn, save,
  } = useBoardSettings(props);
  const dirty = draft.name !== opened.name || !sameColor(draft.color, opened.color);
  // On another page the board's own name and colour can't be seen: closing leads back to them first.
  useSheetGuard(dirty && page.kind !== 'Board Settings', main);

  if (page.kind === 'Add Column' || page.kind === 'Rename Column') {
    const column = page.kind === 'Rename Column' ? page.column : undefined;
    return (
      <SettingsSheet key={page.kind + (column?.id ?? '')} nested title={page.kind} name={column?.title ?? ''} placeholder="Column Name"
        autoFocus tint={accent} footer={alert} onCancel={main} onSave={({ name }) => saveColumn(column, name)} />
    );
  }
  if (page.kind === 'Add Label' || page.kind === 'Edit Label') {
    const label = page.kind === 'Edit Label' ? page.label : undefined;
    return <LabelForm key={page.kind + (label?.id ?? '')} nested initial={label?.title ?? ''} label={label}
      session={session} onDone={main} onClose={main} alert={alert} />;
  }

  const items = (head: ReactElement): Item[] => [
    part('head', <Part>{head}</Part>),
    part('columns', <Title>Columns</Title>),
    ...columns.map((column, index): Item => ({ kind: 'column', key: column.id, column, isFirst: index === 0 })),
    part('add-column', (
      <Part>
        <Card top={!columns.length} bottom>
          <AddRow testID="settings-add-column" title="Add Column" color={accent} onPress={() => setPage({ kind: 'Add Column' })} />
        </Card>
      </Part>
    )),
    part('rest', (
      <Part>
        <FormSection title="Tags">
          {labels.map(label => (
            <NamedRow key={label.id} title={label.title} testID={`edit-label-${label.id}`} label={'Edit ' + label.title}
              leading={<Badge icon="tag.fill" color={labelColor(label.color)} size={32} glyphSize={18} />}
              onPress={() => setPage({ kind: 'Edit Label', label })}
              remove={{ testID: `delete-label-${label.id}`, onPress: () => setConfirm({ kind: 'Delete Label', label }) }} />
          ))}
          <AddRow testID="add-label" title="Add Tag" color={accent} onPress={() => setPage({ kind: 'Add Label' })} />
        </FormSection>
        <ContainerLocation kind="board" id={board.id} name={board.title} />
        <FormSection>
          {archivable ? (
            <FormRow testID="archive-board" label="Archive Board" leading={<Glyph name="archivebox" />} onPress={() => setConfirm({ kind: 'Archive Board' })} />
          ) : null}
          <FormRow testID="delete-board" label="Delete Board" role="destructive" leading={<Glyph name="trash" tint={error} />}
            onPress={() => setConfirm({ kind: 'Delete Board' })} />
        </FormSection>
        {/* It scrolls behind the navigation bar. */}
        <Box modifiers={[systemBarsPadding({ bottom: true })]} />
      </Part>
    )),
  ];

  return (
    <SettingsSheet title="Board Settings" name={draft.name} color={draft.color} badge="rectangle.stack.fill" placeholder="Board Name"
      tint={accent} dirty={dirty} onCancel={onClose} onSave={save} onChange={({ name, color }) => setDraft({ name, color })}
      footer={(
        <>
          <Dialog isPresented={question.asking} title={question.title} message={question.message} onDismiss={question.cancel}
            confirm={{ label: question.action, role: 'destructive', testID: 'deck-confirm', onPress: question.confirmed }}
            cancel={{ label: 'Cancel', testID: 'deck-cancel-delete', onPress: question.cancel }} />
          {alert}
        </>
      )}
      body={head => {
        const data = items(head);
        // One off for each part before the columns.
        const first = data.findIndex(item => item.kind === 'column');
        return (
          <ReorderableList
            data={data}
            keyExtractor={keyOf}
            sectionOf={sectionOf}
            estimatedItemSize={64}
            // Its field would lose the focus.
            keepMounted={[data[0].key]}
            onMove={(from, gap) => dropColumn(from - first, gap - first)}
            modifiers={[testID('board-settings-list'), weight(1), fillMaxWidth()]}
            renderItem={item => item.kind === 'part' ? item.element : (
              <Column modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
                <Card top={item.isFirst}>
                  <NamedRow title={item.column.title} testID={`column-rename-${item.key}`} label={'Rename ' + item.column.title}
                    onPress={() => setPage({ kind: 'Rename Column', column: item.column })}
                    remove={{ testID: `column-delete-${item.key}`, onPress: () => setConfirm({ kind: 'Delete Column', column: item.column }) }} />
                </Card>
              </Column>
            )}
          />
        );
      }} />
  );
}

/** One or more sections, as far from each other and from what follows as in a `SheetBody`. */
function Part({ children }: { children: ReactNode }) {
  return (
    <Column verticalArrangement={{ spacedBy: GAP }} modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, GAP)]}>
      {children}
    </Column>
  );
}

/** A section's title and card, as in `FormSection`, for a section whose rows are the list's. */
function Title({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return (
    <Text color={onSurfaceVariant} style={{ typography: 'titleSmall' }}
      modifiers={[spoken({ heading: true }), padding(2 * ROW_SIDE_INSET, 0, 2 * ROW_SIDE_INSET, 8)]}>
      {children}
    </Text>
  );
}

function Card({ top = false, bottom = false, children }: { top?: boolean; bottom?: boolean; children: ReactNode }) {
  const { surfaceBright, onSurface } = useColors();
  const [above, below] = [top ? 20 : 0, bottom ? 20 : 0];
  return (
    <Surface color={surfaceBright} contentColor={onSurface} modifiers={[fillMaxWidth()]}
      shape={Shape.RoundedCorner({ cornerRadii: { topStart: above, topEnd: above, bottomStart: below, bottomEnd: below } })}>
      {children}
    </Surface>
  );
}

/** A column or tag: the row opens its page, the bin at its end asks to delete it. */
function NamedRow({ title, testID: id, label, leading, onPress, remove }: {
  title: string; testID: string; label: string; leading?: ReactNode; onPress(): void; remove: { testID: string; onPress(): void };
}) {
  const { error } = useColors();
  return (
    <FormRow label={title} testID={id} accessibilityLabel={label} leading={leading} onPress={onPress}
      trailing={<BarButton icon="trash" label={'Delete ' + title} testID={remove.testID} tint={error} onPress={remove.onPress} />} />
  );
}

function AddRow({ testID: id, title, color, onPress }: { testID: string; title: string; color: string; onPress(): void }) {
  return <FormRow label={title} labelColor={color} testID={id} leading={<Glyph name="plus.circle.fill" tint="#34C759" />} onPress={onPress} />;
}
