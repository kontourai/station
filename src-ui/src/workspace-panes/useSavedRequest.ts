import type {
  TaskRoomWorkOutcome,
  TaskRoomWorkRecord,
} from '@kontourai/station-contracts/task-room-work';
import { useEffect, useRef, useState } from 'react';
import type { TaskRoomDraftRecovery } from './task-room-draft-recovery';
import {
  isBeingSent,
  isBeingSentInOpenBox,
  takeRefusal,
  within,
} from './task-room-request-sending';

/** No box stays locked for longer without a way out. */
const PERSON_DECIDES_AFTER_MS = 30_000;
/** A reading that takes longer is taken for none. */
export const READING_MS = 15_000;
/** Looks at Station's list, over about fifteen seconds, before saying so. */
const LOOKS_UNTIL_LOST = 6;

export type SavedRequestEnd =
  | { kind: 'sent' }
  /** Station cannot rule out that the agent got it. */
  | { kind: 'unclear' }
  | {
      kind: 'not-sent';
      /** Station has it and refused it; `refusal` says why, when known here. */
      refused: boolean;
      refusal?: Extract<TaskRoomWorkOutcome, { kind: 'refused' }>;
    };

/**
 * What became of a request whose page was left: looked up, so that the person
 * is not asked. Station lists every request it has. One that this window no
 * longer sends and that stays missing there was dropped with its page.
 */
export function useSavedRequest({
  saved,
  enabled,
  readSaved,
  readRequests,
  onChanged,
  onEnd,
}: {
  saved: TaskRoomDraftRecovery | undefined;
  enabled: boolean;
  /** The copy as it is now: a page that was left still writes to it. */
  readSaved(): TaskRoomDraftRecovery | undefined;
  readRequests(): Promise<{
    isError: boolean;
    data?: { records: readonly TaskRoomWorkRecord[] };
  }>;
  onChanged(): void;
  onEnd(end: SavedRequestEnd): void;
}) {
  const [checking, setChecking] = useState(false);
  const [personDecides, setPersonDecides] = useState(false);
  const latest = useRef({ readSaved, readRequests, onChanged, onEnd });
  latest.current = { readSaved, readRequests, onChanged, onEnd };
  const operationId =
    saved?.unconfirmed?.operationId ??
    (saved?.request?.going ? saved.request.operationId : undefined);
  // From when on the person decides, also while no reading ever ends.
  useEffect(() => {
    setChecking(false);
    setPersonDecides(false);
    if (!operationId) return;
    const soon = window.setTimeout(() => setChecking(true), 500);
    const late = window.setTimeout(
      () => setPersonDecides(true),
      PERSON_DECIDES_AFTER_MS,
    );
    return () => {
      window.clearTimeout(soon);
      window.clearTimeout(late);
    };
  }, [operationId]);
  useEffect(() => {
    if (!saved || !operationId || !enabled) return;
    let ended = false;
    let timer: number | undefined;
    let missing = 0;
    const end = (how: SavedRequestEnd) => {
      ended = true;
      latest.current.onEnd(how);
    };
    const notSent = (refused = false) => {
      const refusal =
        takeRefusal(operationId) ??
        (refused
          ? ({ kind: 'refused', reason: 'not-started' } as const)
          : undefined);
      end({
        kind: 'not-sent',
        refused: !!refusal,
        ...(refusal ? { refusal } : {}),
      });
    };
    const changedMeanwhile = () => {
      if (JSON.stringify(latest.current.readSaved()) === JSON.stringify(saved))
        return false;
      ended = true;
      latest.current.onChanged();
      return true;
    };
    const look = async (looks: number) => {
      const onItsWay = isBeingSent(operationId);
      if (changedMeanwhile()) return;
      if (isBeingSentInOpenBox(operationId)) {
        // The same Task is open twice. The other box clears or keeps the copy.
      } else if (!saved.unconfirmed) {
        if (!onItsWay) notSent();
      } else {
        const list = await within(latest.current.readRequests(), READING_MS);
        if (ended || changedMeanwhile()) return;
        const records = list?.isError ? undefined : list?.data?.records;
        const state = records?.find(
          (record) =>
            record.operationId === operationId &&
            record.agentId === saved.unconfirmed?.agentId,
        )?.state;
        if (state === 'dispatched') end({ kind: 'sent' });
        else if (state === 'indeterminate') end({ kind: 'unclear' });
        else if (state === 'refused') notSent(true);
        else if (records && !state && !onItsWay) {
          missing += 1;
          if (missing >= LOOKS_UNTIL_LOST) notSent();
        } else if (!records && looks > 0) setPersonDecides(true);
      }
      if (!ended)
        timer = window.setTimeout(
          () => void look(looks + 1),
          saved.unconfirmed ? Math.min(500 * 2 ** looks, 10_000) : 500,
        );
    };
    void look(0);
    return () => {
      ended = true;
      window.clearTimeout(timer);
    };
  }, [saved, operationId, enabled]);
  return { checking: checking && !personDecides, personDecides };
}
