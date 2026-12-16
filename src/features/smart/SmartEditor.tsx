import { Group, Button, HStack, Image, Menu, Spacer, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHidden, accessibilityLabel, accessibilityRemoveTraits,
  frame, interactiveDismissDisabled, keyboardType, multilineTextAlignment,
} from '@expo/ui/swift-ui/modifiers';
import { useState, useRef } from 'react';
import { tagIndex } from '../../model';
import type { SmartListDefinition } from '../../data/local';
import { HomeEditor } from '../home/Editor';
import type { HomeServices } from '../home/useHome';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { filterFrom, type Filters } from './logic';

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

export function SmartEditor({
  services,
  item,
  close,
  saved,
}: {
  services: HomeServices;
  item?: SmartListDefinition;
  close: () => void;
  saved: (s: SmartListDefinition) => void;
}) {
  const { meta, store } = services;
  const { lists, tasks } = store.getSnapshot();
  const filter = item?.filter;
  const date = filter?.date;
  const [f, set] = useState<Filters>({
    date: date && date.kind !== 'hasTime' ? date.kind : 'any',
    range: date?.kind === 'range' ? date : undefined,
    time: filter?.time ?? (date?.kind === 'hasTime' ? 'hasTime' : 'any'),
    days: String(date?.kind === 'next' ? date.days : 7),
    tags: filter?.tags?.values ?? [],
    mode: filter?.tags?.mode ?? 'any',
    listUrls: filter?.listUrls ?? [],
    includeCompleted: filter?.includeCompleted ?? false,
  });
  const days = useNativeState(f.days);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const invalid = f.date === 'next' && !/^[1-9]\d{0,3}$/.test(f.days);
  const missing = f.listUrls.filter((url) => !lists.some((l) => l.url === url));
  const tags = new Map([...f.tags, ...tagIndex(tasks).map((t) => t.tag)].map((t) => [t.toLowerCase(), t]));
  function check(key: 'tags' | 'listUrls', value: string, label: string, index: number) {
    const selected = f[key].find((v) =>
      key === 'tags' ? v.toLowerCase() === value.toLowerCase() : v === value,
    );
    return (
      <Button
        key={key + value}
        testID={'filter-' + key + '-' + index}
        modifiers={[
          ...rowChrome(0),
          accessibilityLabel((selected ? 'Exclude ' : 'Include ') + label),
          selected ? accessibilityAddTraits(['isSelected']) : accessibilityRemoveTraits(['isSelected']),
        ]}
        onPress={() =>
          set({ ...f, [key]: selected ? f[key].filter((v) => v !== selected) : [...f[key], value] })
        }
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
        retryCleanup={false}
        close={() => {
          if (!saving.current) close();
        }}
        error={invalid ? 'Enter 1 to 9999 days.' : error}
        save={async ({ name, icon, color }) => {
          if (saving.current || invalid || store.getSnapshot().moving) return;
          saving.current = true;
          setBusy(true);
          try {
            const all = await meta.getSmartLists();
            const next = {
              name,
              icon,
              color,
              id: item?.id ?? Date.now().toString(36),
              filter: filterFrom(f),
            };
            await meta.setSmartLists(item ? all.map((s) => (s.id === item.id ? next : s)) : [...all, next]);
            saved(next);
          } catch {
            setError('Could not save this Smart List. Try again.');
          } finally {
            saving.current = false;
            setBusy(false);
          }
        }}
        smart={{
          ...item,
          filters: (
            <>
              <Text modifiers={rowChrome(10)}>Saved on this phone only</Text>
              <Choice
                name="Date"
                value={f.date}
                options={{
                  ...(f.range ? { range: f.range.start + ' – ' + f.range.end } : {}),
                  any: 'Any',
                  today: 'Today',
                  overdue: 'Overdue',
                  next: 'Next N Days',
                  scheduled: 'Has Date',
                  noDate: 'No Date',
                }}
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
                options={{ any: 'Any', hasTime: 'Has Time', noTime: 'No Time' }}
                change={(time) => set({ ...f, time })}
              />
              <Choice
                name="Tags"
                value={f.mode}
                options={{ any: 'Any selected', all: 'All selected' }}
                change={(mode) => set({ ...f, mode })}
              />
              {[...tags.values()].map((tag, i) => check('tags', tag, '#' + tag, i))}
              <Text modifiers={rowChrome(10)}>Lists · {f.listUrls.length ? 'Selected' : 'All'}</Text>
              {lists.map((l, i) => check('listUrls', l.url, l.displayName, i))}
              {missing.map((url, i) =>
                check('listUrls', url, 'Unavailable list ' + (i + 1), lists.length + i),
              )}
            </>
          ),
        }}
      />
    </Group>
  );
}
