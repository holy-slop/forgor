import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';

interface SheetField {
  /**
   * Android: tell what the field holds. The letters come to JavaScript on another way than a tap, which can
   * overtake them when JavaScript was busy.
   */
  report?(): void;
  /** A field that adds things: add what is typed in it, as Return would, and empty it. */
  add?(): void;
}

/** The text fields of a details sheet. Its Done, Cancel and Back come here first. */
export class SheetFields {
  private readonly fields = new Set<SheetField>();
  /** Those that hold text which has had no Return. */
  private readonly unfinished = new Set<SheetField>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Something is typed in Add Tag or Add Subtask that Cancel would drop. */
  hasText = () => this.unfinished.size > 0;

  /** Before Cancel and Back: the fields tell what they hold. */
  hear = () => this.fields.forEach(field => field.report?.());

  /** Before Done, and before opening a subtask: what is typed in Add Tag and Add Subtask is added. */
  finish = () => {
    this.hear();
    for (const field of [...this.fields]) if (this.unfinished.has(field)) field.add?.();
  };

  enter(field: SheetField) {
    this.fields.add(field);
    return () => {
      this.fields.delete(field);
      this.tell(field, '');
    };
  }

  tell(field: SheetField, text: string) {
    const had = this.hasText();
    if (text.trim()) this.unfinished.add(field);
    else this.unfinished.delete(field);
    if (this.hasText() !== had) this.listeners.forEach(listener => listener());
  }
}

export const SheetFieldsContext = createContext<SheetFields | undefined>(undefined);

/** For a sheet: its fields, to provide, and whether text is left in one. */
export function useSheetFields() {
  const [fields] = useState(() => new SheetFields());
  return { fields, hasText: useSyncExternalStore(fields.subscribe, fields.hasText) };
}

/** For a text field. A field that adds things calls the answer with every new text. */
export function useSheetField(field: SheetField): (text: string) => void {
  const fields = useContext(SheetFieldsContext);
  const latest = useRef(field);
  useEffect(() => { latest.current = field; });
  const [entry] = useState((): SheetField => ({ report: () => latest.current.report?.(), add: () => latest.current.add?.() }));
  useEffect(() => fields?.enter(entry), [fields, entry]);
  return text => fields?.tell(entry, text);
}

/** For a control in the form that leaves it. */
export function useFinishFields(): () => void {
  const fields = useContext(SheetFieldsContext);
  return () => fields?.finish();
}
