import { useMemo } from 'react';
import type { SnoozeMap } from '../../utils/activity-snooze-store';
import { isInboxPinned } from '../../utils/inbox-pin-store';
import { withoutChatsAskedElsewhere } from '../../views/home/asked-elsewhere';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { useInboxPins } from '../inbox-row/useInboxRowIdentityActions';
import {
  useConversationWorkState,
  type WorkState,
} from './useConversationWorkState';
import { useWorkSnoozes } from './useWorkSnoozes';

/**
 * The rows a list of chats has: all of them, without the chats asked in a
 * channel or a Task that the person has not pinned or snoozed
 * (`withoutChatsAskedElsewhere`). A snooze asks for the chat to come back, so
 * it stays in the list when its time is over. The chat list, Home and every count over
 * them take these, so they agree.
 */
export function useListedChats(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
): HomeWorkItem[] {
  const { pins } = useInboxPins(items, workFacts);
  const snoozed = useWorkSnoozes(items, now, workFacts);
  const { snoozes } = useConversationWorkState();
  return useMemo(
    () => listedChats(items, now, workFacts, pins, snoozed, snoozes),
    [items, now, workFacts, pins, snoozed, snoozes],
  );
}

export const listedChats = (
  items: HomeWorkItem[],
  now: number,
  workFacts: WorkFactsById | undefined,
  pins: Parameters<typeof isInboxPinned>[1],
  snoozed: SnoozeMap,
  kept: WorkState['snoozes'],
) =>
  withoutChatsAskedElsewhere(
    items,
    workFacts,
    (item) =>
      isInboxPinned(item, pins) ||
      snoozed[item.id] > now ||
      Boolean(kept?.wasSnoozed(item, workFacts?.get(item.id))),
  );
