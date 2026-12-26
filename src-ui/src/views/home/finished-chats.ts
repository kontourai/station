import { HOME_FINISHED_ROWS, type HomeCardSizes } from './home-card-sizes';
import { finishedAtOf, type HomeLaneItem } from './home-lane-model';
import type { HomeWorkLanes } from './useHomeWorkLanes';
import type { WorkFactsById } from './work-facts';

type EndedLanes = Pick<HomeWorkLanes, 'idle' | 'recentlyFinished' | 'settled'>;

/** Chats that ended something; one a person stopped is not news to them. */
const endedChats = (lanes: EndedLanes, workFacts?: WorkFactsById) =>
  [...lanes.recentlyFinished, ...lanes.idle, ...lanes.settled].filter(
    (item) =>
      !workFacts?.get(item.id)?.startedByAutomation &&
      !item.environmentId &&
      item.lifecycleLabel !== 'Stopped' &&
      item.lifecycleLabel !== 'Unanswerable',
  );

/**
 * Chats that ended something the person has not opened yet, newest first.
 * The Station keeps that for each person, so a chat opened on one device
 * leaves this list on all of them, and what is older than its record counts
 * as opened. A chat that failed is one of them, and its row says so: nowhere
 * else on Home would. An automation's own chats stay quiet: Home shows how
 * its runs ended.
 */
export function finishedChats(
  lanes: EndedLanes,
  workFacts?: WorkFactsById,
): HomeLaneItem[] {
  return endedChats(lanes, workFacts)
    .filter((item) => item.unread === true)
    .sort((a, b) => finishedAtOf(b) - finishedAtOf(a));
}

/**
 * Rows to keep room for while it is not known what has been opened: those of
 * last time and what has ended since. On a first visit any chat may be news,
 * so one row stands for them.
 */
export function finishedRoom(
  held: Pick<HomeCardSizes, 'finished' | 'seenAt'>,
  lanes: EndedLanes,
  workFacts?: WorkFactsById,
): number {
  const ended = endedChats(lanes, workFacts);
  const since = held.seenAt
    ? ended.filter((item) => finishedAtOf(item) > held.seenAt).length
    : Math.min(1, ended.length);
  return Math.min(HOME_FINISHED_ROWS, held.finished + since);
}
