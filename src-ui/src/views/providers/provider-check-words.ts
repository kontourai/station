/**
 * What a check says when it does not pass, in one place. The Add provider page
 * and the inline key fix both end a check the same way, so the person reads one
 * sentence for one situation: which provider, what happened, what to try, and
 * that nothing was saved.
 */

import type { ConnectionPreSaveCheck } from '@kontourai/station-contracts/tool';
import {
  ConnectionCheckUnsupportedError,
  StationHttpError,
} from '@kontourai/station-sdk';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import { describeStationFailure } from '../../utils/stationFailure';

const NOTHING_SAVED = 'Nothing was saved.';

/**
 * A reason is said only while it stays one short line, and only after the
 * shared scrubber has taken out credential shapes, addresses and file paths: a
 * refusal's text can be somebody else's text.
 */
export function shortReason(
  reason: string | undefined,
  limit = 120,
): string | undefined {
  const line = reason ? sanitizeFreeText(reason).trim() : '';
  return line && line.length <= limit && !/[\n{}]/.test(line)
    ? line
    : undefined;
}

/**
 * The longest a check's reason may be and still be said. Every fixed sentence
 * a check gives fits (the longest, a redirect, is about 135 characters); an
 * older Station that still sends a provider's own text meets the same guard.
 */
const CHECK_REASON_LIMIT = 200;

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
    return [
      keyless
        ? `Station could not reach ${where}.`
        : `Station could not reach ${where}, so it could not check the key.`,
      shortReason(check.reason, CHECK_REASON_LIMIT),
      NOTHING_SAVED,
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (check.status === 'catalog-unavailable' && check.modelListHidden) {
    // The provider did list models; Station hid them because they repeated the
    // key. Say that, in the sentence the server gave, never "lists no models".
    return `${check.reason?.trim() || "The provider's model list repeated the key, so Station hid it. Enter a default model to finish."} ${NOTHING_SAVED}`;
  }
  if (check.status === 'catalog-unavailable') {
    return `${name} lists no models, so Station could not tell if the key works. Add a default model under Advanced and check again. ${NOTHING_SAVED}`;
  }
  // `reason` is one of Station's own fixed sentences, not the provider's words.
  // It is said as Station's, and the lead names no cause it cannot know: a 5xx
  // or a rate limit is not a refused key.
  const said = shortReason(check.reason, CHECK_REASON_LIMIT);
  return [
    said ? `${name} didn't pass the check.` : `${name} refused the key.`,
    said,
    hint?.trim() || undefined,
    NOTHING_SAVED,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * A save the Station refused before it stored anything (the answer said
 * `persisted: false`). That is the Station's refusal of the save, not the
 * provider's refusal of the key, so it never reads "refused the key" and never
 * says the Station could not be reached. It says who answered, what it said and
 * what is still true: a new provider was not saved, a changed provider keeps
 * its saved settings, a replaced key leaves the previous key in use.
 */
export function saveRefusalWords(
  error: Error,
  subject: { name: string; change: 'new' | 'edit' | 'key' },
): string {
  const said = shortReason(error.message);
  const quoted = said ? `It said: "${said}".` : undefined;
  const [lead, still] = {
    new: [`Station refused to save ${subject.name}.`, NOTHING_SAVED],
    edit: [
      `Station refused to save the changes to ${subject.name}.`,
      'Your saved settings are unchanged.',
    ],
    key: [
      "Station didn't save the new key.",
      'The previous key is still in use.',
    ],
  }[subject.change];
  return [lead, quoted, still].filter(Boolean).join(' ');
}

/**
 * A delete that did not remove the provider, in the same pattern: who answered,
 * what it said, what is still true. Pass `error` only for the Station's own
 * refusal (`persisted: false`): that is the one answer that is a reason. Any
 * other failure (a 500, a transport error, a reply nobody classified) can carry
 * text that is not meant for a person, so it is never quoted.
 */
export function deleteRefusalWords(name: string, error?: Error): string {
  const said =
    error instanceof StationHttpError && error.persisted === false
      ? shortReason(error.message)
      : undefined;
  return [
    `Station didn't delete ${name}.`,
    said ? `It said: "${said}".` : undefined,
    'The provider is still set up.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The Station refused a delete, and reading the provider by its id then said
 * nothing either way. The refusal's reason is not quoted: without the read it
 * cannot be set beside a claim about the provider.
 */
export function deleteRefusalUnknownWords(name: string): string {
  return `Station didn't delete ${name}, and couldn't confirm whether it's still set up. Refresh to check.`;
}

/** A delete whose outcome neither the answer nor a fresh read could settle. */
export function deleteUnconfirmedWords(name: string): string {
  return `Station couldn't confirm whether ${name} was deleted. Refresh to check.`;
}

/**
 * An add whose save reply was lost. Station never decides, from a row it finds
 * afterwards, that this attempt is what saved it, so it says only what it
 * knows and sends the person to the list.
 */
export function addUnconfirmedWords(name: string): string {
  return `Station couldn't confirm whether ${name} was added. Check Providers to see if it's there.`;
}

/** The same lost reply, when the re-read found a provider under that id. */
export function addFoundWords(name: string): string {
  return `${name} is in your providers now. Open it to check it.`;
}

/** A check that threw instead of answering, in the same ending words. */
export function checkErrorWords(error: unknown): string {
  if (error instanceof ConnectionCheckUnsupportedError) {
    return `This Station needs updating before it can check a provider this way. ${NOTHING_SAVED}`;
  }
  return `${describeStationFailure(error).body} ${NOTHING_SAVED}`;
}
