import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts } from '../../views/home/work-facts';

export function inboxResolutionId(
  item: HomeWorkItem,
  facts: WorkFacts | undefined,
  supported: boolean,
) {
  return supported &&
    facts?.hostDetails !== false &&
    !item.environmentId &&
    item.kind !== 'remote-session' &&
    item.controlMode !== 'read-only-attached' &&
    !['Running', 'Needs attention', 'Draft'].includes(item.lifecycleLabel)
    ? item.conversationId
    : undefined;
}

/**
 * While choosing, what a row asks stays where it is and rests (`inert`), so a
 * press on it lands on the row itself: it chooses the row, as its button does.
 */
export const pressChooses =
  (choose: (() => void) | undefined) =>
  (event: { target: unknown; currentTarget: unknown }) => {
    if (event.target === event.currentTarget) choose?.();
  };
