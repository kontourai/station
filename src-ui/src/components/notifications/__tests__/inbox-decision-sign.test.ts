import { expect, test } from 'vitest';
import { notificationCategoryLabel } from '../../../utils/notificationLabels';
import { attentionKindMark } from '../inboxPresentation';

test('work that waits for a decision has one sign and one name', () => {
  const run = attentionKindMark('gate-exception');
  expect(attentionKindMark('automation-stopped')).toEqual(run);
  expect(run.tone).toBe('decision');
  for (const kind of ['gate-exception', 'automation-stopped'])
    expect(notificationCategoryLabel(kind)).toBe('Needs a decision');
  // An approval names a request, not stopped work, and keeps its own.
  expect(attentionKindMark('approval')).not.toEqual(run);
});
