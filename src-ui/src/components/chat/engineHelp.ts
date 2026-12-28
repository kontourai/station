import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';

/** Whether a held message waits for, or was refused over, its engine's setup. */
export function needsEngineHelp(entry: ConversationInboxEntry) {
  if (entry.kind !== 'follow-up') return false;
  if (entry.state === 'queued')
    return (
      entry.reasonCode === 'engine_starting' &&
      entry.reason?.endsWith(' in Engines.')
    );
  return (
    entry.state === 'refused' &&
    [
      ENGINE_SIGN_IN_REQUIRED_CODE,
      'engine_disabled',
      'engine_removed',
      'engine_not_installed',
      'engine_update_required',
      'engine_start_failed',
      'start_retry_limit',
    ].includes(entry.reasonCode ?? '')
  );
}
