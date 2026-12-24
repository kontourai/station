import type { ThreadUsageTree } from '@kontourai/station-contracts/thread-usage-tree';
import type { StationConnection } from '../../connections/station-connection';
import { Count } from '../Count';
import { Empty, SkeletonList } from '../state';
import { ThreadUsageBreakdown } from './ThreadUsageBreakdown';
import './ChatUsageBase.css';

export function ChatRelayUsage({
  station,
  tree,
  percentage,
  loading,
}: {
  station: StationConnection;
  tree?: ThreadUsageTree;
  percentage: number | null;
  loading: boolean;
}) {
  const name = station.stationName;
  if (percentage === null && !tree)
    return loading ? (
      <SkeletonList count={1} label="Loading chat usage" />
    ) : (
      <Empty
        variant="compact"
        label={`No usage for this chat here. It runs on ${name}, and its usage stays there.`}
      />
    );
  return (
    <section className="conversation-usage">
      <h4>Now</h4>
      {percentage !== null && (
        <p>
          <Count value={`${Math.round(percentage)}%`} /> context used
        </p>
      )}
      <p>Account limits stay on {name}.</p>
      <h4>This chat so far</h4>
      <dl>
        <div>
          <dt>Tokens</dt>
          <dd>{tree?.root.own?.totalTokens ?? 'Not reported'}</dd>
        </div>
        <div>
          <dt>Turns</dt>
          <dd>Not reported</dd>
        </div>
        <div>
          <dt>Tool calls</dt>
          <dd>{tree?.root.own?.toolUses ?? 'Not reported'}</dd>
        </div>
      </dl>
      {tree && <ThreadUsageBreakdown tree={tree} />}
      <p>This chat runs on {name}. Its full usage stays there.</p>
    </section>
  );
}
