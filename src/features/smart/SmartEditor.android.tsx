import { BasicTextField, Column, Row, Text, useNativeState } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, padding, semantics, testID, weight, width } from '@expo/ui/jetpack-compose/modifiers';
import { useState } from 'react';

import { keepVisible, spoken } from '../../../modules/forgor-compose';
import { DEVICE_NOUN } from '../../data/deviceName';
import { FormRow, FormSection } from '../../ui/components/Form';
import { Glyph } from '../../ui/components/Glyph';
import { MenuItem } from '../../ui/components/Menu';
import { PickerRow } from '../../ui/details/PickerRow';
import { DEFAULT_LIST_COLOR, ROW_HEIGHT, ROW_SIDE_INSET, TITLE_TEXT, useColors } from '../../ui/theme';
import { HomeEditor } from '../home/Editor';
import type { SmartEditorProps } from './smartProps';
import { MODES, TIMES, useSmartEditor } from './useSmartEditor';

/** One of the filter menus. */
function Choice<T extends string>({ name, icon, color, options, value, change }: {
  name: string;
  icon: string;
  color: string;
  options: Partial<Record<T, string>>;
  value: T;
  change(value: T): void;
}) {
  return (
    <PickerRow label={name} value={options[value] ?? ''} icon={icon} color={color} testID={'filter-' + name}>
      {(Object.keys(options) as T[]).map(key => (
        <MenuItem key={key} label={options[key] ?? key} testID={name + '-' + key} selected={key === value} onPress={() => change(key)} />
      ))}
    </PickerRow>
  );
}

/** How many days "Next N Days" has. What is wrong with them is said here, too: the top of the sheet may be far away. */
function Days({ initial, error, onChange }: { initial: string; error?: string; onChange(days: string): void }) {
  const { onSurface, primary, error: red } = useColors();
  const text = useNativeState(initial);
  // Only then: the page would open scrolled down to here.
  const [focused, setFocused] = useState(false);
  return (
    <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 12 }}
      modifiers={[keepVisible(focused), fillMaxWidth(), defaultMinSize({ minHeight: ROW_HEIGHT }), padding(ROW_SIDE_INSET, 8, ROW_SIDE_INSET, 8)]}>
      <Column modifiers={[weight(1)]}>
        <Text color={onSurface} style={{ typography: 'bodyLarge' }} modifiers={[spoken({ hidden: true })]}>Days including today</Text>
        {error ? <Text color={red} style={{ typography: 'bodyMedium' }} modifiers={[testID('filter-days-error')]}>{error}</Text> : null}
      </Column>
      <BasicTextField value={text} singleLine cursorColor={primary} onFocusChanged={setFocused} onValueChange={onChange}
        textStyle={{ ...TITLE_TEXT, color: onSurface, textAlign: 'right' }} keyboardOptions={{ keyboardType: 'number', imeAction: 'done' }}
        modifiers={[testID('filter-days'), semantics({ contentDescription: 'Number of days including today' }), width(96)]} />
    </Row>
  );
}

/** The settings of a custom smart list: name, icon and colour, and what it shows. */
export function SmartEditor(props: SmartEditorProps) {
  const { item } = props;
  const { f, set, busy, lists, tags, missing, dates, dirty, selectedAs, toggle, invalid, error, close, save } = useSmartEditor(props);
  const check = (key: 'tags' | 'listIds', value: string, label: string, index: number) => {
    const checked = selectedAs(key, value) !== undefined;
    return (
      <FormRow key={value} testID={'filter-' + key + '-' + index} label={label} checked={checked} onPress={() => toggle(key, value)}
        trailing={<Glyph name={checked ? 'checkmark.circle.fill' : 'circle'} tint={DEFAULT_LIST_COLOR} />} />
    );
  };
  return (
    <HomeEditor editor={{ kind: 'List' }} lists={lists} blocked={busy} close={close} error={error} save={save}
      smart={{
        ...item,
        dirty,
        filters: (
          <>
            <FormSection title="Filters" footer={`Saved on this ${DEVICE_NOUN} only`}>
              <Choice name="Date" icon="calendar" color="#FF3B30" value={f.date} options={dates} change={date => set({ ...f, date })} />
              {f.date === 'next' ? <Days initial={f.days} error={invalid ? error : undefined} onChange={days => set({ ...f, days })} /> : null}
              <Choice name="Time" icon="clock" color="#007AFF" value={f.time} options={TIMES} change={time => set({ ...f, time })} />
              <Choice name="Tags" icon="tag.fill" color="#8E8E93" value={f.mode} options={MODES} change={mode => set({ ...f, mode })} />
              {tags.map((tag, i) => check('tags', tag, '#' + tag, i))}
            </FormSection>
            <FormSection title={'Lists · ' + (f.listIds.length ? 'Selected' : 'All')}>
              {lists.map((list, i) => check('listIds', list.id, list.name, i))}
              {missing.map((listId, i) => check('listIds', listId, 'Unavailable list ' + (i + 1), lists.length + i))}
            </FormSection>
          </>
        ),
      }} />
  );
}
