import type { TaskLaneTone } from '@kontourai/station-contracts/task-lane';
import type { ReactNode } from 'react';
import { StatusChipFrame } from '../../components/StatusChipFrame';
import { LiveStatusGlyph } from '../../components/status/LiveStatusGlyph';
import './TaskStateChip.css';

const TONE = {
  caution: 'caution',
  active: 'active',
  positive: 'positive',
  broken: 'negative',
  neutral: 'neutral',
} as const satisfies Record<Exclude<TaskLaneTone, 'attention'>, string>;

/**
 * A Task's state on a card or row, in the colours of the chat lists: what needs
 * the person is the accent colour with a "!", so amber means only that
 * something may be stuck. The mark and the words say it without the colour.
 */
export function TaskStateChip({
  tone,
  running,
  children,
}: {
  tone: TaskLaneTone;
  running?: boolean;
  children: ReactNode;
}) {
  if (tone === 'attention')
    return (
      <StatusChipFrame
        tone="neutral"
        className="task-state-chip--needs-you"
        glyph={<LiveStatusGlyph kind="needs-you" />}
      >
        {children}
      </StatusChipFrame>
    );
  return (
    <StatusChipFrame tone={TONE[tone]} running={running}>
      {children}
    </StatusChipFrame>
  );
}
