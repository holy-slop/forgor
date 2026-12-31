import { act, createElement, useImperativeHandle, useState, type Ref } from 'react';
import { DeviceEventEmitter } from 'react-native';
import type { createRoot } from 'test-renderer';

import type { AddKeyboard } from '../../../modules/forgor-compose/__mocks__';
import { checkColors } from './nativeColors';

/*
 * For tests of Compose views. The real JavaScript of `@expo/ui` runs, down to its native views, which
 * these mocks turn into elements with the native view's name:
 *
 *   jest.mock('expo', () => jest.requireActual('<this folder>/androidTree').mockExpo());
 *   jest.mock('<path to>/modules/forgor-compose');
 *
 * For a view that reads its text fields itself, also (`type` then changes their native text first):
 *
 *   jest.mock('@expo/ui/jetpack-compose', () => jest.requireActual('<this folder>/androidTree').mockNativeTexts());
 *
 * A colour the real view would throw for throws here too (`nativeColors.ts`).
 *
 * `androidTree(root)` then finds elements by testID (a modifier in Compose), presses them and Back.
 */

/** A text field's ref has the native view's functions. */
const textField = (view: string) => function TextField({ ref, ...props }: { ref?: Ref<unknown> }) {
  checkColors(view, props);
  useImperativeHandle(ref, () => ({ focus: async () => {}, blur: async () => {}, clear: async () => {} }), []);
  return createElement(view, props);
};

const plain = (view: string) => function NativeView(props: object) {
  checkColors(view, props);
  return createElement(view, props);
};

export const mockExpo = () => {
  const expo = jest.requireActual('expo');
  // The palette of `useColors`: only the colour of errors is one of its own.
  const getMaterialColors = () => new Proxy({}, { get: (_, role) => role === 'error' ? '#B3261E' : '#808080' });
  return {
    ...expo,
    requireNativeModule: (name: string) => name === 'ExpoUI'
      ? Object.assign(expo.requireNativeModule(name), { getMaterialColors }) : expo.requireNativeModule(name),
    requireNativeView: (_module: string, view: string) => view.includes('TextField') ? textField(view) : plain(view),
  };
};

/** What is in the native text fields, by the id their view gets as `value`. */
const nativeTexts = new Map<number, { value: unknown }>();
export const mockNativeTexts = () => ({
  ...jest.requireActual('@expo/ui/jetpack-compose'),
  useNativeState(value: unknown) {
    return useState(() => {
      const id = nativeTexts.size + 1;
      const state = { value, __expo_shared_object_id__: id };
      nativeTexts.set(id, state);
      return state;
    })[0];
  },
});

type Root = ReturnType<typeof createRoot>;
type Instance = ReturnType<Root['container']['queryAll']>[number];
interface Modifier { $type: string; testID?: string; contentDescription?: string; state?: string; enabled?: boolean; eventListener?(event: unknown): void }

const modifiersOf = (element: Instance): Modifier[] => Array.isArray(element.props.modifiers) ? element.props.modifiers : [];
/** For TalkBack it isn't there. */
const isSilent = (element: Instance) => modifiersOf(element).some(m => m.$type === 'unspoken' || (m.$type === 'spoken' && 'hidden' in m && m.hidden));
const idOf = (element: Instance): string | undefined =>
  modifiersOf(element).find(m => m.$type === 'testID')?.testID ?? element.props.testID;

/** The native event of a tap, per view. */
const PRESS = ['onButtonPressed', 'onNativeClick', 'onItemPressed', 'onSurfaceClick', 'onPress'];

export function androidTree(root: Root) {
  const all = (type: string) => root.container.queryAll(i => i.type === type);
  const ids = (id: string) => root.container.queryAll(i => typeof i.type === 'string' && idOf(i) === id);
  const has = (id: string) => ids(id).length > 0;
  const get = (id: string) => {
    const found = ids(id);
    if (found.length !== 1) throw new Error(`${found.length} elements have the testID ${id}. There are: ${testIDs().join(', ')}`);
    return found[0];
  };
  const testIDs = () => root.container.queryAll(i => typeof i.type === 'string' && idOf(i) !== undefined).map(i => idOf(i)!);
  const textsIn = (instance: Pick<Instance, 'queryAll'>) =>
    instance.queryAll(i => i.type === 'TextView').map(i => String(i.props.text ?? ''));

  /** What a tap on the element does; undefined: nothing, it is disabled. */
  const handlerOf = (id: string): (() => void) | undefined => {
    const element = get(id);
    if (element.props.enabled === false) return undefined;
    const native = PRESS.map(name => element.props[name]).find(Boolean);
    if (native) return () => native({ nativeEvent: {} });
    const listener = modifiersOf(element).find(m => (m.$type === 'clickable' || m.$type === 'toggleable') && m.enabled !== false)?.eventListener;
    return listener && (() => listener({}));
  };
  /** The items of a closed menu are elements here, too, but not on the screen. */
  const isInClosedMenu = (element: Instance) => all('DropdownMenuView').some(menu => !menu.props.expanded
    && menu.queryAll(i => i.type === 'SlotView' && i.props.slotName === 'items').some(items => items.queryAll(i => i === element).length > 0));
  const press = async (id: string) => {
    if (isInClosedMenu(get(id))) throw new Error(id + ' is in a menu that is closed');
    const handler = handlerOf(id);
    if (!handler) throw new Error(id + ' does nothing when tapped');
    await act(async () => handler());
  };

  /** The user of an `AddField`. */
  const keyboard = (id: string) => get(id).props.native as AddKeyboard;

  return {
    keyboard,
    all, has, get, testIDs, press,
    isEnabled: (id: string) => handlerOf(id) !== undefined,
    /** Every text on the screen, or in the element with this testID. */
    texts: (id?: string) => textsIn(id === undefined ? root.container : get(id)),
    /** What TalkBack says instead of the texts. */
    spoken: (id: string) => modifiersOf(get(id)).find(m => m.$type === 'semantics')?.contentDescription,
    /** What TalkBack reads twice: texts below an element whose `contentDescription` has them already. */
    saidTwice: () => root.container.queryAll(i => typeof i.type === 'string').flatMap(element => {
      const said = modifiersOf(element).find(m => m.$type === 'semantics')?.contentDescription;
      if (!said || isSilent(element)) return [];
      const silent = element.queryAll(isSilent);
      return element.queryAll(i => i.type === 'TextView' && !!String(i.props.text ?? '').trim() && said.includes(String(i.props.text))
        && !silent.some(s => s === i || s.queryAll(inner => inner === i).length > 0)).map(i => `${said}: ${i.props.text}`);
    }),
    /** What nobody hears: silenced texts that are neither in the name nor in the state of what they are in. */
    saidNowhere: () => {
      const words = (text: unknown) => String(text ?? '').replace(/…$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
      const nodes = root.container.queryAll(i => typeof i.type === 'string');
      const saidBy = (i: Instance) => modifiersOf(i).map(m => m.$type === 'semantics' ? m.contentDescription : m.$type === 'spoken' ? m.state : '').map(words).join(' ');
      const isWithin = (inner: Instance, outer: Instance) => inner === outer || outer.queryAll(i => i === inner).length > 0;
      return nodes.filter(i => i.type === 'TextView' && !!words(i.props.text)).flatMap(text => {
        const silent = nodes.filter(i => isSilent(i) && isWithin(text, i));
        if (!silent.length) return [];
        return nodes.some(i => isWithin(text, i) && saidBy(i).includes(words(text.props.text))) ? [] : [String(text.props.text)];
      });
    },
    modifier: (id: string, type: string) => modifiersOf(get(id)).find(m => m.$type === type) as Record<string, unknown> | undefined,
    /** The very same array until the element is drawn again. */
    modifiersOf: (id: string) => get(id).props.modifiers as unknown,
    /** Types into a text field, as the native view reports it. In an `AddField` it goes on where that is. */
    type: (id: string, text: string) => act(async () => {
      if (get(id).type === 'AddField') return keyboard(id).type(text);
      const native = nativeTexts.get(get(id).props.value);
      if (native) native.value = text;
      get(id).props.onValueChange({ nativeEvent: { text } });
    }),
    /** With `mockNativeTexts`: the text in a field, which JavaScript may not have heard of yet. */
    nativeText: (id: string) => nativeTexts.get(get(id).props.value)!,
    /** The user swipes the open sheet down or taps beside it. */
    leaveSheet: (how: 'swipe' | 'scrim') => act(async () => all('Sheet').at(-1)!.props.leave(how)),
    /** Back, as Android hands it out: to an open dialog or menu, then the sheet, then the app. False: it would leave the app. */
    async back(): Promise<boolean> {
      const popup = [...all('AlertDialogView'), ...all('DropdownMenuView').filter(m => m.props.expanded)].at(-1);
      const sheet = all('Sheet').at(-1);
      const { BackHandler } = jest.requireActual('react-native');
      const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
      try {
        await act(async () => {
          if (popup) popup.props.onDismissRequest({ nativeEvent: {} });
          else if (sheet) sheet.props.leave('back');
          else DeviceEventEmitter.emit('hardwareBackPress');
        });
        return exit.mock.calls.length === 0;
      } finally {
        exit.mockRestore();
      }
    },
  };
}
