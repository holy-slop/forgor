import { Box, DropdownMenu, DropdownMenuItem, HorizontalDivider, Text } from '@expo/ui/jetpack-compose';
import { padding, semantics, testID, width, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';

import { spoken, unspoken } from '../../../modules/forgor-compose';
import { useColors } from '../theme';
import { Glyph } from './Glyph';

interface MenuState {
  /** The submenus that are open, outermost first. */
  path: readonly string[];
  open(path: readonly string[]): void;
  close(): void;
}

const MenuContext = createContext<MenuState & { level: number }>({ path: [], open() {}, close() {}, level: 0 });

/**
 * A menu at the element that opens it: `trigger` gets the function that does. Its items are `MenuItem`,
 * `MenuHeader`, `MenuDivider` and `Submenu`. Material has no nested menus on a phone, so a `Submenu` takes the place of
 * the items, with a row to go back. Back closes the whole menu.
 */
export function Menu({ trigger, modifiers, children }: {
  trigger(open: () => void): ReactNode;
  modifiers?: ModifierConfig[];
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  // Kept when it closes, because the items show until it has faded out.
  const [path, open] = useState<readonly string[]>([]);
  const close = () => setOpen(false);
  return (
    <DropdownMenu expanded={isOpen} onDismissRequest={close} cornerRadius={16} modifiers={modifiers}>
      <DropdownMenu.Trigger>{trigger(() => { open([]); setOpen(true); })}</DropdownMenu.Trigger>
      <DropdownMenu.Items>
        <MenuContext.Provider value={{ path, open, close, level: 0 }}>{children}</MenuContext.Provider>
      </DropdownMenu.Items>
    </DropdownMenu>
  );
}

const saying = (label: string | undefined) => label ? [semantics({ contentDescription: label })] : [];
const said = (label: string | undefined) => label ? [unspoken()] : [];

export function MenuItem({ label, icon, iconColor, testID: id, accessibilityLabel, role, selected, disabled = false, onPress }: {
  label: string;
  /** An SF Symbol's name. */
  icon?: string;
  /** The colour of the text unless given. */
  iconColor?: string;
  testID: string;
  /** What TalkBack says instead of `label`. */
  accessibilityLabel?: string;
  role?: 'destructive';
  /** The current one of several choices: a check mark at the end. */
  selected?: boolean;
  disabled?: boolean;
  /** The menu closes first. */
  onPress(): void;
}) {
  const { path, level, close } = useContext(MenuContext);
  const { error } = useColors();
  if (path.length !== level) return null;
  return (
    <DropdownMenuItem enabled={!disabled} onClick={() => { close(); onPress(); }}
      elementColors={role === 'destructive' ? { textColor: error, leadingIconColor: error } : undefined}
      modifiers={[
        testID(id), ...saying(accessibilityLabel),
        ...(selected === undefined ? [] : [spoken({ selected })]),
      ]}>
      <DropdownMenuItem.Text><Text modifiers={said(accessibilityLabel)}>{label}</Text></DropdownMenuItem.Text>
      {icon ? <DropdownMenuItem.LeadingIcon><Glyph name={icon} tint={iconColor} /></DropdownMenuItem.LeadingIcon> : null}
      {selected ? <DropdownMenuItem.TrailingIcon><Glyph name="checkmark" /></DropdownMenuItem.TrailingIcon> : null}
    </DropdownMenuItem>
  );
}

/** A menu is as wide as its widest text, up to the whole screen: a sentence has to wrap before that. */
const HEADER_WIDTH = 280;

/** What the items are about, above them. */
export function MenuHeader({ children }: { children: string }) {
  const { path, level } = useContext(MenuContext);
  const { onSurfaceVariant } = useColors();
  if (path.length !== level) return null;
  return (
    <Box modifiers={[width(HEADER_WIDTH), padding(12, 8, 12, 8)]}>
      <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{children}</Text>
    </Box>
  );
}

export function MenuDivider() {
  const { path, level } = useContext(MenuContext);
  const { outlineVariant } = useColors();
  if (path.length !== level) return null;
  return <Box modifiers={[padding(0, 8, 0, 8)]}><HorizontalDivider color={outlineVariant} /></Box>;
}

export function Submenu({ label, icon, testID: id, accessibilityLabel, children }: Pick<Parameters<typeof MenuItem>[0], 'label' | 'icon' | 'testID' | 'accessibilityLabel'> & {
  children: ReactNode;
}) {
  const menu = useContext(MenuContext);
  const key = useId();
  const { path, level, open } = menu;
  const { onSurfaceVariant } = useColors();
  if (path.length === level) {
    return (
      <DropdownMenuItem onClick={() => open([...path, key])} modifiers={[testID(id), ...saying(accessibilityLabel)]}>
        <DropdownMenuItem.Text><Text modifiers={said(accessibilityLabel)}>{label}</Text></DropdownMenuItem.Text>
        {icon ? <DropdownMenuItem.LeadingIcon><Glyph name={icon} /></DropdownMenuItem.LeadingIcon> : null}
        <DropdownMenuItem.TrailingIcon><Glyph name="chevron.right" /></DropdownMenuItem.TrailingIcon>
      </DropdownMenuItem>
    );
  }
  if (path[level] !== key) return null;
  return (
    <>
      {path.length === level + 1 ? (
        <DropdownMenuItem onClick={() => open(path.slice(0, level))}
          modifiers={[testID(id + '-back'), semantics({ contentDescription: 'Back from ' + label })]}>
          <DropdownMenuItem.Text>
            <Text color={onSurfaceVariant} style={{ typography: 'titleSmall' }} modifiers={[unspoken()]}>{label}</Text>
          </DropdownMenuItem.Text>
          <DropdownMenuItem.LeadingIcon><Glyph name="chevron.left" /></DropdownMenuItem.LeadingIcon>
        </DropdownMenuItem>
      ) : null}
      <MenuContext.Provider value={{ ...menu, level: level + 1 }}>{children}</MenuContext.Provider>
    </>
  );
}
