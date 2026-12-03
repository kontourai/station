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
import {
  checkErrorWords,
  REPLACEMENT_KEY_NOT_SAVED,
  savedRefusalWords,
} from './provider-check-words';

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
        // The Station answered that it stored nothing. It is the one answer
        // that needs no reading of the list, and it is said in the refusal's
        // own words: the Station was reached, so it is never "could not reach".
        const refusedBeforeWrite = writeWasRefused(error);
        if (refusedBeforeWrite && !options.isNew) {
          return { kind: 'error', message: REPLACEMENT_KEY_NOT_SAVED };
        }
        // Anything else may have landed before the answer was lost, whatever
        // its status. A new provider has an id of its own, so its presence
        // settles it. A replaced key lands on an id that was already there,
        // so nothing can settle it from the list.
        if (options.isNew) {
          let found = await savedRecord(candidate.id);
          if (refusedBeforeWrite && found === 'absent') {
            return {
              kind: 'error',
              message: savedRefusalWords(error as StationHttpError, {
                name: candidate.name,
              }),
            };
          }
          // The server may still be finishing the write, so an absent record
          // is "not there yet", not "never saved". Read again a few times
          // before saying anything is settled.
          for (const delay of refusedBeforeWrite ? [] : RECONCILE_DELAYS_MS) {
            if (found !== 'absent' || !live.current.mounted) break;
            await new Promise((resolve) => setTimeout(resolve, delay));
            found = await savedRecord(candidate.id);
          }
          // Still nothing after the last read is still not "never saved".
          if (found === 'absent' || found === 'unknown')
            return { kind: 'unconfirmed' };
          // The record the Station holds, never the candidate: it has no key.
          saved = found;
        } else {
          return { kind: 'unconfirmed' };
        }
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
