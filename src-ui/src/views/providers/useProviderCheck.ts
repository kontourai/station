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
 * - A save that fails is reconciled against the saved record before anyone is
 *   told "Nothing was saved", because a lost response can follow a write that
 *   landed.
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
  useCheckModelConnectionMutation,
  useModelConnectionsQuery,
  useSaveModelConnectionMutation,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { isStationTransportFailure } from '../../utils/stationTransportFailure';
import type { ProviderConnection } from '../provider-settings/types';
import { checkErrorWords } from './provider-check-words';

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
 * Whether a failed write could still have landed: the request left but no
 * answer came back (a transport failure, a timeout, a response that could not
 * be read). An answer that says the save was refused is not this.
 */
function answerMayHaveBeenLost(error: unknown): boolean {
  // `fetch` rejects with a TypeError when the request could not complete.
  if (error instanceof TypeError || error instanceof SyntaxError) return true;
  if (error instanceof DOMException && error.name === 'SyntaxError')
    return true;
  if (
    error instanceof Error &&
    ['StationRequestTimeoutError', 'TimeoutError', 'AbortError'].includes(
      error.name,
    )
  )
    return true;
  return isStationTransportFailure(error);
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
        // The write may have landed before the answer was lost. A new
        // provider has an id of its own, so its presence settles it. A
        // replaced key lands on an id that was already there, so nothing can
        // settle it from the list.
        if (options.isNew) {
          // When the answer never arrived, the server may still be finishing
          // the write, so an absent record is "not there yet", not "never
          // saved". Read again a few times before saying anything is settled.
          const lost = answerMayHaveBeenLost(error);
          let found = await savedRecord(candidate.id);
          for (const delay of lost ? RECONCILE_DELAYS_MS : []) {
            if (found !== 'absent' || !live.current.mounted) break;
            await new Promise((resolve) => setTimeout(resolve, delay));
            found = await savedRecord(candidate.id);
          }
          if (found === 'absent') {
            // Still nothing after the last read. A refusal the server
            // answered is a definite "not saved"; a lost answer is not.
            return lost
              ? { kind: 'unconfirmed' }
              : {
                  kind: 'error',
                  message: `${describeStationFailure(error).body} Nothing was saved.`,
                };
          }
          if (found === 'unknown') return { kind: 'unconfirmed' };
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
