import { linkedPullRequestChecks } from '@kontourai/station-contracts/conversation-pull-request-links';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { reportsEngineTokens } from '@kontourai/station-contracts/runtime';
import type { ReactNode } from 'react';
import { useAccessManagement } from '../../hooks/useCanManageAccess';
import { formatTokenCount } from '../../utils/formatTokenCount';
import { Button } from '../Button';
import { SubagentTranscriptCard } from '../chat/SubagentTranscriptCard';
import { foldTranscriptChildren } from '../chat/transcriptChildProjection';
import type { SessionContextCardProps } from '../chat-dock/SessionContextCard';
import { ConversationConnectionProvider } from '../conversation/ConversationConnectionContext';
import { useChatAccountUsage } from '../conversation-stats/ChatUsageAccount';
import { useSharedChatUsage } from '../conversation-stats/sharedChatUsage';
import { WarningGlyph } from '../icons/Glyph';
import { useConversationPullRequestLinks } from '../pull-requests/useConversationPullRequestLinks';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import {
  ChatInspectorCustomization,
  useChatInspectorCustomization,
} from './ChatInspectorCustomization';
import {
  type ChatInspectorData,
  ChatInspectorDetails,
  isAccountWeek,
} from './ChatInspectorDetails';
import { EngineHistory, useChatInspectorLineage } from './ChatInspectorLineage';
import './ChatCodingInspectorPanel.css';

/**
 * The /chats inspector's Details blocks, mounted in Details' one scroll (the
 * owner's no-tabs-inside-tabs ruling, N-1): Work's top carries what is
 * running with its checkout, linked changes, lineage and delegated work;
 * Usage carries the bound account's week and the chat's engine history.
 * Each mounts only while its section is open, so its reads wait for it.
 */
interface BlocksProps {
  data: ChatInspectorData;
  details: SessionContextCardProps;
  checkout?: { projectSlug: string; workingDir: string };
}

function useLineage(data: ChatInspectorData, enabled = true) {
  return useChatInspectorLineage(
    data.conversationId,
    data.apiBase,
    data.requestScope,
    enabled,
  );
}

/**
 * Details opens short: what runs the chat and what it is doing, with its
 * checkout, lead the scroll above the folded sections.
 */
export function ChatDetailsNow({
  data,
  details,
  checkout,
  onOpenChanges,
  onOpenFiles,
}: BlocksProps & { onOpenChanges: () => void; onOpenFiles: () => void }) {
  // Now running needs no lineage; the read waits for Work or Usage.
  const history = useLineage(data, false);
  return (
    <ChatInspectorDetails
      // Details' summary line names when the chat started, once.
      data={{ ...data, since: undefined }}
      details={details}
      history={history}
      checkout={checkout}
      only={['running']}
      customize={false}
      onOpenChanges={onOpenChanges}
      onOpenFiles={onOpenFiles}
    />
  );
}

export function ChatDetailsOverview({
  data,
  details,
  checkout,
  onOpenUsage,
  onOpenChanges,
  onOpenFiles,
}: BlocksProps & {
  onOpenUsage: () => void;
  onOpenChanges: () => void;
  onOpenFiles: () => void;
}) {
  const history = useLineage(data);
  return (
    <>
      <ChatInspectorDetails
        data={data}
        details={details}
        history={history}
        checkout={checkout}
        only={['checks', 'lineage']}
        customize={false}
        onOpenUsage={onOpenUsage}
        onOpenChanges={onOpenChanges}
        onOpenFiles={onOpenFiles}
      />
      <Delegated data={data} details={details} history={history} />
    </>
  );
}

function Delegated({
  data,
  details,
  history,
}: BlocksProps & { history: ReturnType<typeof useChatInspectorLineage> }) {
  const running = details.details?.runningWork;
  const work = [...foldTranscriptChildren(history.data?.events)].filter(
    ([, child]) => child.item.status !== 'running' || !running,
  );
  return (
    <section className="chat-inspector__details" aria-label="Delegated">
      <h3>Delegated</h3>
      {history.isLoading ? (
        <SkeletonBlock count={1} label="Loading delegated work" />
      ) : history.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read delegated work"
          action={<Button onClick={() => void history.refetch()}>Retry</Button>}
        />
      ) : work.length > 0 ? (
        <ConversationConnectionProvider
          value={{
            apiBase: data.apiBase,
            requestScope: data.requestScope ?? undefined,
            station: data.station,
          }}
        >
          {work.map(([key, child]) => (
            <SubagentTranscriptCard
              key={key}
              child={{ ...child, stationName: data.where }}
            />
          ))}
        </ConversationConnectionProvider>
      ) : !running ? (
        <Empty
          variant="compact"
          label="Nothing here yet"
          description="Work this chat delegates to other agents appears here."
        />
      ) : null}
    </section>
  );
}

export function ChatDetailsUsageMore({ data, details }: BlocksProps) {
  const history = useLineage(data);
  return (
    <>
      <ChatInspectorDetails
        data={data}
        details={details}
        history={history}
        only={['usage']}
        customize={false}
        onOpenChanges={() => {}}
        onOpenFiles={() => {}}
      />
      {data.station?.routeKind !== 'relay' && (
        <EngineHistory history={history} />
      )}
    </>
  );
}

/** Details' show, hide and reorder control, at the end of its one scroll. */
export function ChatDetailsCustomize() {
  const preferences = useChatInspectorCustomization();
  return <ChatInspectorCustomization {...preferences} />;
}

/**
 * A folded section's one figure. Details mounts these only while it is open
 * and the section folded; each reuses its section's own query, so unfolding
 * reads nothing twice. A figure still loading keeps its space; one that
 * cannot be read leaves the line bare, and the section carries the error.
 */
/**
 * A folded figure that needs the reader: the notice colour and icon, on the
 * section's own line, so it moves nothing and reads as more than a fact.
 */
function SummaryAlert({
  tone,
  children,
}: {
  tone: 'negative' | 'caution';
  children: ReactNode;
}) {
  return (
    <span className="session-context-card__summary-alert" data-tone={tone}>
      <WarningGlyph /> {children}
    </span>
  );
}

export function SummaryPending() {
  return (
    <span
      className="session-context-card__summary-pending"
      aria-hidden="true"
    />
  );
}

function useHostUsage() {
  const usage = useSharedChatUsage();
  const host = !usage?.readTarget || usage.readTarget.routeKind === 'host';
  const binding = host ? usage?.source.account : undefined;
  return {
    usage,
    subscription: binding?.kind === 'subscription' ? binding : undefined,
  };
}

/** Setup: the bound account's name, for someone allowed to see it. */
export function ChatDetailsSetupSummary() {
  const { subscription } = useHostUsage();
  const access = useAccessManagement(Boolean(subscription));
  return subscription && access === 'allowed' ? <>{subscription.name}</> : null;
}

/** Usage: the account's week when there is one, else this chat's tokens. */
export function ChatDetailsUsageSummary() {
  const { usage, subscription } = useHostUsage();
  const account = useChatAccountUsage(
    subscription?.id,
    subscription?.profileRef,
  );
  if (subscription && account.status === 'loading') return <SummaryPending />;
  const week =
    account.status === 'reported'
      ? account.windows.find((window) =>
          isAccountWeek(window, window.durationSeconds),
        )
      : undefined;
  if (subscription && week) {
    // The engine's short name keeps the line whole on a phone; Setup's
    // line names the account itself.
    const provider = usage?.source.provider;
    const name =
      (provider && engineDisplayLabel(provider)) || subscription.name;
    const left = Math.max(0, Math.round(100 - week.usedPercent));
    const text = `${name} · ${left}% weekly left`;
    // Close to the limit, the figure reads as a notice, not a fact.
    return left <= 10 ? (
      <SummaryAlert tone="caution">{text}</SummaryAlert>
    ) : (
      <>{text}</>
    );
  }
  const stats = usage?.meter.stats;
  const tokens =
    stats && !stats.notFound && reportsEngineTokens(stats)
      ? stats.totalTokens
      : undefined;
  return tokens ? <>{formatTokenCount(tokens)} tokens</> : null;
}

/**
 * Work: failing checks first, then background tasks still running, then
 * its pull requests.
 */
export function ChatDetailsWorkSummary({ data, details }: BlocksProps) {
  // Linked changes are read only for this Station's own chat.
  const { links } = useConversationPullRequestLinks(
    data.accountScope ? data.conversationId : '',
  );
  if (data.accountScope && links.isLoading) return <SummaryPending />;
  // A failed read says so on the folded line, as the section does inside.
  if (links.isError)
    return <SummaryAlert tone="caution">Couldn’t read checks</SummaryAlert>;
  const rows = links.data?.links ?? [];
  const failing = rows.filter(
    (link) => linkedPullRequestChecks(link) === 'failing',
  ).length;
  // The pull requests' count leads, as main's card listed them unfolded.
  // Short words: the folded line shares a narrow panel with its heading.
  const pulls = `${rows.length} ${rows.length === 1 ? 'PR' : 'PRs'}`;
  if (failing)
    return (
      <SummaryAlert tone="negative">
        {pulls} ·{' '}
        {failing === rows.length || failing === 1
          ? 'Checks failing'
          : `Checks failing on ${failing}`}
      </SummaryAlert>
    );
  // Otherwise the folded line says what is in Work, from what Details
  // already holds: the changed files, the pull requests and running tasks.
  const changed = details.gitStatus?.isRepo
    ? details.gitStatus.changes.length
    : 0;
  const running = details.backgroundTasksRunning;
  const parts = [
    changed > 0 && `${changed} ${changed === 1 ? 'file' : 'files'}`,
    rows.length > 0 && pulls,
    running > 0 && `${running} ${running === 1 ? 'task' : 'tasks'} running`,
  ].filter(Boolean);
  return parts.length ? <>{parts.join(' · ')}</> : null;
}
