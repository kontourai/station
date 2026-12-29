import { useEffect, useMemo } from 'react';
import { isRecord } from '../../utils/isRecord';
import {
  HOME_LIFECYCLE_LABELS,
  type HomeLifecycleLabel,
} from '../../utils/lifecycle-priority';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { remembered } from '../../views/home/remembered-state';

const STORAGE_KEY = 'station.chats.last-known.v1';
const MAX_CHATS = 100;

/** How a chat stood when Station last said. No words of the chat. */
interface LastKnown {
  label: HomeLifecycleLabel;
  updatedAt: number;
  terminalAt?: number;
}

function read(key: string): Record<string, LastKnown> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}');
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, LastKnown] =>
          isRecord(entry[1]) &&
          HOME_LIFECYCLE_LABELS.includes(
            entry[1].label as HomeLifecycleLabel,
          ) &&
          typeof entry[1].updatedAt === 'number' &&
          (entry[1].terminalAt === undefined ||
            typeof entry[1].terminalAt === 'number'),
      ),
    );
  } catch {
    return {};
  }
}

/**
 * The list's items while Station has not answered yet, or can't. A chat saved
 * in this tab knows no session then and would read as resting whatever it is
 * doing, so it stands as Station last reported it. One that Station never
 * reported claims no state at all. Kept beside the saved chats themselves, in
 * this tab, for one Station and person (`namespace`).
 */
export function useLastKnownStates(
  items: HomeWorkItem[],
  {
    waiting,
    failed,
    namespace,
  }: {
    /** Station's answer is still to come. */
    waiting: boolean;
    /** It did not come: offline, or the read failed. */
    failed: boolean;
    namespace?: string | null;
  },
): HomeWorkItem[] {
  const key = JSON.stringify([STORAGE_KEY, namespace ?? null]);
  const shown = useMemo(() => {
    if (!waiting && !failed) return items;
    let saved: Record<string, LastKnown> | undefined;
    let changed = false;
    const result = items.map((item) => {
      if (
        item.kind !== 'chat' ||
        !item.chatSessionId ||
        !item.conversationId ||
        item.orchestrationThreadId ||
        // What this device itself knows (a send, a queued message) is newer.
        item.lifecycleLabel !== 'Recent'
      )
        return item;
      saved ??= read(key);
      changed = true;
      const last = Object.hasOwn(saved, item.chatSessionId)
        ? saved[item.chatSessionId]
        : undefined;
      return last
        ? remembered(
            {
              ...item,
              lifecycleLabel: last.label,
              updatedAt: last.updatedAt,
              terminalAt: last.terminalAt,
            },
            failed ? 'unavailable' : 'waiting',
          )
        : remembered(item, 'unknown');
    });
    return changed ? result : items;
  }, [items, waiting, failed, key]);
  useEffect(() => {
    const reported = items.filter(
      (item) => item.chatSessionId && item.orchestrationThreadId,
    );
    if (!reported.length) return;
    const saved = read(key);
    // The newest last, so the oldest go when there are too many.
    for (const {
      chatSessionId,
      lifecycleLabel,
      updatedAt,
      terminalAt,
    } of reported) {
      delete saved[chatSessionId!];
      saved[chatSessionId!] = { label: lifecycleLabel, updatedAt, terminalAt };
    }
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify(
          Object.fromEntries(Object.entries(saved).slice(-MAX_CHATS)),
        ),
      );
    } catch {
      // Without storage the next load claims no state until Station answers.
    }
  }, [items, key]);
  return shown;
}
