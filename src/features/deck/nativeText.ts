/** Expo native state is a mutable shared object, independent of React state. */
export function replaceText(field: { value: string }, value: string) {
  if (field.value !== value) field.value = value;
}
