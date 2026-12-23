import type { HomeWorkItem } from './home-view-model';
import type { WorkFacts } from './work-facts';
import { hasUnseenDelegationResult, workStatus } from './work-status';

/**
 * Whether work may lead Home as Continue: this Station's own, on its own row,
 * started, and not a Task that is over. A draft names no work and stays
 * reachable in its lane (#2310).
 */
export function canContinue(item: HomeWorkItem, facts?: WorkFacts): boolean {
  return (
    item.kind !== 'remote-session' &&
    item.lifecycleLabel !== 'Draft' &&
    !hasUnseenDelegationResult(item, facts) &&
    !facts?.runRootId &&
    !(
      item.kind === 'task' &&
      workStatus(item, Date.now(), facts).lane === 'finished'
    )
  );
}
