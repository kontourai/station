import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import { linkedPullRequestDescription } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { EngineAccountUsage } from '@kontourai/station-contracts/engine-accounts';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  type ApiRequestScope,
  type GitStatusResult,
  getJson,
  useApiQuery,
} from '@kontourai/station-sdk';
import {
  EngineAccountRequestError,
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatSession } from '../../types';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import type { SessionContextCardProps } from '../chat-dock/SessionContextCard';
import type { ConversationConnection } from '../conversation/ConversationConnectionContext';
import { BrandIcon } from '../icons/BrandIcon';
import {
  ArrowRightGlyph,
  BranchGlyph,
  EngineGlyph,
  FolderGlyph,
} from '../icons/Glyph';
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
  modelBlockedReason?: string;
  onOpenTools?: () => void;
}

function isAccountWeek(
  window: { id: string; scope?: 'account' },
  seconds: number | undefined,
) {
  return (
    window.scope === 'account' &&
    (seconds === undefined
      ? window.id === 'seven-day' || window.id === 'weekly'
      : seconds === 7 * 24 * 3600)
  );
}

function weeklyUsedPercent(usage: EngineAccountUsage | undefined) {
  if (usage?.status !== 'ok') return undefined;
  return usage.windows.find((window) =>
    isAccountWeek(window, window.durationSeconds),
  )?.usedPercent;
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
  const noProfileAccounts =
    accounts.isError &&
    accounts.error instanceof EngineAccountRequestError &&
    accounts.error.status === 404;
  const accountError = accounts.isError && !noProfileAccounts;
  const active = accounts.data?.accounts.find(
    (account) => account.ref === accounts.data?.activeProfileRef,
  );
  const usage = useEngineAccountUsageQuery(
    connectionId,
    active?.ref ?? null,
    scope,
    showUsage && !!active,
  );
  const quota = useApiQuery(
    [
      'inspector-connection-quota',
      scope.apiBase,
      scope.authorityKey,
      connectionId,
    ],
    async (signal): Promise<ConnectionQuotaResult | null> => {
      const response = await getJson(
        `${scope.apiBase}/api/connections/${encodeURIComponent(connectionId)}/quota`,
        { requestScope: scope, signal },
      );
      if (response.status === 404) return null;
      if (!response.ok) throw new EngineAccountRequestError(response.status);
      return response.json();
    },
    {
      enabled: showUsage && noProfileAccounts,
      retry: false,
      staleTime: 30_000,
    },
  );
  const used = !showUsage
    ? undefined
    : noProfileAccounts
      ? quota.data?.kind === 'snapshot'
        ? quota.data.snapshot.windows.find((window) =>
            isAccountWeek(
              window,
              window.windowDurationMins === undefined
                ? undefined
                : window.windowDurationMins * 60,
            ),
          )?.usedPercent
        : undefined
      : weeklyUsedPercent(usage.data);
  const refetch = accountError
    ? accounts.refetch
    : noProfileAccounts
      ? quota.refetch
      : usage.refetch;
  return (
    <>
      {(accounts.isLoading || usage.isLoading || quota.isLoading) && (
        <SkeletonBlock count={1} label="Loading engine account" />
      )}
      {(accountError || usage.isError || quota.isError) && (
        <ErrorState
          variant="compact"
          title={
            accountError
              ? 'Couldn’t read engine account'
              : 'Couldn’t read weekly limit'
          }
          action={<Button onClick={() => void refetch()}>Retry</Button>}
        />
      )}
      {children({
        account: active?.label,
        weekly:
          used === undefined
            ? undefined
            : Math.round(Math.max(0, Math.min(100, 100 - used))),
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
  const base = useApiQuery(
    [
      'chat-inspector-project-base',
      data.apiBase,
      data.requestScope?.authorityKey ?? null,
      data.conversationId,
      checkout?.projectSlug ?? null,
      checkout?.workingDir ?? null,
      git?.isRepo ? (git.lastCommit?.sha ?? null) : null,
    ],
    async (signal): Promise<GitStatusResult> => {
      if (!checkout || !data.requestScope)
        throw new Error('Project checkout is unavailable');
      const query = new URLSearchParams({
        projectSlug: checkout.projectSlug,
        path: checkout.workingDir,
        compareProjectBase: '1',
      });
      const response = await getJson(
        `${data.apiBase}/api/coding/git/status?${query}`,
        { requestScope: data.requestScope, signal },
      );
      const result = await response.json();
      if (!response.ok || !result.success)
        throw new Error('Couldn’t read Project base');
      return result.data;
    },
    {
      enabled: !!checkout && !!data.requestScope && !!git?.isRepo,
      retry: false,
      staleTime: 10_000,
      refetchOnMount: 'always',
    },
  );
  const comparison = base.data?.isRepo ? base.data.projectBase : undefined;
  const counts = useWorkingTreeLineCounts(
    git?.isRepo && git.changes.length ? checkout : undefined,
  );
  const engine =
    data.engine && (engineDisplayLabel(data.engine) ?? data.engine);
  const title = data.model || engine;
  const subtitle = data.model && engine;
  const facts = [
    ['Effort', title ? undefined : data.effort],
    ['Agent', data.agent === engine ? undefined : data.agent],
    ['Where', data.where],
    ['Since', since],
    ['Permissions', details.details?.approvals],
  ].filter(([, value]) => Boolean(value));
  const project = details.workspace?.projectName;
  const branch = git?.isRepo && git.branch;
  return (
    <>
      {title && (
        <div className="chat-inspector__model">
          <BrandIcon
            name=""
            engineId={data.provider ?? data.engine}
            size={36}
            fallback={<EngineGlyph />}
          />
          <div>
            <strong>{title}</strong>
            <p>
              {subtitle && <span>{subtitle}</span>}
              {subtitle && data.effort && ' · '}
              {data.effort && (
                <>
                  <span>{data.effort}</span> effort
                </>
              )}
            </p>
          </div>
        </div>
      )}
      {facts.length > 0 && (
        <dl className="chat-inspector__facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(project || branch) && (
        <dl className="chat-inspector__checkout">
          {project && (
            <>
              <dt>
                <FolderGlyph />
                <span className="sr-only">Workspace</span>
              </dt>
              <dd>{project}</dd>
            </>
          )}
          {branch && (
            <>
              <dt>
                <BranchGlyph />
                <span className="sr-only">Branch</span>
              </dt>
              <dd>
                <code>{branch}</code>
              </dd>
            </>
          )}
        </dl>
      )}
      {checkout && data.requestScope && git?.isRepo && (
        <dl className="chat-inspector__facts">
          <div>
            <dt>Project remote base</dt>
            <dd>
              {base.isError ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void base.refetch()}
                >
                  Retry base comparison
                </Button>
              ) : base.isFetching ? (
                <SkeletonBlock count={1} label="Loading Project base" />
              ) : comparison ? (
                <span
                  role="img"
                  aria-label={`${comparison.ref} · ${comparison.ahead} ahead, ${comparison.behind} behind`}
                >
                  {comparison.ref.slice('refs/remotes/'.length)} · ↑
                  {comparison.ahead} ↓{comparison.behind}
                </span>
              ) : (
                'Unavailable'
              )}
            </dd>
          </div>
        </dl>
      )}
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
  onOpenUsage,
  onOpenChanges,
  checkout,
}: {
  checkout?: { projectSlug: string; workingDir: string };
  data: ChatInspectorData;
  details: SessionContextCardProps;
  history: ReturnType<typeof useChatInspectorLineage>;
  onOpenUsage: () => void;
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
            <h3>
              {id === 'usage' ? (
                <Button
                  variant="ghost"
                  aria-label="View usage"
                  onClick={onOpenUsage}
                >
                  {detailLabels[id]}
                  <ArrowRightGlyph />
                </Button>
              ) : (
                detailLabels[id]
              )}
            </h3>
            {sections[id]}
          </section>
        ))}
      <ChatInspectorCustomization {...preferences} />
    </div>
  );
}
