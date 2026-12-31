import { createContext, useContext, useEffect, useRef } from 'react';

/** The text fields of a details sheet, as functions that report what they hold. */
export const LastLetters = createContext<Set<() => void> | undefined>(undefined);

/**
 * For a text field: `report` is called right before the sheet's Done. The letters come to JavaScript on
 * another way than the tap on Done, which can overtake them when JavaScript was busy.
 */
export function useLastLetters(report: () => void) {
  const fields = useContext(LastLetters);
  const latest = useRef(report);
  useEffect(() => { latest.current = report; });
  useEffect(() => {
    const field = () => latest.current();
    fields?.add(field);
    return () => { fields?.delete(field); };
  }, [fields]);
}
