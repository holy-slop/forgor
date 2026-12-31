import type { Conflict } from '../../data/sync/conflicts';
import { copyText } from '../../platform/clipboard';
import { MenuDivider, MenuItem } from '../../ui/components/Menu';
import { copyLabel, copyTexts, headerText, itemsOf, subtitleText } from './conflictText';
import { resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';
import { IssueRow } from './IssueRow';

/** One conflict in the editor (see iOS's). Copy never resolves anything. */
export function ConflictRow({ conflict, draft, onDraft, error, format = {} }: {
  conflict: Conflict;
  draft: ConflictDraft;
  onDraft(next: ConflictDraft): void;
  /** Why applying it failed last time. */
  error?: string;
  format?: FormatContext;
}) {
  const { id, object } = conflict;
  const title = object.title || 'Untitled';
  const items = itemsOf(conflict, format);
  const chosen = resolutionOf(conflict, draft) ? items.find(item => item.id === draft.choice) : undefined;
  const texts = copyTexts(conflict);
  return (
    <IssueRow status={chosen ? 'Chosen' : 'Needs a choice'} testID={'conflict-section-' + id} title={title} subtitle={subtitleText(conflict)}
      error={error} menu={{
        testID: 'conflict-option-' + id, chosen: chosen?.short, header: headerText(conflict),
        items: (
          <>
            {items.map(item => (
              <MenuItem key={item.id} testID={`conflict-option-${id}-${item.id}`} label={item.label} accessibilityLabel={`${item.label} for ${title}`}
                selected={item === chosen} role={item.destructive ? 'destructive' : undefined} onPress={() => onDraft({ choice: item.id })} />
            ))}
            {texts.length ? (
              <>
                <MenuDivider />
                <MenuItem testID={'conflict-copy-' + id} label={copyLabel(texts)} accessibilityLabel={`${copyLabel(texts)} for ${title}`}
                  icon="doc.on.doc" onPress={() => void copyText(texts.join('\n\n'))} />
              </>
            ) : null}
          </>
        ),
      }} />
  );
}
