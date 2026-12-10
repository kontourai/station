import type { ThreadToolResultRow } from '@kontourai/station-contracts/session-inventory';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  SessionInventoryRequestError,
  useSessionInventoryGroupPage,
} from '@kontourai/station-sdk/session-inventory';
import { Button } from '../Button';
import { ErrorState, Skeleton } from '../state';

const outcomes = [
  ['succeeded', 'Succeeded'],
  ['failed', 'Failed'],
  ['cancelled', 'Cancelled'],
  ['unresolved', 'No result'],
] as const;

export function ChatUsageInventory({
  sessionId,
  scope,
}: {
  sessionId: string;
  scope: ApiRequestScope;
}) {
  const inventory = useSessionInventoryGroupPage(
    { kind: 'whole-session', sessionId },
    'execution',
    undefined,
    { requestScope: scope },
  );
  if (inventory.isError && !inventory.data) {
    if (
      inventory.error instanceof SessionInventoryRequestError &&
      [401, 403, 404].includes(inventory.error.status)
    )
      return null;
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load tool call outcomes"
        action={<Button onClick={() => void inventory.refetch()}>Retry</Button>}
      />
    );
  }
  if (inventory.isLoading)
    return <Skeleton variant="line" aria-label="Reading tool call outcomes" />;
  const execution = inventory.data?.group;
  if (!execution?.count) return null;
  const results = execution.items.filter(
    (item): item is ThreadToolResultRow => item.kind === 'thread-tool-result',
  );
  const countsArePartial =
    execution.count.kind === 'at-least' || Boolean(execution.continuation);
  if (results.length === 0 && countsArePartial) return null;
  return (
    <section className="conversation-usage" aria-label="Tool call outcomes">
      <h4>
        Tool calls · {countsArePartial ? 'at least ' : ''}
        {results.length.toLocaleString()}
      </h4>
      <dl className="chat-details-usage__totals">
        {outcomes.map(([status, label]) => {
          const count = results.filter(
            ({ terminalStatus }) => terminalStatus === status,
          ).length;
          return (
            <div key={status}>
              <dt>{label}</dt>
              <dd>
                {countsArePartial ? '≥' : ''}
                {count.toLocaleString()}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
