import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import type {
  EngineAccountUsage,
  EngineAccountUsageWindow,
} from '@kontourai/station-contracts/engine-accounts';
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
import { branchHeading, branchLabel } from '../../utils/branchLabel';
import { Button } from '../Button';
import {
  NO_PROJECT_LABEL,
  OWN_FOLDER_LABEL,
  type SessionContextCardProps,
} from '../chat-dock/SessionContextCard';
import type { ConversationConnection } from '../conversation/ConversationConnectionContext';
import { BrandIcon } from '../icons/BrandIcon';
import {
  ArrowRightGlyph,
  BranchGlyph,
  ChartGlyph,
  DiffGlyph,
  EngineGlyph,
  FolderGlyph,
} from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';
import { ChatInspectorChecks } from './ChatInspectorChecks';
import {
  ChatInspectorCustomization,
  type DetailSectionId,
  detailLabels,
  useChatInspectorCustomization,
} from './ChatInspectorCustomization';
import {
  InspectorLineage,
  type useChatInspectorLineage,
} from './ChatInspectorLineage';
import { ChatInspectorOpenIn } from './ChatInspectorOpenIn';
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
  modelId?: string;
  effort?: string;
  where?: string;
  since?: string | number;
  toolServers?: ChatSession['engineMcpServers'];
  lineage?: Parameters<typeof InspectorLineage>[0]['lineage'];
  onOpenModel?: () => void;
  modelBlockedReason?: string;
}

export function isAccountWeek(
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

function accountWeek(usage: EngineAccountUsage | undefined) {
  if (usage?.status !== 'ok') return undefined;
  return usage.windows.find((window) =>
    isAccountWeek(window, window.durationSeconds),
  );
}

function ChatInspectorAccount({
  scope,
  connectionId,
  children,
}: {
  scope: ApiRequestScope;
  connectionId: string;
  children: (data: {
    account?: string;
    engine?: string;
    weekly?: EngineAccountUsageWindow;
  }) => React.ReactNode;
}) {
  const accounts = useEngineAccountsQuery(connectionId, scope, true);
  const noProfileAccounts =
    accounts.isError &&
    accounts.error instanceof EngineAccountRequestError &&
    accounts.error.status === 404;
  const accountError = accounts.isError && !noProfileAccounts;
  const profiles = accounts.isError ? undefined : accounts.data;
  const active = profiles?.accounts.find(
    (account) => account.ref === profiles.activeProfileRef,
  );
  const readUsage = active?.authState === 'authenticated';
  const usage = useEngineAccountUsageQuery(
    connectionId,
    active?.ref ?? null,
    scope,
    readUsage,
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
      enabled: noProfileAccounts,
      retry: false,
      staleTime: 30_000,
    },
  );
  const weeklyError = noProfileAccounts
    ? quota.isError
    : readUsage && usage.isError;
  const snapshot =
    noProfileAccounts && !quota.isError && quota.data?.kind === 'snapshot'
      ? quota.data.snapshot
      : undefined;
  const quotaWeek = snapshot?.windows.find((window) =>
    isAccountWeek(
      window,
      window.windowDurationMins === undefined
        ? undefined
        : window.windowDurationMins * 60,
    ),
  );
  const weekly = quotaWeek
    ? {
        id: quotaWeek.id,
        label: 'Weekly limit',
        usedPercent: quotaWeek.usedPercent,
        resetsAt: quotaWeek.resetDeadlineAt,
      }
    : readUsage && !usage.isError
      ? accountWeek(usage.data)
      : undefined;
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
      {(accountError || weeklyError) && (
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
        engine: profiles?.engine ?? snapshot?.provider,
        weekly,
      })}
    </>
  );
}

function Running({
  data,
  details,
  onOpenChanges,
  onOpenFiles,
  checkout,
}: {
  checkout?: { projectSlug: string; workingDir: string };
  data: ChatInspectorData;
  details: SessionContextCardProps;
  onOpenChanges: () => void;
  onOpenFiles: () => void;
}) {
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
  const project = details.workspace?.projectName;
  const directory = details.workspace?.directory ?? undefined;
  const managed = details.workspace?.managed === true;
  // The folder's path shows under its name for a chat with its own folder;
  // then its actions sit under it, on the same left edge.
  const showsPath = Boolean(directory && (project || checkout || managed));
  const stacked = showsPath || Boolean(checkout);
  const branch = git?.isRepo && branchLabel(git);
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
            <strong title={data.modelId}>{title}</strong>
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
      {/* The glance names the engine above; what can be changed (agent,
          effort, approvals) stands in Setup (owner, 2026-12-23). */}
      {(project || checkout || directory || branch) && (
        <dl className="chat-inspector__checkout">
          {(project || checkout || directory) && (
            <div>
              <dt>
                <FolderGlyph />
                <span className="sr-only">Workspace</span>
              </dt>
              <dd
                className={`chat-inspector__folder${stacked ? ' chat-inspector__folder--stacked' : ''}`}
              >
                {/* One folder line: its name, then where it is, as main's
                    Workspace row said it. A folder Station made is named,
                    its hashed path kept as the tooltip; any other prints
                    its path. Copy folder path is the chat menu's. */}
                <span className="chat-inspector__folder-name">
                  <span>
                    {project ||
                      checkout?.projectSlug ||
                      (managed ? NO_PROJECT_LABEL : directory)}
                  </span>
                  {showsPath &&
                    (managed ? (
                      <span
                        className="chat-inspector__folder-path"
                        title={directory}
                      >
                        {OWN_FOLDER_LABEL}
                      </span>
                    ) : (
                      <span className="chat-inspector__folder-path">
                        <bdi dir="ltr">{directory}</bdi>
                      </span>
                    ))}
                </span>
                {(details.workspace?.action || checkout) && (
                  <span className="chat-inspector__folder-actions">
                    {details.workspace?.action && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={details.workspace.action.onSelect}
                      >
                        {details.workspace.action.label}
                      </Button>
                    )}
                    {checkout && (
                      <ChatInspectorOpenIn
                        key={JSON.stringify([
                          data.apiBase,
                          data.requestScope?.authorityKey,
                          data.conversationId,
                          checkout.workingDir,
                        ])}
                        data={data}
                        folder={checkout.workingDir}
                        onOpenFiles={onOpenFiles}
                      />
                    )}
                  </span>
                )}
              </dd>
            </div>
          )}
          {/* A chat whose folder was removed says so where its branch
              stood, never that it is clean or not a repository. */}
          {git?.isRepo === false && git.folderMissing && (
            <div>
              <dt>
                <BranchGlyph />
                <span className="sr-only">Branch</span>
              </dt>
              <dd>This chat’s folder is gone</dd>
            </div>
          )}
          {branch && (
            <div>
              <dt>
                <BranchGlyph />
                <span className="sr-only">{branchHeading(git)}</span>
              </dt>
              <dd>
                <code>{branch}</code>
              </dd>
            </div>
          )}
          {/* The base comparison is a fact only when it has a value: no
              "Unavailable" row, and no Retry a person must press. */}
          {branch && comparison && (
            <div>
              <dt>
                <span className="sr-only">Project remote base</span>
              </dt>
              <dd className="chat-inspector__base">
                <span
                  role="img"
                  aria-label={`${comparison.ref} · ${comparison.ahead} ahead, ${comparison.behind} behind`}
                >
                  {comparison.ref.slice('refs/remotes/'.length)} · ↑
                  {comparison.ahead} ↓{comparison.behind}
                </span>
              </dd>
            </div>
          )}
          {git?.isRepo && git.changes.length > 0 && (
            <div>
              <dt>
                <DiffGlyph />
              </dt>
              <dd>
                {/* A row that opens Changes, with the chevron the other
                    lines that open something carry. */}
                <button
                  type="button"
                  className="chat-inspector__changes-link"
                  onClick={onOpenChanges}
                >
                  <span>
                    {git.changes.length} changed{' '}
                    {git.changes.length === 1 ? 'file' : 'files'}
                    {counts && ` · +${counts.additions} −${counts.deletions}`}
                  </span>
                  <ArrowRightGlyph />
                </button>
              </dd>
            </div>
          )}
        </dl>
      )}
    </>
  );
}

export function ChatInspectorDetails({
  data,
  details,
  history,
  onOpenUsage,
  onOpenChanges,
  onOpenFiles,
  checkout,
  only,
  customize = true,
}: {
  checkout?: { projectSlug: string; workingDir: string };
  /** The blocks this mount draws; Details puts Usage's in its Usage section. */
  only?: readonly DetailSectionId[];
  /** Whether this mount draws the show, hide and reorder control. */
  customize?: boolean;
  data: ChatInspectorData;
  details: SessionContextCardProps;
  history: ReturnType<typeof useChatInspectorLineage>;
  /** Absent where this mount is already the Usage section. */
  onOpenUsage?: () => void;
  onOpenChanges: () => void;
  onOpenFiles: () => void;
}) {
  const preferences = useChatInspectorCustomization();
  const usage = (weekly?: EngineAccountUsageWindow, weeklySource?: string) => (
    <ChatInspectorUsage
      conversationId={data.conversationId}
      apiBase={data.apiBase}
      station={data.station}
      weekly={weekly}
      weeklySource={weeklySource}
    />
  );
  const sections = {
    running: (
      <Running
        data={data}
        details={details}
        checkout={checkout}
        onOpenFiles={onOpenFiles}
        onOpenChanges={onOpenChanges}
      />
    ),
    usage:
      data.accountScope && data.connectionId ? (
        <ChatInspectorAccount
          scope={data.accountScope}
          connectionId={data.connectionId}
        >
          {({ weekly, engine, account }) => {
            const source = engine ?? data.provider ?? data.engine;
            const label = source && (engineDisplayLabel(source) ?? source);
            return usage(weekly, [label, account].filter(Boolean).join(' · '));
          }}
        </ChatInspectorAccount>
      ) : (
        usage()
      ),
  };
  return (
    <div className="chat-inspector__details">
      {preferences.sections
        .filter(({ id, shown }) => shown && (!only || only.includes(id)))
        .map(({ id }) =>
          id === 'checks' ? (
            <ChatInspectorChecks
              key={id}
              label={detailLabels[id]}
              conversationId={data.accountScope ? data.conversationId : ''}
            />
          ) : id === 'lineage' ? (
            <InspectorLineage
              key={id}
              label={detailLabels[id]}
              lineage={data.lineage}
              history={history}
              elsewhere={!customize}
            />
          ) : (
            <section key={id} aria-label={detailLabels[id]}>
              <h3
                className={
                  (id === 'running' && (data.model || data.engine)) ||
                  // Inside Details' Usage section its own name is the heading.
                  (id === 'usage' && !onOpenUsage)
                    ? 'sr-only'
                    : undefined
                }
              >
                {id === 'usage' && onOpenUsage ? (
                  <Button
                    variant="ghost"
                    aria-label="View usage"
                    onClick={onOpenUsage}
                  >
                    <ChartGlyph />
                    {detailLabels[id]}
                    <ArrowRightGlyph />
                  </Button>
                ) : (
                  detailLabels[id]
                )}
              </h3>
              {sections[id]}
            </section>
          ),
        )}
      {customize && <ChatInspectorCustomization {...preferences} />}
    </div>
  );
}
