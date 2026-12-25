import { sameColor } from './color';
import { scalar3, type FieldConflict, type MergeResult } from './merge';

/** A list's synced fields, as a backend stores them. No icon and `''` are the same. */
export interface ListFields {
  name: string;
  color: string;
  icon?: string;
  order?: number;
}

type Field = 'name' | 'color' | 'icon';

const LABELS: Record<Field, string> = { name: 'Name', color: 'Colour', icon: 'Icon' };
const FIELDS: readonly Field[] = ['name', 'color', 'icon'];

/** Two values of a field are the same: colours by `sameColor` (two empty ones too), no icon as `''`. */
function same(field: Field, a: string | undefined, b: string | undefined): boolean {
  if (field === 'color') return sameColor(a, b);
  if (field === 'icon') return (a ?? '') === (b ?? '');
  return a === b;
}

/** The same fields, compared as the merge compares them (order exactly). */
export function sameListFields(a: ListFields, b: ListFields): boolean {
  return FIELDS.every((field) => same(field, a[field], b[field])) && a.order === b.order;
}

/**
 * Three-way merge of a list's fields (docs/conflicts.md #26, #27): name, colour and icon per field
 * with `scalar3`, a field changed on both sides to different values being a conflict that keeps
 * mine; order is mine whenever mine changed and never conflicts.
 */
export function mergeListFields(base: ListFields, mine: ListFields, cloud: ListFields): MergeResult<ListFields> {
  const conflicts: FieldConflict[] = [];
  const value: ListFields = { name: mine.name, color: mine.color };
  for (const field of FIELDS) {
    const r = scalar3(base[field], mine[field], cloud[field], (a, b) => same(field, a, b));
    if (r.conflict) conflicts.push({ field, label: LABELS[field], type: 'scalar', base: base[field], mine: mine[field], cloud: cloud[field] });
    if (r.value !== undefined) value[field] = r.value;
    else delete value[field];
  }
  const order = mine.order !== base.order ? mine.order : cloud.order;
  if (order !== undefined) value.order = order;
  return { value, conflicts };
}
