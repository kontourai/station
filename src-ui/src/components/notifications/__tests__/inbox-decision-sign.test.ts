import { expect, test } from 'vitest';
import { notificationCategoryLabel } from '../../../utils/notificationLabels';
import { attentionKindMark } from '../inboxPresentation';

test('work that waits for a decision has one sign and one name', () => {
  const run = attentionKindMark({ kind: 'gate-exception' });
  expect(attentionKindMark({ kind: 'automation-stopped' })).toEqual(run);
  expect(run.tone).toBe('attention');
  for (const kind of ['gate-exception', 'automation-stopped'])
    expect(notificationCategoryLabel(kind)).toBe('Needs a decision');
});
