/**
 * The checked write every provider key goes through: check the key, keep it
 * only if it passed, then check once more so the page reads what was kept.
 *
 * Three callers share it (Add provider, the inline key fix, and a key replaced
 * under Advanced), so a key is never kept by one path that another path would
 * have refused. It owns the parts a screen cannot get right alone:
 *
 * - A check that is still running is abandoned when the person leaves, or when
 *   this window is pointed at another Station. The request is aborted, and
 *   nothing is saved after it, even if its answer arrives late and passing.
 * - A save that fails is reconciled against the saved record unless the Station
 *   itself said it stored nothing (`persisted: false`), because a lost response
 *   or a late error can follow a write that landed.
 * - The check after the save is reported as it came out. A failure there is not
 *   a pass.
 *
 * The key never leaves the candidate the caller built: the answer carries the
 * save response (which holds no key) and the check's redacted projection, and
 * the mutations are reset so react-query does not keep the request body.
 */

import type {
  ConnectionPreSaveCheck,
  ModelOption,
} from '@kontourai/station-contracts/tool';
import {
  ConnectionModelSelectionError,
  StationHttpError,
  useCheckModelConnectionMutation,
  useModelConnectionsQuery,
  useSaveModelConnectionMutation,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { ProviderConnection } from '../provider-settings/types';
import { checkErrorWords, saveRefusalWords } from './provider-check-words';

/** How the check after the save came out. */
export type Recheck =
  | { state: 'passed' }
  | { state: 'failed'; reason?: string }
  | { state: 'unknown' };

export type CheckGate =
  | { kind: 'passed'; check: ConnectionPreSaveCheck }
  | { kind: 'refused'; check: ConnectionPreSaveCheck }
  | { kind: 'error'; message: string }
  | { kind: 'cancelled' };

export type CheckedSave =
  | CheckGate
  | { kind: 'choose-model'; options: ModelOption[]; message: string }
  | { kind: 'unconfirmed' }
  | {
      kind: 'saved';
      /** The save response, or the record found when the response was lost. */
      saved: ProviderConnection;
      check: ConnectionPreSaveCheck;
      recheck: Recheck;
    };

/** How long to wait before each further read of the saved list. */
const RECONCILE_DELAYS_MS = [300, 900];

/**
 * Whether the Station said, in its own answer, that it refused a write before
 * storing anything. Only that is evidence that nothing was written. A status
 * is not: the same 4xx can follow a write that landed (the server's error after
 * the write used to come back as a 400), and a gateway timeout, any 5xx, a
 * transport failure or an unreadable reply leave the outcome unknown. The
 * Station marks a refusal it made before the write with `persisted: false`,
 * which the SDK keeps on the error it throws for an answer. The words in a
 * message are never read.
 */
function writeWasRefused(error: unknown): error is StationHttpError {
  return (
    error instanceof StationHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.persisted === false
  );
}

const SECRET_SHAPED_KEY =
  /key|secret|token|password|passphrase|credential|authorization/i;

/** An address is the same address with or without a trailing slash. */
const ADDRESS_KEY = /url|uri|endpoint|address/i;

/**
 * Whether what the Station holds for one submitted value is that value, with
 * the value's own type: a string against a string, a boolean against a boolean,
 * a number against a number, and a list or nested setting entry by entry.
 * Anything else, including a value the Station does not hold at all, is doubt,
 * and doubt is not a match. A nested secret-shaped entry is skipped like a
 * top-level one: the saved row never carries it.
 */
function sameValue(key: string, submitted: unknown, held: unknown): boolean {
  if (typeof submitted === 'string') {
    if (typeof held !== 'string') return false;
    return ADDRESS_KEY.test(key)
      ? submitted.trim().replace(/\/+$/, '') === held.trim().replace(/\/+$/, '')
      : submitted.trim() === held.trim();
  }
  if (typeof submitted === 'boolean' || typeof submitted === 'number')
    return held === submitted;
  if (Array.isArray(submitted))
    return (
      Array.isArray(held) &&
      held.length === submitted.length &&
      submitted.every((item, index) => sameValue(key, item, held[index]))
    );
  if (submitted !== null && typeof submitted === 'object')
    return (
      held !== null &&
      typeof held === 'object' &&
      !Array.isArray(held) &&
      settingsHold(
        submitted as Record<string, unknown>,
        held as Record<string, unknown>,
      )
    );
  // Nothing was submitted for it (null or undefined), so nothing is compared.
  return submitted === null || submitted === undefined;
}

/**
 * Every non-secret value that was submitted is held, unchanged. What the
 * Station holds beyond that (a default it filled in, a flag saying a key is
 * present) counts for nothing, because the person never submitted it.
 */
function settingsHold(
  submitted: Record<string, unknown>,
  held: Record<string, unknown>,
): boolean {
  return Object.entries(submitted).every(
    ([key, value]) =>
      SECRET_SHAPED_KEY.test(key) || sameValue(key, value, held[key]),
  );
}

/** Two lists hold the same members, whatever the order. */
const sameMembers = (a: readonly string[], b: readonly string[] | undefined) =>
  Array.isArray(b) &&
  a.length === b.length &&
  a.every((item) => b.includes(item));

/**
 * Whether a saved row provably belongs to the attempt that was just made: the
 * same kind, type, name, on/off state and capabilities, and every non-secret
 * setting that was submitted holds the same value with the same type (the
 * address and the proxy flag included). An id alone proves nothing, as an
 * earlier provider may hold it. The key is never compared: the saved row
 * carries none.
 */
function rowIsThisAttempt(
  row: ProviderConnection,
  candidate: ProviderConnection,
): boolean {
  return (
    row.id === candidate.id &&
    row.kind === candidate.kind &&
    row.type === candidate.type &&
    row.name.trim() === candidate.name.trim() &&
    row.enabled === candidate.enabled &&
    sameMembers(candidate.capabilities, row.capabilities) &&
    settingsHold(
      candidate.config as Record<string, unknown>,
      (row.config ?? {}) as Record<string, unknown>,
    )
  );
}

export function useProviderCheck() {
  const scope = useHostRequestAuthorityScope();
  const authority = scope?.authorityKey ?? null;
  const check = useCheckModelConnectionMutation();
  const save = useSaveModelConnectionMutation();
  const test = useTestModelConnectionMutation();
  const models = useModelConnectionsQuery();

  // What the running check must still be true of when its answer arrives.
  const live = useRef({ mounted: true, authority });
  live.current.authority = authority;
  const inflight = useRef<AbortController | null>(null);
  const mutations = useRef({ check, save, test, models });
  mutations.current = { check, save, test, models };

  useEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      inflight.current?.abort();
    };
  }, []);

  /** Check the candidate. Nothing is saved here. */
  const gate = useCallback(
    async (candidate: ProviderConnection): Promise<CheckGate> => {
      inflight.current?.abort();
      const controller = new AbortController();
      inflight.current = controller;
      const startedOn = live.current.authority;
      const here = () =>
        !controller.signal.aborted &&
        live.current.mounted &&
        live.current.authority === startedOn;
      try {
        const result = await mutations.current.check.mutateAsync({
          connection: candidate as never,
          signal: controller.signal,
        });
        if (!here()) return { kind: 'cancelled' };
        return result.status === 'passed'
          ? { kind: 'passed', check: result }
          : { kind: 'refused', check: result };
      } catch (error) {
        if (!here()) return { kind: 'cancelled' };
        return { kind: 'error', message: checkErrorWords(error) };
      } finally {
        if (inflight.current === controller) inflight.current = null;
        mutations.current.check.reset();
      }
    },
    [],
  );

  /** The provider as the saved list holds it now, asked fresh. */
  const savedRecord = useCallback(
    async (id: string): Promise<ProviderConnection | 'absent' | 'unknown'> => {
      try {
        const answer = await mutations.current.models.refetch();
        if (answer.isError || !answer.data) return 'unknown';
        return (
          (answer.data as ProviderConnection[]).find(
            (provider) => provider.id === id,
          ) ?? 'absent'
        );
      } catch {
        return 'unknown';
      }
    },
    [],
  );

  /** Check, then keep, then check once more. */
  const checkedSave = useCallback(
    async (
      candidate: ProviderConnection,
      options: { isNew: boolean },
    ): Promise<CheckedSave> => {
      const opened = await gate(candidate);
      if (opened.kind !== 'passed') return opened;
      let saved: ProviderConnection;
      try {
        saved = (await mutations.current.save.mutateAsync({
          connection: candidate as never,
          isNew: options.isNew,
        })) as unknown as ProviderConnection;
      } catch (error) {
        if (error instanceof ConnectionModelSelectionError) {
          return {
            kind: 'choose-model',
            options: error.modelOptions,
            message: error.message,
          };
        }
        // The Station answered that it stored nothing. That is final for this
        // attempt: the list is never read to second-guess it, because a row
        // under the same id may be an earlier provider's, and combining it
        // with this attempt's check would show that provider as verified. It
        // is said in the refusal's own words: the Station was reached, so it
        // is never "could not reach", and it never blames the key.
        if (writeWasRefused(error)) {
          return {
            kind: 'error',
            message: saveRefusalWords(error, {
              name: candidate.name,
              change: options.isNew ? 'new' : 'key',
            }),
          };
        }
        // Anything else may have landed before the answer was lost, whatever
        // its status. A new provider has an id of its own, so its presence
        // settles it, provided the row is provably this attempt's. A replaced
        // key lands on an id that was already there, so nothing can settle it
        // from the list.
        if (!options.isNew) return { kind: 'unconfirmed' };
        // The server may still be finishing the write, and a read can fail on
        // its own, so neither an absent record nor a failed read settles
        // anything. Read again a few times before saying it is unconfirmed.
        let found = await savedRecord(candidate.id);
        for (const delay of RECONCILE_DELAYS_MS) {
          if (
            (found !== 'absent' && found !== 'unknown') ||
            !live.current.mounted
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, delay));
          found = await savedRecord(candidate.id);
        }
        // Still nothing after the last read is still not "never saved", and a
        // row that is not this attempt's is not evidence that it was saved.
        if (
          found === 'absent' ||
          found === 'unknown' ||
          !rowIsThisAttempt(found, candidate)
        )
          return { kind: 'unconfirmed' };
        // The record the Station holds, never the candidate: it has no key.
        saved = found;
      } finally {
        mutations.current.save.reset();
      }
      let recheck: Recheck;
      try {
        const answer = await mutations.current.test.mutateAsync(saved.id);
        recheck = answer.healthy
          ? { state: 'passed' }
          : { state: 'failed', reason: answer.reason };
      } catch {
        recheck = { state: 'unknown' };
      } finally {
        mutations.current.test.reset();
      }
      return { kind: 'saved', saved, check: opened.check, recheck };
    },
    [gate, savedRecord],
  );

  return { gate, checkedSave };
}
