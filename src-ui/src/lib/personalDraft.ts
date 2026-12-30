import {
  type AuthorityPersistenceContextValue,
  useAuthorityPersistence,
} from '../contexts/AuthorityPersistenceContext';

/**
 * Whose unsent words these are. The Task composer, thread replies and Project
 * rooms all key their drafts here, so none of them can offer one person's words
 * to the next person who uses this browser.
 *
 * - Person confirmed: the draft is saved for this tab under that person.
 * - Not confirmed yet: it is neither saved nor offered from storage. What is
 *   typed stays in this page's memory, and moves to the person's own draft once
 *   the Station says who they are. Words typed before this page knew anybody
 *   belong to the first person it confirms, in every room, opened or not.
 */

/** Starts the key of words whose writer is not confirmed. No person does. */
const UNCONFIRMED = 'unconfirmed';
const UNCONFIRMED_PREFIX = `["${UNCONFIRMED}",`;
const CONFIRMED_PREFIX = '["env=';

type Observation = NonNullable<AuthorityPersistenceContextValue['observation']>;

/** The one name of a person at a Station, for every unsent text. */
export function personKey({ environmentId, principal }: Observation): string {
  return `env=${environmentId}|person=${principal.id}`;
}

/** The person this Station confirmed, and the Station; else undefined. */
export function useConfirmedPerson(): string | undefined {
  const { status, observation } = useAuthorityPersistence();
  return status === 'verified' && observation
    ? personKey(observation)
    : undefined;
}

/**
 * One draft's key. `partition` is the reload partition (`draftRecoveryKey`),
 * never an activation epoch: an epoch changes on every reload, which would
 * orphan the draft. Pairing this browser again starts a new partition, so it
 * does not bring an earlier draft back. Without a partition there is no key,
 * and the words last for the view only.
 */
export function personalDraftKey(
  persistence: AuthorityPersistenceContextValue,
  partition: string | undefined,
  ...identity: readonly (string | undefined)[]
): string | undefined {
  if (!partition || identity.some((part) => !part)) return undefined;
  const { status, observation, firstConfirmed, lastConfirmed } = persistence;
  const first = firstConfirmed ?? (status === 'verified' && observation);
  if (first && !firstHere.has(partition))
    firstHere.set(partition, personKey(first));
  return JSON.stringify([
    ...(status === 'verified' && observation
      ? [personKey(observation)]
      : // Presumed to be whoever this page last knew, and nobody else's.
        [UNCONFIRMED, lastConfirmed ? personKey(lastConfirmed) : '']),
    partition,
    ...identity,
  ]);
}

/** By partition, who this page confirmed first. */
const firstHere = new Map<string, string>();

export function usePersonalDraftKey(
  partition: string | undefined,
  ...identity: readonly (string | undefined)[]
): string | undefined {
  return personalDraftKey(useAuthorityPersistence(), partition, ...identity);
}

/** Whether the words under this key wait for their writer to be confirmed. */
export function draftAwaitsPerson(key: string | undefined): boolean {
  return key?.startsWith(UNCONFIRMED_PREFIX) === true;
}

/** False once somebody else than the writer under `before` is confirmed. */
function sameDraftWriter(before: string, after: string): boolean {
  const [a, b] = [before, after].map((key) => {
    const [first, second, partition] = JSON.parse(key) as string[];
    if (first !== UNCONFIRMED) return first;
    // Nobody was known yet: the words are the first person's to be confirmed.
    return second || firstHere.get(partition!);
  });
  return !a || !b || a === b;
}

/** Whether both keys are one writer's draft for the same box. */
export function sameDraft(before: string, after: string): boolean {
  const [a, b] = [before, after].map((key) => {
    const [first, ...rest] = JSON.parse(key) as string[];
    return JSON.stringify(first === UNCONFIRMED ? rest.slice(1) : rest);
  });
  return a === b && sameDraftWriter(before, after);
}

/**
 * Where a confirmed person's words may be waiting: typed on a page that last
 * knew them, or, if they were the first it confirmed, that knew nobody yet.
 */
export function waitingDraftKeys(key: string | undefined): string[] {
  if (!key?.startsWith(CONFIRMED_PREFIX)) return [];
  const [person, ...rest] = JSON.parse(key) as string[];
  return (firstHere.get(rest[0]!) === person ? [person, ''] : [person]).map(
    (writer) => JSON.stringify([UNCONFIRMED, writer, ...rest]),
  );
}

/**
 * Where a confirmed person's further drafts for the same box are saved, when
 * they cannot be one. Absent for anyone else's key.
 */
export function setAsideKeyPrefix(key: string | undefined): string | undefined {
  return key?.startsWith(CONFIRMED_PREFIX)
    ? `${key.slice(0, -1)},"aside",`
    : undefined;
}

const pageMemory = new Map<string, string>();
const memoryStorage = {
  getItem: (key: string) => pageMemory.get(key) ?? null,
  setItem: (key: string, value: string) => void pageMemory.set(key, value),
  removeItem: (key: string) => void pageMemory.delete(key),
};

/** The tab's storage for a confirmed person's draft, else this page's memory. */
export function draftStorage(
  key: string,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  return draftAwaitsPerson(key) ? memoryStorage : window.sessionStorage;
}

/** Two unsent texts for one box, the earlier first. */
export function joinDraftText(earlier: string, later: string): string {
  return earlier && later ? `${earlier}\n\n${later}` : earlier || later;
}

export function resetWaitingDraftsForTests(): void {
  pageMemory.clear();
  firstHere.clear();
}
