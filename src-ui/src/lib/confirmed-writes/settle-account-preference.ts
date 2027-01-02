import type {
  AccountPreferences,
  AccountPreferencesPatch,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { hashKey } from '@tanstack/react-query';
import { applyAccountPreferencePatch } from '../account-preference-values';
import { PreferenceOvertakenError } from './preference-overtaken';
import { type SettleOptions, settleWrite } from './settle-write';
import { onStationReturn, watchForRestart } from './station-evidence';

/** The Station answers, and still does not have the choice. */
export class PreferenceNotSavedError extends Error {}

/**
 * The preference route answers these before it stores anything. Every other
 * failure (a timeout, a gateway error, a lost connection, 503) can follow a
 * choice that was stored.
 */
const REFUSED = new Set([400, 401, 403, 409, 413, 422]);
const isRefused = (error: unknown): boolean =>
  error instanceof PreferenceOvertakenError ||
  (error instanceof StationHttpError && REFUSED.has(error.status));

const same = (a: unknown, b: unknown) => hashKey([a]) === hashKey([b]);

/** The part of the preferences a patch is about. */
function touched(
  values: AccountPreferences,
  patch: AccountPreferencesPatch,
): unknown {
  return Object.keys(patch).map((key) => {
    if (key === 'customizePinOp') return values.customizePins ?? null;
    if (key === 'interactiveApprovalModes' && patch.interactiveApprovalModes)
      return Object.keys(patch.interactiveApprovalModes).map(
        (engine) =>
          (values.interactiveApprovalModes as Record<string, unknown>)?.[
            engine
          ] ?? null,
      );
    return (values as Record<string, unknown>)[key] ?? null;
  });
}

/**
 * Saves one account preference and finds out how it ended when the answer got
 * lost. A preference is a plain value, so sending it twice stores it once: it
 * is sent again as long as the Station still holds what it held before. Once
 * it holds something else, another device was later, and that choice stays.
 */
export async function settleAccountPreference({
  send,
  read,
  patch,
  onlyMissing,
  before,
  isCurrent,
  onSlow,
  settle,
}: {
  send: () => Promise<AccountPreferencesView>;
  read: () => Promise<AccountPreferencesView>;
  patch: AccountPreferencesPatch;
  onlyMissing: boolean;
  /** The values the choice was made on. */
  before: AccountPreferences | undefined;
  /** False once the person signed out or switched to another Station. */
  isCurrent: () => boolean;
  onSlow: (stationAway: boolean) => void;
  /** For tests: the pauses and limits of `settleWrite`. */
  settle?: Partial<SettleOptions<AccountPreferencesView>>;
}): Promise<AccountPreferencesView> {
  const own = new AbortController();
  let held = before;
  let last: AccountPreferencesView | undefined;
  let overtaken = false;
  let revisionMoved = false;
  // These settle on the Station itself: a pin is added to whatever list is
  // there, an import fills only gaps, and the model picker names its revision.
  const merges =
    onlyMissing ||
    Object.hasOwn(patch, 'customizePinOp') ||
    Object.hasOwn(patch, 'modelPickerPreferences');
  const settled = await settleWrite<AccountPreferencesView>({
    write: send,
    read: async () => {
      if (!isCurrent()) {
        own.abort();
        return 'unknown';
      }
      last = await read();
      const { values } = last;
      if (same(applyAccountPreferencePatch(values, patch, onlyMissing), values))
        return 'applied';
      held ??= values;
      overtaken =
        revisionMoved ||
        (!merges && !same(touched(values, patch), touched(held, patch)));
      return 'absent';
    },
    resend: () =>
      overtaken ? Promise.reject(new PreferenceOvertakenError()) : send(),
    // The model picker's revision has moved: the next read says whether that
    // was this choice after all.
    isRefusal: (error, resent) => {
      if (resent && error instanceof StationHttpError && error.status === 409) {
        revisionMoved = true;
        return false;
      }
      return isRefused(error);
    },
    restarted: watchForRestart(),
    onReturn: onStationReturn,
    onProgress: (progress) => {
      if (progress.kind === 'slow') onSlow(progress.stationAway);
      else own.abort();
    },
    signal: own.signal,
    ...settle,
  });
  if (settled?.kind === 'saved') {
    const view = settled.result ?? last;
    if (view) return view;
  }
  if (settled?.kind === 'refused') throw settled.error;
  throw new PreferenceNotSavedError();
}
