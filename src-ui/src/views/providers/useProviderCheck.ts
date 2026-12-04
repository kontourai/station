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
 * - A save that fails without the Station saying it stored nothing
 *   (`persisted: false`) has an unknown outcome, because a lost response or a
 *   late error can follow a write that landed. Station never guesses it from a
 *   row it finds afterwards: it answers `unconfirmed`, and the person is sent
 *   to the list. A row found under the new id only changes the sentence; its
 *   check result is never reused for it.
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
  | {
      kind: 'unconfirmed';
      /**
       * A provider the saved list holds under the new id after the reply was
       * lost. Only its identity: it may be this attempt's or an earlier one's,
       * and nothing here says which.
       */
      found?: { id: string; name: string };
    }
  | {
      kind: 'saved';
      /** The save response, which holds no key. */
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
        // its status, and nothing found afterwards can say that this attempt
        // is what landed: an earlier provider may hold the id, or a first
        // attempt whose reply was lost may. So no row ever completes the add,
        // and none is checked or shown as verified. A key replacement lands on
        // an id that was already there and has nothing to read at all.
        if (!options.isNew) return { kind: 'unconfirmed' };
        // The reads only tell "is in the list" from "is not", for the
        // sentence. The server may still be finishing the write, and a read can
        // fail on its own, so an absent or failed read is read again a few
        // times before the sentence says nothing was found.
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
        return found === 'absent' || found === 'unknown'
          ? { kind: 'unconfirmed' }
          : { kind: 'unconfirmed', found: { id: found.id, name: found.name } };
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
