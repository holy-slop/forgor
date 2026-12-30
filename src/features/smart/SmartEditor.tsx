import { Group, Button, HStack, Image, Menu, Spacer, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHidden, accessibilityLabel, accessibilityRemoveTraits,
  frame, interactiveDismissDisabled, keyboardType, multilineTextAlignment,
} from '@expo/ui/swift-ui/modifiers';
import { HomeEditor } from '../home/Editor';
import { rowChrome, rowHitShape } from '../../ui/theme';
import type { SmartEditorProps } from './smartProps';
import { MODES, TIMES, useSmartEditor } from './useSmartEditor';

function Choice<T extends string>({
  name,
  options,
  value,
  change,
}: {
  name: string;
  options: Partial<Record<T, string>>;
  value: T;
  change: (v: T) => void;
}) {
  const label = name + ' · ' + options[value];
  return (
    <Menu label={label} testID={'filter-' + name} modifiers={[...rowChrome(10), accessibilityLabel(label)]}>
      {(Object.keys(options) as T[]).map((k) => (
        <Button
          key={k}
          label={options[k] ?? k}
          testID={name + '-' + k}
          modifiers={[accessibilityLabel(options[k] ?? k)]}
          onPress={() => change(k)}
        />
      ))}
    </Menu>
  );
}

export function SmartEditor(props: SmartEditorProps) {
  const { item } = props;
  const { f, set, busy, lists, tags, missing, dates, selectedAs, toggle, error, close, save } = useSmartEditor(props);
  const days = useNativeState(f.days);
  function check(key: 'tags' | 'listIds', value: string, label: string, index: number) {
    const selected = selectedAs(key, value);
    return (
      <Button
        key={key + value}
        testID={'filter-' + key + '-' + index}
        modifiers={[
          ...rowChrome(0),
          accessibilityLabel((selected ? 'Exclude ' : 'Include ') + label),
          selected ? accessibilityAddTraits(['isSelected']) : accessibilityRemoveTraits(['isSelected']),
        ]}
        onPress={() => toggle(key, value)}
      >
        <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), rowHitShape()]}>
          <Text>{label}</Text>
          <Spacer />
          <Image systemName={selected ? 'checkmark.circle.fill' : 'circle'} modifiers={[accessibilityHidden()]} />
        </HStack>
      </Button>
    );
  }
  return (
    <Group modifiers={[interactiveDismissDisabled(busy)]}>
      <HomeEditor
        editor={{ kind: 'List' }}
        lists={lists}
        blocked={busy}
        close={close}
        error={error}
        save={save}
        smart={{
          ...item,
          filters: (
            <>
              <Text modifiers={rowChrome(10)}>Saved on this phone only</Text>
              <Choice
                name="Date"
                value={f.date}
                options={dates}
                change={(date) => set({ ...f, date })}
              />
              {f.date === 'next' ? (
                <HStack modifiers={rowChrome(10)}>
                  <Text modifiers={[accessibilityHidden()]}>Days including today</Text>
                  <TextField
                    text={days}
                    placeholder="Number of days"
                    testID="filter-days"
                    onTextChange={(days) => set({ ...f, days })}
                    modifiers={[
                      accessibilityLabel('Number of days including today'),
                      keyboardType('numeric'),
                      multilineTextAlignment('trailing'),
                      frame({ minWidth: 64 }),
                    ]}
                  />
                </HStack>
              ) : null}
              <Choice
                name="Time"
                value={f.time}
                options={TIMES}
                change={(time) => set({ ...f, time })}
              />
              <Choice
                name="Tags"
                value={f.mode}
                options={MODES}
                change={(mode) => set({ ...f, mode })}
              />
              {tags.map((tag, i) => check('tags', tag, '#' + tag, i))}
              <Text modifiers={rowChrome(10)}>Lists · {f.listIds.length ? 'Selected' : 'All'}</Text>
              {lists.map((l, i) => check('listIds', l.id, l.name, i))}
              {missing.map((listId, i) =>
                check('listIds', listId, 'Unavailable list ' + (i + 1), lists.length + i),
              )}
            </>
          ),
        }}
      />
    </Group>
  );
}
