import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import { useConversationUsageTreeQuery } from '@kontourai/station-sdk';
import type { StationConnection } from '../../connections/station-connection';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { AccountWindows } from '../AccountWindows';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';

export function ChatInspectorUsage({
  conversationId,
  apiBase,
  station,
  weekly,
  weeklySource,
}: {
  conversationId: string;
  apiBase: string;
  station?: StationConnection;
  weekly?: EngineAccountUsageWindow;
  weeklySource?: string;
}) {
  const showEstimates = useShowEstimatedCosts();
  const canRead = station?.routeKind !== 'relay';
  const usage = useConversationUsageTreeQuery(conversationId, apiBase, {
    readTarget: station,
    enabled: canRead,
    refetchInterval: 15_000,
  });
  const total = canRead && !usage.isError ? usage.data?.total : undefined;
  const now = useCoarseNow(undefined, {
    intervalMs: 60_000,
    enabled: !!weekly?.resetsAt,
  });
  const cost =
    total &&
    formatCostBuckets(
      total.cost.reportedCost,
      total.cost.estimatedCost,
      showEstimates,
      'details',
    );
  return (
    <>
      {canRead && conversationId && usage.isLoading && (
        <SkeletonBlock count={1} label="Loading usage with children" />
      )}
      {usage.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read usage with children"
          action={<Button onClick={() => void usage.refetch()}>Retry</Button>}
        />
      )}
      {total && (
        <div className="chat-inspector__usage">
          <p>This chat and delegated work</p>
          {total.tokens.totalTokens === undefined && !cost ? (
            // Two "Not reported" rows say less than one line.
            <p>Tokens and cost not reported</p>
          ) : (
            <dl className="chat-inspector__facts">
              <div>
                <dt>Tokens</dt>
                <dd>
                  {total.tokens.totalTokens?.toLocaleString() ?? 'Not reported'}
                </dd>
              </div>
              <div>
                <dt>Cost</dt>
                <dd>{cost ?? 'Not reported'}</dd>
              </div>
              {(!total.tokens.complete || !total.cost.complete) && (
                <div>
                  <dt>Coverage</dt>
                  <dd>{total.partialReasons.join(' · ') || 'Partial'}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      )}
      {weekly && (
        <figure className="chat-inspector__usage">
          <figcaption>{weeklySource || 'Account allowance'}</figcaption>
          <AccountWindows
            windows={[{ ...weekly, label: 'Weekly limit' }]}
            now={now}
          />
        </figure>
      )}
    </>
  );
}
