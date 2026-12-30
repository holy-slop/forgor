import { useColorScheme } from 'react-native';

import { Sheet } from '../../../modules/forgor-compose';
import { AddBubble, BUBBLE } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { Refreshable } from '../../ui/components/Refreshable';
import { useGoBack } from '../../ui/navigation';
import { Screen } from '../../ui/Screen';
import { useColors } from '../../ui/theme';
import { useBack } from '../../ui/useBack';
import { TaskDetailsSheet } from '../tasks/details/TaskDetailsSheet';
import { Results } from './Results';
import { SmartConfirm } from './SmartConfirm';
import { SmartEditor } from './SmartEditor';
import { SmartMenu } from './SmartMenu';
import { taggedCards } from './TaggedCards';
import { useSmartScreen, type SmartScreenProps } from './useSmartScreen';

/** "All" is dark grey, which can't be seen on a dark screen. */
const ALL = '#48484A';
const ALL_IN_DARK = '#AEAEB2';

export function SmartScreen(props: SmartScreenProps) {
  const { services, deck } = props;
  const {
    title, accent, results, resultDelete, tagged, notices, setError, locked, busy, refresh, canAdd, addFirst,
    details, setDetails, editor, setEditor, definition, confirm, setConfirm, remove, inline, add, actOnCard, lead, saved, menu,
  } = useSmartScreen(props);
  const { surfaceContainer } = useColors();
  const color = useColorScheme() === 'dark' && accent === ALL ? ALL_IN_DARK : accent;
  const { titleInBar, onFirstRowVisibleChange } = useTitleInBar();
  const goBack = useGoBack();
  useBack(results.isEditing, () => void results.finish());
  // An action takes a few milliseconds. Controls that go off and on for them would only flicker.
  const isCovered = locked && !busy;
  return (
    <Screen title={title} titleVisible={titleInBar}
      onBack={() => {
        if (results.isEditing) void results.finish();
        goBack();
      }}
      actions={<SmartMenu {...menu} locked={isCovered} />}
      floating={canAdd && !isCovered ? <AddBubble testID="smart-add" color={color} label="New Reminder" onPress={addFirst} /> : undefined}>
      {results.bindings}
      <Refreshable onRefresh={refresh}>
        <Results remove={resultDelete.remove} inline={inline} results={results} services={services} details={setDetails}
          card={actOnCard} add={add} above={[<ListHeading key="heading" title={title} color={color} />]}
          more={deck ? taggedCards({ ...tagged, open: deck.open, onLead: lead }) : undefined}
          bottomInset={canAdd ? BUBBLE : 0} onFirstRowVisibleChange={onFirstRowVisibleChange} />
      </Refreshable>
      <SmartConfirm choice={confirm} cancel={() => setConfirm(undefined)} confirm={() => void remove()} />
      {resultDelete.alert}
      <NoticeAlert title="Reminders" {...notices} />
      <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)} onUnavailable={setError} />
      <Sheet isPresented={editor} onClose={() => setEditor(false)} containerColor={surfaceContainer}>
        {editor ? <SmartEditor services={services} item={definition} close={() => setEditor(false)} saved={saved} /> : null}
      </Sheet>
    </Screen>
  );
}
