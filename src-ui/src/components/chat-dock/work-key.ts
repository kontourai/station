import { taskWorkKey } from '@kontourai/station-contracts/attention';
import type { WorkFacts } from '../../views/home/work-facts';
import type { PersonalWork } from './useConversationWorkState';

/**
 * What this Station keeps the row's snooze and pin under. Work of another
 * Station, or of another app, is not its to keep and stays on this device.
 */
export function workKey(
  item: PersonalWork,
  facts: WorkFacts | undefined,
  tasks: boolean,
) {
  if (
    (item.kind === 'task' && !tasks) ||
    item.kind === 'remote-session' ||
    item.environmentId ||
    item.controlMode === 'read-only-attached' ||
    facts?.hostDetails === false ||
    facts?.station
  )
    return;
  return item.kind === 'task' ? taskWorkKey(item.id) : item.conversationId;
}
