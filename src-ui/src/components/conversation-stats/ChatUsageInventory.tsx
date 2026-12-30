import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  SessionInventoryRequestError,
  useSessionInventoryGroupPage,
} from '@kontourai/station-sdk/session-inventory';
import { Button } from '../Button';
import { ToolCallOutcomeStrip } from '../chat-dock/ToolCallOutcomeStrip';
import { ErrorState, Skeleton } from '../state';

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
  return (
    <ToolCallOutcomeStrip
      items={execution.items}
      partial={
        execution.count.kind === 'at-least' || Boolean(execution.continuation)
      }
    />
  );
}
