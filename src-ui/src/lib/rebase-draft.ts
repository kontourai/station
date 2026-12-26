const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * A draft, brought up to date with a newer saved version of what it edits.
 *
 * A field the person has not touched since `base` takes the saved value. One
 * they have keeps theirs, and is a conflict when the other version changed it
 * too. `sent` is the draft last saved from this form and `stored` the same
 * values as the save writes them: those coming back are this person's own save.
 */
export function rebaseDraft<T extends object>({
  base,
  draft,
  saved,
  fields,
  sent,
  stored = sent,
}: {
  base: T;
  draft: T;
  saved: T;
  fields: readonly (keyof T)[];
  sent?: T;
  stored?: T;
}): { values: T; touched: (keyof T)[]; conflicts: (keyof T)[] } {
  const values = { ...saved };
  const touched: (keyof T)[] = [];
  const conflicts: (keyof T)[] = [];
  for (const field of fields) {
    const own = stored !== undefined && same(saved[field], stored[field]);
    if (
      same(draft[field], base[field]) ||
      same(draft[field], saved[field]) ||
      (own && sent !== undefined && same(draft[field], sent[field]))
    )
      continue;
    values[field] = draft[field];
    touched.push(field);
    if (!own && !same(saved[field], base[field])) conflicts.push(field);
  }
  return { values, touched, conflicts };
}
