import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import type { RefObject } from 'react';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { useChatAccountUsage } from './ChatUsageAccount';
import { useSharedChatUsage } from './ContextPercentage';

export function ContextUsagePopover({
  stats,
  percentage,
  anchorRef,
  onClose,
  onDetails,
}: {
  stats?: ConversationStatsResponse | null;
  percentage: number | null;
  anchorRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onDetails: () => void;
}) {
  const usage = useSharedChatUsage();
  const binding = usage?.source.account;
  const subscription =
    !usage?.readTarget && binding?.kind === 'subscription'
      ? binding
      : undefined;
  const account = useChatAccountUsage(
    subscription?.id,
    subscription?.profileRef,
  );
  const limit = account.windows
    ?.slice()
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
  const currentProvider =
    stats?.contextAwaiting?.provider ?? stats?.measurement?.provider;
  const current =
    currentProvider &&
    stats?.engines?.find((engine) => engine.provider === currentProvider);
  const earlier = stats?.engines?.filter(
    (engine) => engine.provider !== currentProvider,
  );
  const total =
    stats?.engines && stats.engines.length > 1
      ? (current || undefined)?.totalTokens
      : stats?.totalTokens;
  const turns = (current || undefined)?.turns ?? stats?.turns;
  const awaiting = percentage === null ? stats?.contextAwaiting : undefined;
  return (
    <ResponsiveDialogSurface
      layer="popover"
      anchorRef={anchorRef}
      returnFocusTarget={anchorRef.current}
      ariaLabel="Context usage"
      onClose={onClose}
      overlayClassName="composer-popover-overlay"
      panelClassName="composer-popover-panel"
      historyMode="entry"
    >
      <ResponsiveDialogHeader
        title="Context usage"
        closeLabel="Close context usage"
        onClose={onClose}
      />
      <div className="content-stack">
        {awaiting ? (
          <p>
            Waiting for{' '}
            {engineDisplayLabel(awaiting.provider) ?? awaiting.provider}
          </p>
        ) : (
          percentage !== null && (
            <div>
              <meter
                aria-label="Context used"
                value={Math.min(100, percentage)}
                max={100}
              />
              <p>
                {Math.round(percentage)}%
                {stats?.contextTokens !== undefined &&
                  ` · ${formatMeasuredTokens(stats.contextTokens)} tokens`}
              </p>
            </div>
          )
        )}
        <div>
          <h4>This chat</h4>
          {total !== undefined || turns !== undefined ? (
            <p>
              {[
                total !== undefined && `${formatMeasuredTokens(total)} tokens`,
                turns !== undefined &&
                  `${turns} ${turns === 1 ? 'turn' : 'turns'}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : (
            <p>Usage not reported</p>
          )}
          {earlier?.map(
            (row) =>
              row.totalTokens !== undefined && (
                <p key={row.provider}>
                  Earlier on {engineDisplayLabel(row.provider) ?? row.provider}{' '}
                  · {formatMeasuredTokens(row.totalTokens)} tokens
                </p>
              ),
          )}
        </div>
        {limit && (
          <section aria-label="Account limits">
            <h4>Account</h4>
            <p>
              {[
                account.planLabel,
                limit.label,
                `${Math.round(Math.max(0, 100 - limit.usedPercent))}% left`,
                limit.resetsAt && `Resets ${formatDateTime(limit.resetsAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </section>
        )}
        <Button
          onClick={() => {
            onClose();
            onDetails();
          }}
        >
          Usage details
        </Button>
      </div>
    </ResponsiveDialogSurface>
  );
}
