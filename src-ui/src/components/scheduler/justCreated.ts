import { useSyncExternalStore } from 'react';

/**
 * Which automation was just created, for the few seconds its row says so. The
 * dialog that created it closes on success, so the list it leaves behind has
 * no other way to know; this is the one fact they share. The same three
 * seconds as the "Saved" chip, so a confirmed write is said once and then
 * gets out of the way.
 */
const JUST_CREATED_MS = 3_000;

let current: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Marks an automation as just created; it clears itself after a few seconds. */
export function noteJustCreated(name: string): void {
  current = name;
  clearTimeout(timer);
  timer = setTimeout(() => {
    current = null;
    emit();
  }, JUST_CREATED_MS);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The name of the automation created in the last few seconds, if any. */
export function useJustCreatedName(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
