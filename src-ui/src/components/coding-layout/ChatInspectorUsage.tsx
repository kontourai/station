import { useConversationUsageTreeQuery } from '@kontourai/station-sdk';
import type { StationConnection } from '../../connections/station-connection';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { AllowanceMeter } from '../AllowanceMeter';
import { Button } from '../Button';
import { ArrowRightGlyph } from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';

export function ChatInspectorUsage({
  conversationId,
  apiBase,
  station,
  weeklyRemaining,
  onOpenUsage,
}: {
  conversationId: string;
  apiBase: string;
  station?: StationConnection;
  weeklyRemaining?: number;
  onOpenUsage: () => void;
}) {
  const showEstimates = useShowEstimatedCosts();
  const canRead = station?.routeKind !== 'relay';
  const usage = useConversationUsageTreeQuery(conversationId, apiBase, {
    readTarget: station,
    enabled: canRead,
    refetchInterval: 15_000,
  });
  const total = usage.data?.total;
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
        <dl className="chat-inspector__facts">
          <div>
            <dt>Tokens with children</dt>
            <dd>
              {total.tokens.totalTokens?.toLocaleString() ?? 'Not reported'}
            </dd>
          </div>
          <div>
            <dt>Cost with children</dt>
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
      {weeklyRemaining !== undefined && (
        <dl className="chat-inspector__facts">
          <div>
            <dt>Weekly limit</dt>
            <dd>
              {weeklyRemaining}% week left
              <AllowanceMeter label="Weekly limit" left={weeklyRemaining} />
            </dd>
          </div>
        </dl>
      )}
      <Button variant="ghost" onClick={onOpenUsage}>
        View usage <ArrowRightGlyph />
      </Button>
    </>
  );
}
