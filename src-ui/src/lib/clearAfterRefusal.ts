import type { SavedConnection } from '@kontourai/station-connect';
import { isRecord } from '../utils/isRecord';

/** As much of a saved connection as the clean-up needs. */
export type SavedStation = Pick<SavedConnection, 'environmentId' | 'url'> & {
  endpoints: readonly { url: string }[];
};

export interface Refusal {
  apiBase: string;
  /** The Station this page itself proved to be there. */
  proven?: string;
  saved: readonly SavedStation[];
  brokerRoute?: SavedConnection['brokerRoute'];
}

/** What a page that ended too early leaves for the next one, by address. */
type Note = Pick<Refusal, 'proven' | 'saved'> & {
  /** Needs its route, which only the workspace's pages have. */
  relayed?: true;
};
const NOTES_KEY = 'station:unfinished-clean-up:v1';

/** A damaged one is dropped: every start of the app reads these. */
const isNote = (note: unknown): note is Note =>
  isRecord(note) &&
  Array.isArray(note.saved) &&
  note.saved.every((one) => isRecord(one) && Array.isArray(one.endpoints));

function readNotes(): Record<string, Note> {
  try {
    const notes: unknown = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}');
    if (!isRecord(notes)) return {};
    return Object.fromEntries(
      Object.entries(notes).filter((entry): entry is [string, Note] =>
        isNote(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

function writeNotes(notes: Record<string, Note>): boolean {
  try {
    if (Object.keys(notes).length === 0) localStorage.removeItem(NOTES_KEY);
    else localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** The Station this browser knew at the address that refused it. */
export function knownThere({ apiBase, proven, saved }: Refusal): string[] {
  if (proven) return [proven];
  return saved
    .filter(({ url, endpoints }) =>
      // It may refuse at an address other than the selected one.
      [url, ...endpoints.map((endpoint) => endpoint.url)].some((address) =>
        sameOrigin(address, apiBase),
      ),
    )
    .flatMap(({ environmentId }) => environmentId ?? []);
}

/** All notes but the one about this address. */
const otherNotes = (apiBase: string) =>
  Object.entries(readNotes()).filter(
    ([address]) => !sameOrigin(address, apiBase),
  );

let latest: Promise<boolean> = Promise.resolve(true);
let running = false;

/** Whether a clean-up is under way on this page. */
export const isTidyingUp = () => running;

/** Settles when none is under way: `false` when something may be left. */
export async function whenTidiedUp(): Promise<boolean> {
  for (;;) {
    const run = latest;
    const finished = await run;
    if (run === latest) return finished;
  }
}

/**
 * Starts the clean-up after a refusal (`forgetStation.ts`), which is loaded
 * only now. What it returns ends it: the browser was accepted, or looks
 * elsewhere.
 *
 * Leaving the page ends it too, so what is under way is noted first, and
 * `finishTidyingUp` finishes it on a page without an access screen.
 */
export function clearAfterRefusal(
  refusal: Refusal,
  { askOnce = false } = {},
): () => void {
  const { apiBase, proven, saved, brokerRoute } = refusal;
  const noted = writeNotes({
    ...Object.fromEntries(otherNotes(apiBase)),
    [apiBase]: {
      proven,
      saved: saved.map(({ environmentId, url, endpoints }) => ({
        environmentId,
        url,
        endpoints: endpoints.map((endpoint) => ({ url: endpoint.url })),
      })),
      ...(brokerRoute ? { relayed: true } : {}),
    },
  });
  const accepted = new AbortController();
  const run = import('./forgetStation')
    .then((clean) =>
      clean.forgetRefusingStation({
        ...refusal,
        signal: accepted.signal,
        savedNow: () =>
          noted
            ? Object.entries(readNotes()).find(([address]) =>
                sameOrigin(address, apiBase),
              )?.[1].saved
            : saved,
        askOnce,
      }),
    )
    .then((finished) => {
      if (finished) writeNotes(Object.fromEntries(otherNotes(apiBase)));
      return finished;
    })
    .catch(() => false);
  latest = run;
  running = true;
  void run.then(() => {
    if (latest === run) running = false;
  });
  return () => accepted.abort();
}

/** The Station accepts this browser (again): what it saved may stay. */
export function keepSavedData(apiBase: string, environmentId?: string): void {
  const notes = otherNotes(apiBase).flatMap(([address, note]) => {
    const known = knownThere({ ...note, apiBase: address });
    if (!environmentId || (known.length > 0 && !known.includes(environmentId)))
      return [[address, note] as const];
    if (known.length > 0) return [];
    if (note.saved.some((known) => known.environmentId === environmentId))
      return [[address, note] as const];
    // Nobody knew who refused there. Should it be this Station, it is no longer
    // that address's to lose.
    const here = { environmentId, url: apiBase, endpoints: [] };
    return [[address, { ...note, saved: [...note.saved, here] }] as const];
  });
  writeNotes(Object.fromEntries(notes));
}

/**
 * Finishes what an earlier page began and could not end. A Station that does
 * not answer now is asked again by the next page, once each time.
 */
export function finishTidyingUp(): void {
  for (const [apiBase, { relayed, ...note }] of Object.entries(readNotes()))
    if (!relayed) clearAfterRefusal({ apiBase, ...note }, { askOnce: true });
}
