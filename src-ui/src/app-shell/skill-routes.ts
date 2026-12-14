// "new" opens the create form. Skill names cannot contain a slash, so this
// selection stays distinct from every valid name, even on a history restore.
const NEW_SKILL_DETAIL = 'new/overview';

export function skillDetailPath(name: string, base = '/skills'): string {
  const selection = name === 'new' ? NEW_SKILL_DETAIL : name;
  return `${base}/${encodeURIComponent(selection)}`;
}

export function skillNameForSelection(selection: string | null): string | null {
  if (selection === 'new') return null;
  return selection === NEW_SKILL_DETAIL ? 'new' : selection;
}
