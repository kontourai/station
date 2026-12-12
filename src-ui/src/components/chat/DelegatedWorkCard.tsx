import {
  CHILD_WORK_SUMMARY_MAX_CHARS,
  type ChildWorkDisplayStatus,
  type ChildWorkItem,
  childWorkCutOff,
  childWorkDisplayStatus,
  childWorkKindOf,
} from '@kontourai/station-contracts/child-work';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { type ReactNode, useId, useState } from 'react';
import { useElapsedClock } from '../../hooks/useElapsedClock';
import {
  CHILD_WORK_MODEL_SOURCE_TEXT,
  childWorkKindLabel,
  childWorkResultText,
  childWorkStatusLabel,
  childWorkSummaryLabel,
  childWorkUsageClauses,
  formatChildWorkElapsed,
} from '../../utils/child-work-display';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import { parseEpochMs } from '../../utils/parseEpochMs';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import { Button } from '../Button';
import {
  childChatTarget,
  useChildChatNavigation,
} from '../chat-dock/ChildChatNavigationContext';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import {
  ArrowDownGlyph,
  ArrowRightGlyph,
  CheckGlyph,
  CloseGlyph,
  TerminalGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { ChildWorkActivity } from './ChildWorkActivity';
import { ChildWorkIdentity } from './ChildWorkIdentity';
import { LazyChildWorkInstructionPanel } from './LazyChildWorkInstructionPanel';
import { LazyMarkdown } from './LazyMarkdown';
import './SubagentTranscriptCard.css';

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;

/** One Markdown line as the plain text it renders: no block markers, code
 * spans, emphasis or link syntax. */
function plainMarkdownLine(line: string): string {
  // A code fence line renders as no text.
  if (/^(?:`{3,}|~{3,})/.test(line.trim())) return '';
  return line
    .trim()
    .replace(/^(?:#{1,6}\s+|>\s*)+/, '')
    .replace(LIST_ITEM, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(`+)([^`]*?)\1/g, '$2')
    .replace(/`/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
    .trim();
}

/**
 * The collapsed card's one line of the result (#4266): Markdown stripped, so
 * a cut never leaves a stray backtick, and a first line that introduces a
 * list ("Found three issues:") followed by the list's first item.
 */
export function subagentSummaryPreview(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const firstIndex = lines.findIndex((line) => plainMarkdownLine(line));
  if (firstIndex < 0) return '';
  const first = plainMarkdownLine(lines[firstIndex]!);
  if (!first.endsWith(':')) return first;
  const item = lines
    .slice(firstIndex + 1)
    .find((line) => LIST_ITEM.test(line.trim()) && plainMarkdownLine(line));
  return item ? `${first} ${plainMarkdownLine(item)}` : first;
}

function StatusGlyph({
  status,
  cutOff,
}: {
  status: ChildWorkDisplayStatus;
  cutOff: boolean;
}) {
  if (status === 'running')
    return <span className="subagent-card__spinner" aria-hidden="true" />;
  // Finished, but its reply stopped at the output limit: not a plain check.
  if (cutOff) return <WarningGlyph />;
  if (status === 'completed') return <CheckGlyph />;
  if (status === 'failed') return <CloseGlyph />;
  // A stop someone made is an outcome; the dashed ring is kept for the two
  // observations of an absence (no result, an unconfirmed stop).
  if (status === 'cancelled')
    return <span className="subagent-card__stopped" aria-hidden="true" />;
  // Its engine died under it: an observed end, so a solid mark, not a ring.
  if (status === 'interrupted') return <WarningGlyph />;
  return <span className="subagent-card__hollow" aria-hidden="true" />;
}

export function DelegatedWorkCard({
  item,
  provider,
  stationName,
  command,
  title: displayTitle,
  agent,
  runningActivity,
  observedElapsedMs,
  actions,
  onOpen,
  openUnavailable,
}: {
  item: ChildWorkItem;
  provider?: string;
  stationName?: string;
  command?: string;
  title?: string;
  agent?: SessionIconAgent;
  runningActivity?: ReactNode;
  observedElapsedMs?: number;
  actions?: ReactNode;
  onOpen?: (trigger: HTMLButtonElement) => void;
  openUnavailable?: boolean;
}) {
  const workKind = childWorkKindOf(item);
  const isAgent = workKind === 'agent';
  const [expanded, setExpanded] = useState(false);
  const openChild = useChildChatNavigation();
  const connection = useOptionalConversationConnection();
  const detailId = useId();
  const titleId = useId();
  const running = item.status === 'running';
  const startedAtMs = parseEpochMs(item.startedAt);
  const endedAtMs = parseEpochMs(item.endedAt);
  const now = useElapsedClock(
    running && startedAtMs !== undefined && observedElapsedMs === undefined,
  );

  // Running: the live clock from the reported start. Settled: the reported
  // start and end, else the engine's own duration. Nothing reported: absent.
  const elapsedMs =
    observedElapsedMs ??
    (startedAtMs === undefined
      ? running
        ? undefined
        : item.usage?.durationMs
      : running
        ? now - startedAtMs
        : endedAtMs !== undefined
          ? endedAtMs - startedAtMs
          : item.usage?.durationMs);

  const kindLabel = childWorkKindLabel(item);
  const title =
    displayTitle ??
    item.title ??
    kindLabel ??
    (isAgent ? 'Subagent' : workKind === 'monitor' ? 'Monitor' : 'Command');
  const engine = isAgent && provider ? engineDisplayLabel(provider) : null;
  // A result that only restates the title says nothing; a command's
  // engine-written summary reduces to its exit code.
  const summary = childWorkResultText(item, title);
  const preview = running
    ? item.progress && item.progress !== title
      ? item.progress
      : undefined
    : summary
      ? subagentSummaryPreview(summary) || undefined
      : undefined;
  const usage = childWorkUsageClauses(item.usage);
  const cutOff = childWorkCutOff(item);
  const status = childWorkDisplayStatus(item);
  const statusLabel = childWorkStatusLabel(item);
  // A cut-off child is not a finished one: it keeps its own styling.
  const statusKey = cutOff ? 'cut-off' : status;

  const hasChat = Boolean(
    item.transcript ||
      item.result?.handle?.kind === 'session' ||
      item.producer === 'station-delegate',
  );

  return (
    <div
      className="subagent-card"
      data-status={statusKey}
      data-testid="subagent-card"
    >
      <div className="subagent-card__header">
        <button
          type="button"
          className="subagent-card__main"
          aria-expanded={expanded}
          aria-controls={expanded ? detailId : undefined}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="subagent-card__glyph">
            {isAgent ? (
              <ChildWorkIdentity provider={provider} agent={agent} />
            ) : (
              <span className="subagent-card__command-glyph" aria-hidden="true">
                <TerminalGlyph />
              </span>
            )}
          </span>
          <span className="subagent-card__text">
            <span className="subagent-card__headline">
              <strong id={titleId} className="subagent-card__title">
                {title}
              </strong>
              <span
                className={`subagent-card__status subagent-card__status--${statusKey}`}
              >
                <StatusGlyph status={status} cutOff={cutOff} />
                {statusLabel}
              </span>
            </span>
            {expanded && !isAgent && (
              <span className="subagent-card__meta">
                {workKind === 'monitor'
                  ? 'Background monitor'
                  : 'Background command'}
              </span>
            )}
            {expanded && isAgent && (
              <span className="subagent-card__meta">
                {[kindLabel && kindLabel !== title ? kindLabel : null, engine]
                  .filter(Boolean)
                  .map((part) => `${part} · `)
                  .join('')}
                <span
                  className="subagent-card__model"
                  data-reported={item.model ? 'true' : 'false'}
                  title={
                    item.model
                      ? CHILD_WORK_MODEL_SOURCE_TEXT[item.model.source]
                      : undefined
                  }
                >
                  {item.model
                    ? modelIdentityLabel(item.model.id)
                    : 'model not reported'}
                </span>
              </span>
            )}
            {running && isAgent ? (
              (runningActivity ?? (
                <ChildWorkActivity
                  tool={item.latestTool}
                  progress={item.progress}
                />
              ))
            ) : !expanded && preview ? (
              <span className="subagent-card__preview">
                {isAgent &&
                  !running &&
                  item.result?.source &&
                  item.result.source !== 'tool-return' && (
                    <span>{childWorkSummaryLabel(item.result.source)}: </span>
                  )}
                {preview}
              </span>
            ) : !expanded && isAgent && item.status === 'completed' ? (
              <span className="subagent-card__preview subagent-card__preview--gap">
                No summary reported
              </span>
            ) : null}
          </span>
          <span className="subagent-card__aside">
            {elapsedMs !== undefined && (
              <span className="subagent-card__elapsed">
                {formatChildWorkElapsed(elapsedMs)}
              </span>
            )}
            <span className="subagent-card__chevron" aria-hidden="true">
              {expanded ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
            </span>
          </span>
        </button>
        {(hasChat || actions) && (
          <div className="subagent-card__controls">
            {hasChat && (
              <Button
                size="sm"
                className="tap-target"
                variant="secondary"
                aria-describedby={titleId}
                disabled={
                  openUnavailable || (!onOpen && (!openChild || !connection))
                }
                onClick={(event) => {
                  if (onOpen) onOpen(event.currentTarget);
                  else if (connection && openChild) {
                    openChild({
                      ...childChatTarget(item, connection),
                      title,
                      returnFocus: event.currentTarget,
                    });
                  }
                }}
              >
                Open chat
              </Button>
            )}
            {actions}
          </div>
        )}
      </div>
      {expanded && (
        <div className="subagent-card__detail" id={detailId}>
          {stationName && (
            <p className="subagent-card__note">Via {stationName}</p>
          )}
          {!isAgent && command && (
            <pre className="subagent-card__command">
              <code>{command}</code>
            </pre>
          )}
          {item.producer === 'engine-subagent' && isAgent && (
            <LazyChildWorkInstructionPanel
              threadId={item.reporterThreadId}
              childId={item.childId}
              turnId={item.controls?.steer?.turnId}
              running={running}
              statusLabel={statusLabel}
              name={title}
              historyAvailable={!!item.transcript}
            />
          )}
          {summary ? (
            <div className="subagent-card__summary">
              <span className="subagent-card__note">
                {isAgent
                  ? childWorkSummaryLabel(item.result?.source)
                  : 'Result'}
              </span>
              <LazyMarkdown>{summary}</LazyMarkdown>
            </div>
          ) : isAgent ? (
            <p className="subagent-card__note">
              {running ? 'Result pending' : 'No summary reported'}
            </p>
          ) : null}
          {summary && item.result?.summaryTruncated && (
            <p className="subagent-card__note">
              Summary cut at {CHILD_WORK_SUMMARY_MAX_CHARS.toLocaleString()}{' '}
              characters.
            </p>
          )}
          {usage.length > 0 && (
            <p className="subagent-card__note">{usage.join(' · ')}</p>
          )}
        </div>
      )}
    </div>
  );
}
