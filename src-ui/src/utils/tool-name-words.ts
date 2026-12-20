/**
 * Tool names in words for surfaces in the first-paint bundle (Home's work
 * line, the status pill). The phrase tables load after first paint; until
 * then these surfaces show the humanized name, exactly as they did before
 * phrases existed, and `useToolNameWordsReady` re-renders them once loaded.
 * Lazily loaded surfaces import `tool-name-phrases.ts` directly instead.
 */
import type { StationToolPhase } from '@kontourai/station-contracts/station-tool-phrases';
import { useEffect, useSyncExternalStore } from 'react';
import { formatToolName } from './chat-progress';

type ToolNameWords = typeof import('./tool-name-phrases').toolNameWords;

let loaded: ToolNameWords | undefined;
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

/** Starts (or joins) loading the phrase tables; a failed load is retried. */
export function loadToolNameWords(): Promise<void> {
  pending ??= import('./tool-name-phrases').then(
    (module) => {
      loaded = module.toolNameWords;
      for (const listener of listeners) listener();
    },
    () => {
      pending = undefined;
    },
  );
  return pending;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isLoaded = () => loaded !== undefined;

/**
 * True once the phrase tables are loaded, re-rendering its caller when they
 * land. They load only when `needed` (a running tool is on screen) and only
 * after render, so a cold Home with nothing running never fetches them before
 * it paints.
 */
export function useToolNameWordsReady(needed: boolean): boolean {
  const ready = useSyncExternalStore(subscribe, isLoaded, isLoaded);
  useEffect(() => {
    if (needed && !ready) void loadToolNameWords();
  }, [needed, ready]);
  return ready;
}

/** `toolNameWords` once loaded; before that, the humanized name. */
export function toolNameWordsIfLoaded(
  name: unknown,
  phase: StationToolPhase,
): { text: string; phrase: boolean } {
  return loaded
    ? loaded(name, phase)
    : { text: formatToolName(name), phrase: false };
}
