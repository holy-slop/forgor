import {
  BottomSheet,
  List,
  Toolbar,
  ToolbarItem,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  disabled,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { LoadingState } from '../../ui/components/States';
import { TaskDetailsSheet } from '../tasks/details/TaskDetailsSheet';
import { Results } from './Results';
import { SmartConfirm } from './SmartConfirm';
import { SmartEditor } from './SmartEditor';
import { SmartMenu } from './SmartMenu';
import { TaggedCards } from './TaggedCards';
import { useSmartScreen, type SmartScreenProps } from './useSmartScreen';

export function SmartScreen(props: SmartScreenProps) {
  const { services, active, deck } = props;
  const {
    title, accent, results, resultDelete, tagged, notices, setError, locked, busy, refresh, showBubble, addFirst,
    details, setDetails, editor, setEditor, definition, confirm, setConfirm, remove, inline, add, actOnCard, lead, saved, menu,
  } = useSmartScreen(props);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  return (
    <Toolbar modifiers={[navigationTitle(titleInBar ? title : ''), toolbarTitleDisplayMode('inline')]}>
      {active ? (
        <Toolbar.Content>
          <ToolbarItem placement="topBarTrailing">
            <SmartMenu {...menu} />
          </ToolbarItem>
        </Toolbar.Content>
      ) : null}
      <ZStack alignment="bottomTrailing">
        {results.bindings}
        <List
          modifiers={[
            listStyle('plain'),
            scrollDismissesKeyboard('interactively'),
            disabled(locked),
            refreshable(refresh),
          ]}
        >
          <ListHeading title={title} color={accent} onGeometry={onHeadingGeometry} />
          {busy ? <LoadingState /> : null}
          <Results
            remove={resultDelete.remove}
            inline={inline}
            results={results}
            services={services}
            details={setDetails}
            card={actOnCard}
            add={add}
            more={deck && tagged.cards.length ? (
              <TaggedCards cards={tagged.cards} boards={tagged.boards} sessions={tagged.sessions}
                open={deck.open} onLead={lead} />
            ) : undefined}
          />
          {showBubble ? <AddBubbleInset /> : null}
        </List>
        {showBubble ? (
          <AddBubble
            testID="smart-add"
            color={accent}
            label="New Reminder"
            onPress={addFirst}
          />
        ) : null}
        <SmartConfirm
          choice={confirm}
          cancel={() => setConfirm(undefined)}
          confirm={() => void remove()}
        />
        {resultDelete.alert}
        <NoticeAlert title="Reminders" {...notices} />
        <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)}
          onUnavailable={setError} />
        <BottomSheet
          isPresented={editor}
          onIsPresentedChange={(shown) => {
            if (!shown) setEditor(false);
          }}
        >
          {editor ? (
            <SmartEditor
              services={services}
              item={definition}
              close={() => setEditor(false)}
              saved={saved}
            />
          ) : null}
        </BottomSheet>
      </ZStack>
    </Toolbar>
  );
}
