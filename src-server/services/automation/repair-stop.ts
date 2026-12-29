import type {
  IsolatedRepairStop,
  IsolatedRepairStopReason,
} from '@kontourai/station-contracts/isolated-repair';
import { MANAGED_REPAIR_RELAY_REFUSED } from '../../security/managed-network-exposure.js';
import { errorMessage } from '../../utils/error-message.js';

/** Station's own codes, and what they mean for a person. */
const CODES: readonly (readonly [RegExp, IsolatedRepairStopReason])[] = [
  [/^repair-credential-/, 'credential'],
  [/^repair-(source|project)-/, 'source'],
  [/^repair-(authority|intent|agent|profile|execution-stopped)/, 'changed'],
];

function beforeAnythingRan(message: string): IsolatedRepairStopReason {
  if (message === MANAGED_REPAIR_RELAY_REFUSED) return 'policy';
  if (/storage inspector unavailable/.test(message)) return 'python';
  if (/^storage_admission_refused:.*free/.test(message)) return 'space';
  if (/docker/i.test(message) && !/^repair-/.test(message)) return 'docker';
  return CODES.find(([code]) => code.test(message))?.[1] ?? 'other';
}

/**
 * What another program reported, fit to show: one bounded line without
 * folders, addresses on this computer, or anything that could be a key.
 */
export function shownDetail(message: string): string | undefined {
  // Station's own codes say nothing a person can use.
  if (/^repair-[a-z-]+$/.test(message)) return undefined;
  const shown = message
    .replace(
      /\b([\w-]*(?:key|token|secret|password|authorization)[\w-]*["']?\s*[=:]\s*)(?:bearer\s+)?[^\s"']+/gi,
      '$1…',
    )
    .replace(/(?:[a-z][a-z+.-]*:\/\/|[a-z]:\\|\\\\|~?\/)[^\s"']+/gi, '…')
    .replace(/\b[\w-]{24,}\b/g, '…')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim();
  return shown.length > 300 ? `${shown.slice(0, 299)}…` : shown || undefined;
}

/** Why a repair stopped, for its Task. */
export function repairStop(input: {
  ran: boolean;
  error: unknown;
  /** Who or what ended it, when Station did that itself. */
  endedBy?: 'person' | 'time-limit' | 'station-ended';
  /** Docker could not even be asked about the repair's container. */
  dockerUnavailable?: boolean;
}): IsolatedRepairStop {
  const message = errorMessage(input.error);
  const cause = beforeAnythingRan(message);
  const reason =
    input.endedBy ??
    (input.ran
      ? // Once it ran, a code from reading back its result is no cause.
        cause === 'changed'
        ? cause
        : 'other'
      : input.dockerUnavailable && cause === 'other'
        ? 'docker'
        : cause);
  const detail = shownDetail(message);
  return {
    ran: input.ran,
    reason,
    ...(detail ? { detail } : {}),
    at: new Date().toISOString(),
  };
}
