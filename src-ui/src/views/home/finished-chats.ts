import { finishedAtOf, type HomeLaneItem } from './home-lane-model';
import type { HomeWorkLanes } from './useHomeWorkLanes';
import type { WorkFactsById } from './work-facts';

/**
 * Chats that finished something the person has not opened yet, newest first.
 * The Station keeps that for each person, so a chat opened on one device
 * leaves this list on all of them, and what is older than its record counts
 * as opened. One that failed did not finish, and an automation's own chats
 * stay quiet: Home shows how its runs ended.
 */
export function finishedChats(
  lanes: Pick<HomeWorkLanes, 'idle' | 'recentlyFinished' | 'settled'>,
  workFacts?: WorkFactsById,
): HomeLaneItem[] {
  return [...lanes.recentlyFinished, ...lanes.idle, ...lanes.settled]
    .filter(
      (item) =>
        item.unread === true &&
        !workFacts?.get(item.id)?.startedByAutomation &&
        !item.environmentId &&
        item.lifecycleLabel !== 'Failed' &&
        item.lifecycleLabel !== 'Stopped' &&
        item.lifecycleLabel !== 'Unanswerable',
    )
    .sort((a, b) => finishedAtOf(b) - finishedAtOf(a));
}
