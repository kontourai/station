import { type ReactNode, useId } from 'react';
import { messageTime } from '../../utils/relativeTime';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { Count } from '../Count';
import { DisclosureToggle } from '../DisclosureToggle';
import type { HomeRowContext, renderHomeWorkRow } from './HomeWorkRow';

type HomeRowHeadline = Parameters<typeof renderHomeWorkRow>[0]['headline'];

/** Epoch ms a Task was created, or 0 when no time was recorded. */
function taskCreatedAt(task: HomeLaneItem, workFacts?: WorkFactsById): number {
  return Date.parse(workFacts?.get(task.id)?.taskCreatedAt ?? '') || 0;
}

/**
 * "Created Nov 27, 2:47 AM" (the transcript's own time format), or nothing
 * when no time was recorded and the row keeps its title. A Task last changed
 * on the day it was created does not say that day a second time.
 */
function taskCreatedHeadline(
  task: HomeLaneItem,
  createdAt: string | undefined,
  now: number,
): HomeRowHeadline {
  const at = Date.parse(createdAt ?? '');
  const created = messageTime(at, now);
  if (!created) return undefined;
  return {
    text: `Created ${created}`,
    coversTime:
      new Date(at).toDateString() === new Date(task.updatedAt).toDateString(),
  };
}

/**
 * Tasks that read the same on a row (`foldRepeatedTasks`), as one line: the
 * name they share and how many there are. Opened, each is its own row that
 * leads with when it was created, the fact that tells them apart, in place
 * of the name the line above already says.
 *
 * Home loads this only when a lane actually holds such a fold, so a cold
 * Home with none of them does not pay for the line before its composer
 * paints.
 */
export function HomeRepeatedTasks({
  tasks,
  workFacts,
  now,
  chrome,
  expanded,
  onToggle,
  renderRow,
}: {
  tasks: readonly HomeLaneItem[];
  workFacts?: WorkFactsById;
  now: number;
  chrome: HomeRowContext['chrome'];
  expanded: boolean;
  onToggle: () => void;
  renderRow: (task: HomeLaneItem, headline?: HomeRowHeadline) => ReactNode;
}) {
  const listId = useId();
  // Newest first: the rows lead with when each was created.
  const ordered = [...tasks].sort(
    (left, right) =>
      taskCreatedAt(right, workFacts) - taskCreatedAt(left, workFacts),
  );
  return (
    <li className={`home-view__repeated home-view__repeated--${chrome}`}>
      <DisclosureToggle
        className="home-view__repeated-toggle"
        expanded={expanded}
        controls={expanded ? listId : undefined}
        onToggle={onToggle}
      >
        <span className="home-view__repeated-title">{ordered[0].title}</span>{' '}
        <Count quiet value={`${ordered.length} Tasks`} />
      </DisclosureToggle>
      {expanded && (
        <ul
          id={listId}
          className="home-view__task-list home-view__repeated-list"
          aria-label={`${ordered.length} Tasks named ${ordered[0].title}`}
        >
          {ordered.map((task) =>
            renderRow(
              task,
              taskCreatedHeadline(
                task,
                workFacts?.get(task.id)?.taskCreatedAt,
                now,
              ),
            ),
          )}
        </ul>
      )}
    </li>
  );
}
