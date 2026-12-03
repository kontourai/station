/**
 * What a check says when it does not pass, in one place. The Add provider page
 * and the inline key fix both end a check the same way, so the person reads one
 * sentence for one situation: who answered, what it said, what to try, and that
 * nothing was saved.
 */

import type { ConnectionPreSaveCheck } from '@kontourai/station-contracts/tool';
import { ConnectionCheckUnsupportedError } from '@kontourai/station-sdk';
import { describeStationFailure } from '../../utils/stationFailure';

const NOTHING_SAVED = 'Nothing was saved.';

/** A provider's own words are quoted only while they stay one short line. */
function shortReason(reason: string | undefined): string | undefined {
  const line = reason?.trim() ?? '';
  return line && line.length <= 120 && !/[\n{}]/.test(line) ? line : undefined;
}

/**
 * Why a check did not pass. `subject.name` is the provider; `address` is where
 * Station tried; `hint` is the catalogue's common mistake for this service;
 * `keyless` is a provider that has no key to refuse (a local server).
 */
export function checkRefusalWords(
  check: ConnectionPreSaveCheck,
  subject: {
    name: string;
    address?: string;
    hint?: string;
    keyless?: boolean;
  },
): string {
  const { name, address, hint, keyless } = subject;
  if (check.status === 'unreachable') {
    const where = address?.trim() || name;
    return keyless
      ? `Station could not reach ${where}. ${NOTHING_SAVED}`
      : `Station could not reach ${where}, so it could not check the key. ${NOTHING_SAVED}`;
  }
  if (check.status === 'catalog-unavailable' && check.modelListHidden) {
    // The provider did list models; Station hid them because they repeated the
    // key. Say that, in the sentence the server gave, never "lists no models".
    return `${check.reason?.trim() || "The provider's model list repeated the key, so Station hid it. Enter a default model to finish."} ${NOTHING_SAVED}`;
  }
  if (check.status === 'catalog-unavailable') {
    return `${name} lists no models, so Station could not tell if the key works. Add a default model under Advanced and check again. ${NOTHING_SAVED}`;
  }
  const said = shortReason(check.reason);
  return [
    `${name} refused the key.`,
    said ? `It said: "${said}".` : undefined,
    hint?.trim() || undefined,
    NOTHING_SAVED,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * A save the Station answered by refusing before it stored anything (the
 * answer said `persisted: false`), in the refusal's own words through the one
 * sentence a refused check uses. The Station was reached and said no, so this
 * never says it could not be reached, whatever the refusal's message looks like.
 */
export function savedRefusalWords(
  error: Error,
  subject: { name: string },
): string {
  return checkRefusalWords(
    {
      status: 'failed',
      reason: error.message,
      checkedAt: new Date(0).toISOString(),
      models: [],
      testMessage: 'not-sent',
    },
    subject,
  );
}

/** The key was refused before it was written: the saved one is untouched. */
export const REPLACEMENT_KEY_NOT_SAVED =
  "Station didn't save the new key. The previous key is still in use.";

/** A check that threw instead of answering, in the same ending words. */
export function checkErrorWords(error: unknown): string {
  if (error instanceof ConnectionCheckUnsupportedError) {
    return `This Station needs updating before it can check a provider this way. ${NOTHING_SAVED}`;
  }
  return `${describeStationFailure(error).body} ${NOTHING_SAVED}`;
}
