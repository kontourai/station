import type { EngineAccountUsage } from '@kontourai/station-contracts/engine-accounts';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ApiRequestScope } from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatSession } from '../../types';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import type { SessionContextCardProps } from '../chat-dock/SessionContextCard';
import type { ConversationConnection } from '../conversation/ConversationConnectionContext';
import { linkedPullRequestDescription } from '../pull-requests/linked-pull-request-search';
import {
  linkKey,
  useConversationPullRequestLinks,
} from '../pull-requests/useConversationPullRequestLinks';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import {
  ChatInspectorCustomization,
  detailLabels,
  useChatInspectorCustomization,
} from './ChatInspectorCustomization';
import {
  InspectorLineage,
  type useChatInspectorLineage,
} from './ChatInspectorLineage';
import { ChatInspectorUsage } from './ChatInspectorUsage';
import { useWorkingTreeLineCounts } from './DiffPanel';

export interface ChatInspectorData {
  conversationId: string;
  apiBase: string;
  requestScope?: ConversationConnection['requestScope'] | null;
  accountScope?: ApiRequestScope;
  connectionId?: string;
  station?: StationConnection;
  agent?: string;
  engine?: string;
  provider?: string;
  model?: string;
  effort?: string;
  where?: string;
  since?: string | number;
  toolServers?: ChatSession['engineMcpServers'];
  lineage?: Parameters<typeof InspectorLineage>[0]['lineage'];
  onOpenModel?: () => void;
  onOpenTools?: () => void;
}

function weeklyRemaining(usage: EngineAccountUsage | undefined) {
  if (usage?.status !== 'ok') return undefined;
  const window = usage.windows.find(
    (entry) =>
      !entry.model &&
      (entry.id === 'seven-day' ||
        entry.id === 'weekly' ||
        (['primary', 'secondary'].includes(entry.id) &&
          entry.durationSeconds === 7 * 24 * 3600)),
  );
  return window
    ? Math.round(Math.max(0, Math.min(100, 100 - window.usedPercent)))
    : undefined;
}

export function ChatInspectorAccount({
  scope,
  connectionId,
  showUsage,
  children,
}: {
  scope: ApiRequestScope;
  connectionId: string;
  showUsage: boolean;
  children: (data: { account?: string; weekly?: number }) => React.ReactNode;
}) {
  const accounts = useEngineAccountsQuery(connectionId, scope, true);
  const active = accounts.data?.accounts.find(
    (account) => account.ref === accounts.data?.activeProfileRef,
  );
  const usage = useEngineAccountUsageQuery(
    connectionId,
    active?.ref ?? null,
    scope,
    showUsage && !!active,
  );
  return (
    <>
      {(accounts.isLoading || usage.isLoading) && (
        <SkeletonBlock count={1} label="Loading engine account" />
      )}
      {(accounts.isError || usage.isError) && (
        <ErrorState
          variant="compact"
          title={
            accounts.isError
              ? 'Couldn’t read engine account'
              : 'Couldn’t read weekly limit'
          }
          action={
            <Button
              onClick={() =>
                void (accounts.isError ? accounts.refetch() : usage.refetch())
              }
            >
              Retry
            </Button>
          }
        />
      )}
      {children({
        account: active?.label,
        weekly: weeklyRemaining(usage.data),
      })}
    </>
  );
}

function Running({
  data,
  details,
  onOpenChanges,
  checkout,
}: {
  checkout?: { projectSlug: string; workingDir: string };
  data: ChatInspectorData;
  details: SessionContextCardProps;
  onOpenChanges: () => void;
}) {
  const since = data.since && formatDateTime(data.since);
  const git = details.gitStatus;
  const counts = useWorkingTreeLineCounts(
    git?.isRepo && git.changes.length ? checkout : undefined,
  );
  const facts = [
    ['Agent', data.agent],
    ['Engine', data.engine && (engineDisplayLabel(data.engine) ?? data.engine)],
    ['Model', data.model],
    ['Effort', data.effort],
    ['Where', data.where],
    ['Since', since],
    ['Permissions', details.details?.approvals],
    ['Workspace', details.workspace?.projectName],
    ['Branch', git?.isRepo ? git.branch : undefined],
  ];
  return (
    <>
      <dl className="chat-inspector__facts">
        {facts
          .filter(([, value]) => Boolean(value))
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {git?.isRepo && git.changes.length > 0 && (
        <Button size="sm" variant="ghost" onClick={onOpenChanges}>
          {git.changes.length} changed{' '}
          {git.changes.length === 1 ? 'file' : 'files'}
          {counts && ` · +${counts.additions} −${counts.deletions}`}
        </Button>
      )}
    </>
  );
}

function Checks({ conversationId }: { conversationId?: string }) {
  const { links } = useConversationPullRequestLinks(conversationId ?? '');
  if (links.isLoading)
    return <SkeletonBlock count={1} label="Loading checks" />;
  if (links.isError) {
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read checks"
        action={<Button onClick={() => void links.refetch()}>Retry</Button>}
      />
    );
  }
  if (!links.data?.links.length)
    return <Empty variant="compact" label="Nothing linked yet" />;
  return (
    <ul className="chat-inspector__list">
      {links.data.links.map((link) => {
        const status =
          link.status.state === 'current' ? link.status : undefined;
        const url = status?.url;
        return (
          <li key={linkKey(link)}>
            <span>{linkedPullRequestDescription(link)}</span>
            {status?.changedFiles !== undefined &&
              status.additions !== undefined &&
              status.deletions !== undefined && (
                <span>
                  {' · '}
                  {status.changedFiles} files +{status.additions} −
                  {status.deletions}
                </span>
              )}
            {url && /^https?:\/\//i.test(url) && (
              <>
                {' · '}
                <a href={url} target="_blank" rel="noreferrer">
                  Open pull request #{link.ref}
                </a>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ChatInspectorDetails({
  data,
  details,
  history,
  onOpenChanges,
  checkout,
}: {
  checkout?: { projectSlug: string; workingDir: string };
  data: ChatInspectorData;
  details: SessionContextCardProps;
  history: ReturnType<typeof useChatInspectorLineage>;
  onOpenChanges: () => void;
}) {
  const preferences = useChatInspectorCustomization();
  const usage = (weeklyRemaining?: number) => (
    <ChatInspectorUsage
      conversationId={data.conversationId}
      apiBase={data.apiBase}
      station={data.station}
      weeklyRemaining={weeklyRemaining}
    />
  );
  const sections = {
    running: (
      <Running
        data={data}
        details={details}
        checkout={checkout}
        onOpenChanges={onOpenChanges}
      />
    ),
    lineage: <InspectorLineage lineage={data.lineage} history={history} />,
    usage:
      data.accountScope && data.connectionId ? (
        <ChatInspectorAccount
          scope={data.accountScope}
          connectionId={data.connectionId}
          showUsage
        >
          {({ weekly }) => usage(weekly)}
        </ChatInspectorAccount>
      ) : (
        usage()
      ),
    checks: (
      <Checks
        conversationId={(data.accountScope && data.conversationId) || undefined}
      />
    ),
  };
  return (
    <div className="chat-inspector__details">
      {preferences.sections
        .filter(({ shown }) => shown)
        .map(({ id }) => (
          <section key={id} aria-label={detailLabels[id]}>
            <h3>{detailLabels[id]}</h3>
            {sections[id]}
          </section>
        ))}
      <ChatInspectorCustomization {...preferences} />
    </div>
  );
}
