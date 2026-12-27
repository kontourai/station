import { expect, test } from 'vitest';
import { rebaseDraft } from '../rebase-draft';

const fields = ['name', 'body', 'tags'] as const;
const base = { name: 'a', body: 'old', tags: ['x'] };

test('untouched fields follow the saved version and touched ones stay', () => {
  expect(
    rebaseDraft({
      base,
      draft: { ...base, body: 'mine' },
      saved: { ...base, name: 'b', tags: ['x', 'y'] },
      fields,
    }),
  ).toEqual({
    values: { name: 'b', body: 'mine', tags: ['x', 'y'] },
    touched: ['body'],
    conflicts: [],
  });
});

test('a field both changed is a conflict, unless both agree', () => {
  const draft = { ...base, name: 'same', body: 'mine' };
  const saved = { ...base, name: 'same', body: 'theirs' };
  const { values, conflicts } = rebaseDraft({ base, draft, saved, fields });
  expect(values.body).toBe('mine');
  expect(conflicts).toEqual(['body']);
});

test('this person’s own save is not a conflict with what they typed next', () => {
  const sent = { ...base, body: 'first' };
  const { values, conflicts } = rebaseDraft({
    base,
    draft: { ...sent, body: 'first, and more' },
    saved: sent,
    fields,
    sent,
  });
  expect(values.body).toBe('first, and more');
  expect(conflicts).toEqual([]);
});
