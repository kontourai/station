import type {
  CodingChangedFile,
  GitReadLocation,
} from '@kontourai/station-sdk';
import { useCallback, useSyncExternalStore } from 'react';
import { keepsUnsent } from '../../lib/startup-wait';

/**
 * Which files the person ticked or unticked, for as long as the page is open.
 * It outlives the list: the commit box leaves when the pane shows pull
 * requests or the folder is clean, and a file someone left out must not come
 * back ticked. A file that is not here follows the normal starting choice.
 */
type Choices = Readonly<Record<string, boolean>>;

const NONE: Choices = {};
const choicesByFolder = new Map<string, Choices>();
/** A message somebody began is for the folder it was written above. */
const messageByFolder = new Map<string, string>();
keepsUnsent(() => messageByFolder.size > 0);
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCommitChoices(apiBase: string, location: GitReadLocation) {
  const folder = JSON.stringify([
    apiBase,
    location.projectSlug,
    location.workingDir,
  ]);
  const readMessage = () => messageByFolder.get(folder) ?? '';
  const message = useSyncExternalStore(subscribe, readMessage, readMessage);
  const read = () => choicesByFolder.get(folder) ?? NONE;
  const choices = useSyncExternalStore(subscribe, read, read);
  const update = useCallback(
    (next: (current: Choices) => Choices) => {
      choicesByFolder.set(folder, next(choicesByFolder.get(folder) ?? NONE));
      for (const listener of listeners) listener();
    },
    [folder],
  );
  return {
    /** Which folder these are for, as one value. */
    folder,
    message,
    setMessage: useCallback(
      (next: string) => {
        if (next) messageByFolder.set(folder, next);
        else messageByFolder.delete(folder);
        for (const listener of listeners) listener();
      },
      [folder],
    ),
    choices,
    choose: useCallback(
      (list: readonly CodingChangedFile[], value: boolean) =>
        update((current) => ({
          ...current,
          ...Object.fromEntries(list.map(({ path }) => [path, value])),
        })),
      [update],
    ),
    /** A tick was for the commit that recorded it; leaving a file out stands. */
    recordedTicks: useCallback(
      () =>
        update((current) =>
          Object.fromEntries(Object.entries(current).filter(([, on]) => !on)),
        ),
      [update],
    ),
  };
}

/** Each test is a new visit. */
export function forgetCommitChoices() {
  choicesByFolder.clear();
  messageByFolder.clear();
}
