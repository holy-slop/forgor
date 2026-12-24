/** Shape checks for stored records: anything that fails one is treated as unreadable, never guessed at. */

/** A non-null object (arrays too). */
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A non-null object that is not an array. */
export const isPlainObject = (v: unknown): v is Record<string, unknown> => isObject(v) && !Array.isArray(v);

export const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const isString = (v: unknown): v is string => typeof v === 'string';
