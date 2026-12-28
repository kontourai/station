import type { SessionInventoryViewItem } from '@kontourai/station-basis-pane/session-inventory-view';
import type {
  StationResourceSummaryRow,
  ThreadAuthoredInputRow,
  ThreadToolResultRow,
} from '@kontourai/station-contracts/session-inventory';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  SessionInventoryRequestError,
  useSessionInventoryInput,
} from '@kontourai/station-sdk/session-inventory';
import {
  TaskToolResultRequestError,
  useSessionToolResultQuery,
} from '@kontourai/station-sdk/task-tool-results';
import { type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { Button } from '../components/Button';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { useShowSurface } from '../contexts/useShowSurface';
import { formatCost } from '../lib/cost-formatting';
import { modelIdentityLabel } from '../utils/modelCapabilities';
import { describeStationFailure } from '../utils/stationFailure';

/**
 * What a failed body read can honestly tell the user, and whether trying
 * again could change it. The read routes answer a missing, denied or
 * stale-principal read alike (404, non-disclosing), and 401/403 come from
 * authentication; retrying any of those gets the same answer. A 2xx the
 * client refused is a contract mismatch, also not fixed by retrying. Only an
 * outage (503) or no response at all (status 0) is worth another try.
 */
export function describeItemReadFailure(
  error: unknown,
  noun: 'input' | 'tool result',
): { title: string; description: string; retryable: boolean } {
  // Both clients throw only their own typed error; `0` is "no response".
  const status =
    error instanceof SessionInventoryRequestError ||
    error instanceof TaskToolResultRequestError
      ? error.status
      : 0;
  if (status === 404)
    return {
      title: `This ${noun} isn't available`,
      description:
        'It may have been removed, or this device may no longer have access to this chat.',
      retryable: false,
    };
  if (status >= 200 && status < 300)
    return {
      title: `This ${noun} couldn't be shown`,
      description:
        'Station sent a response this app could not read. Update this app or the Station host so both run the same version.',
      retryable: false,
    };
  return {
    title: `This ${noun} didn't load`,
    description:
      status === 0
        ? 'Station could not be reached. Check the connection, then try again.'
        : describeStationFailure(error).body,
    retryable: describeStationFailure(error).retryable !== false,
  };
}

function ReadFailure({
  title,
  description,
  retry,
  onOpenChat,
  openChatFirst = false,
}: {
  title: string;
  description: ReactNode;
  retry?: {
    label: string;
    onRetry(): void;
    pending?: boolean;
  };
  onOpenChat?(): void;
  /** Trying again rarely helps here, so the way that does comes first. */
  openChatFirst?: boolean;
}) {
  const chatLeads = openChatFirst && onOpenChat !== undefined;
  const retryButton = retry ? (
    // A pending check keeps the button focusable (busy, not `disabled` as
    // ActionControl's `pending` would make it): disabling the focused control
    // drops focus to the page and takes Escape and keyboard travel with it.
    // Same spinner.
    <Button
      key="retry"
      variant={chatLeads ? 'secondary' : 'primary'}
      className={retry.pending ? 'is-pending' : undefined}
      onClick={retry.pending ? undefined : retry.onRetry}
      aria-busy={retry.pending || undefined}
      aria-disabled={retry.pending || undefined}
    >
      {retry.pending ? (
        <span className="button__spinner" aria-hidden="true" />
      ) : null}
      {retry.label}
    </Button>
  ) : null;
  const openChatButton = onOpenChat ? (
    <Button
      key="open-chat"
      variant={chatLeads ? 'primary' : 'secondary'}
      onClick={onOpenChat}
    >
      Open chat
    </Button>
  ) : null;
  return (
    <ErrorState
      variant="default"
      className="session-inventory__item-failure"
      title={title}
      description={description}
      action={
        retryButton || openChatButton ? (
          <div className="session-inventory__item-details-actions">
            {chatLeads
              ? [openChatButton, retryButton]
              : [retryButton, openChatButton]}
          </div>
        ) : undefined
      }
    />
  );
}

function InputDetails({
  row,
  requestScope,
  footer,
  onOpenChat,
  focusTarget,
}: {
  row: ThreadAuthoredInputRow;
  requestScope: ApiRequestScope;
  footer: ReactNode;
  onOpenChat?(): void;
  /** Where focus goes when the failure panel holding it goes away. */
  focusTarget: RefObject<HTMLElement | null>;
}) {
  const query = useSessionInventoryInput(
    row.sessionId,
    row.eventId,
    row.turnId,
    requestScope,
  );
  // A recheck that finds the host now serves the read unmounts the failure
  // panel and the Check again button that had focus. Focus would fall to the
  // page, outside the dialog's Escape handling, so it moves to this item's
  // details instead, but only when it was actually lost.
  const wasUnsupported = useRef(false);
  useEffect(() => {
    if (query.hostSupport === 'unsupported') {
      wasUnsupported.current = true;
      return;
    }
    if (!wasUnsupported.current) return;
    wasUnsupported.current = false;
    const active = document.activeElement;
    if (!active || active === document.body)
      focusTarget.current?.focus({ preventScroll: true });
  }, [query.hostSupport, focusTarget]);
  if (query.hostSupport === 'unsupported') {
    // Unsupported is not proof of an old host: a hosted deployment never
    // serves this read (#4177). The recheck result says only what it saw.
    const stillUnsupported = query.hostRecheck === 'still-unsupported';
    return (
      <ReadFailure
        title={
          stillUnsupported
            ? "Details still aren't available here"
            : "Details aren't available here"
        }
        description={
          stillUnsupported
            ? 'Checked just now. Open the chat to read the message. If this Station runs an older version, update it and check again.'
            : 'This Station may run an older version. Open the chat to read the message, or update Station and check again.'
        }
        retry={{
          label: 'Check again',
          onRetry: () => void query.recheckHost(),
          pending: query.hostRecheck === 'checking',
        }}
        onOpenChat={onOpenChat}
        openChatFirst
      />
    );
  }
  if (query.error) {
    const failure = describeItemReadFailure(query.error, 'input');
    return (
      <ReadFailure
        title={failure.title}
        description={failure.description}
        retry={
          failure.retryable
            ? { label: 'Retry', onRetry: () => void query.refetch() }
            : undefined
        }
        onOpenChat={onOpenChat}
      />
    );
  }
  if (!query.data)
    return <SkeletonBlock count={2} label="Loading input details" />;
  // The row's own title already names the input kind; the body is its text.
  return (
    <>
      {query.data.prompt ? (
        <pre className="session-inventory__input-text">{query.data.prompt}</pre>
      ) : (
        <p>This input contains attachments only.</p>
      )}
      {query.data.attachments.length ? (
        <ul aria-label="Input attachments">
          {query.data.attachments.map((file, index) => (
            <li key={index}>
              {file.name} · {file.mediaType} · {file.size.toLocaleString()}{' '}
              bytes
            </li>
          ))}
        </ul>
      ) : null}
      {footer}
    </>
  );
}

function ToolDetails({
  row,
  requestScope,
  footer,
  onOpenChat,
}: {
  row: ThreadToolResultRow;
  requestScope: ApiRequestScope;
  footer: ReactNode;
  onOpenChat?(): void;
}) {
  const query = useSessionToolResultQuery(row.sessionId, row.eventId, {
    requestScope,
  });
  if (query.error) {
    const failure = describeItemReadFailure(query.error, 'tool result');
    return (
      <ReadFailure
        title={failure.title}
        description={failure.description}
        retry={
          failure.retryable
            ? { label: 'Retry', onRetry: () => void query.refetch() }
            : undefined
        }
        onOpenChat={onOpenChat}
      />
    );
  }
  if (!query.data)
    return <SkeletonBlock count={2} label="Loading tool result" />;
  const result = query.data;
  // The row's own title already names the tool.
  return (
    <>
      <p>Status: {result.terminalStatus}</p>
      {result.content.map((part, index) =>
        part.type === 'text' ? (
          <pre key={index}>{part.text}</pre>
        ) : (
          <p key={index}>
            {part.type === 'image'
              ? `Image (${part.mediaType})`
              : `File: ${part.name} (${part.mediaType})`}
          </p>
        ),
      )}
      {result.truncated ? (
        <p role="status">
          This recorded result is truncated. Some content was omitted.
        </p>
      ) : null}
      {footer}
    </>
  );
}

function ResourceDetails({ row }: { row: StationResourceSummaryRow }) {
  const facts = Object.entries({
    Model: row.model && modelIdentityLabel(row.model),
    Engine: row.engine,
    'Input tokens': row.inputTokens,
    'Output tokens': row.outputTokens,
    'Cached tokens': row.cachedTokens,
    'Reported cost':
      row.costMicros === undefined
        ? undefined
        : formatCost(
            { amount: row.costMicros / 1_000_000, currency: 'USD' },
            'reported',
            false,
            6,
          ),
    'Elapsed milliseconds': row.elapsedMs,
  }).filter(([, value]) => value !== undefined);
  if (!facts.length)
    return <Empty variant="compact" label="Usage not reported" />;
  return (
    <dl className="session-inventory__resources">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{typeof value === 'number' ? value.toLocaleString() : value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Bodies are mounted only for the exact selected row, under its current authority. */
export function SessionInventoryItemDetails({
  item,
  requestScope,
  onDismiss,
}: {
  item: SessionInventoryViewItem;
  requestScope: ApiRequestScope;
  onDismiss?(): void;
}) {
  const showSurface = useShowSurface();
  const detailsRef = useRef<HTMLElement>(null);
  const openSession = (session: string) => {
    onDismiss?.();
    showSurface('chat', { session });
  };
  const row = item.row;
  if (!row)
    return <p role="status">Live activity has no retained detail yet.</p>;
  const sessionId =
    'sessionId' in row
      ? row.sessionId
      : 'provenanceSessionId' in row
        ? row.provenanceSessionId
        : undefined;
  const openChat = sessionId ? () => openSession(sessionId) : undefined;
  // The recorded origin describes a body that was read. Under a failed read
  // it is noise between the failure and what to do next, so the body owns
  // whether it appears; Open chat moves into the failure as its way out.
  const footer = (
    <div className="session-inventory__item-details-footer">
      <details>
        <summary>Recorded origin</summary>
        <dl>
          <dt>Owner</dt>
          <dd>{row.owner.owner}</dd>
          {sessionId ? (
            <>
              <dt>Session</dt>
              <dd>{sessionId}</dd>
            </>
          ) : null}
          {'turnId' in row && row.turnId ? (
            <>
              <dt>Turn</dt>
              <dd>{row.turnId}</dd>
            </>
          ) : null}
          {'eventId' in row ? (
            <>
              <dt>Event</dt>
              <dd>{row.eventId}</dd>
            </>
          ) : null}
          <dt>Relationship</dt>
          <dd>{row.relations.join(', ')}</dd>
        </dl>
      </details>
      {openChat ? (
        <div className="session-inventory__item-details-actions">
          <Button onClick={openChat}>Open chat</Button>
        </div>
      ) : null}
    </div>
  );
  const bodyOwnsFooter =
    row.kind === 'thread-authored-input' || row.kind === 'thread-tool-result';
  return (
    <section
      ref={detailsRef}
      className="session-inventory__item-details"
      aria-label={`${item.label} details`}
      tabIndex={-1}
    >
      {row.kind === 'thread-authored-input' ? (
        <InputDetails
          row={row}
          requestScope={requestScope}
          footer={footer}
          onOpenChat={openChat}
          focusTarget={detailsRef}
        />
      ) : null}
      {row.kind === 'thread-tool-result' &&
      row.terminalStatus === 'unresolved' ? (
        // Nothing to read: the command never reported an outcome, and the
        // result read refuses it. The same two facts as the adapters'
        // UNRESOLVED_TOOL_OUTPUT, without naming which boundary passed
        // (most engines settle at session end, Muse at turn end).
        <>
          <p>
            No result recorded. This command never reported an outcome, so
            whether it ran is unknown.
          </p>
          {footer}
        </>
      ) : row.kind === 'thread-tool-result' ? (
        <ToolDetails
          row={row}
          requestScope={requestScope}
          footer={footer}
          onOpenChat={openChat}
        />
      ) : null}
      {row.kind === 'station-request-decision' ? (
        <>
          <h4>Recorded decision</h4>
          <p>{row.status}</p>
          <p>Request: {row.requestId}</p>
          <p>
            Open the session to read the request and surrounding conversation.
          </p>
        </>
      ) : null}
      {row.kind === 'station-plan-snapshot' ? (
        <>
          <h4>Plan snapshot</h4>
          <p>
            Revision {row.revision}. Open the session to inspect the recorded
            plan.
          </p>
        </>
      ) : null}
      {row.kind === 'station-delegation' ? (
        <>
          <h4>Delegated work</h4>
          <p>Child session: {row.childSessionId}</p>
          <Button onClick={() => openSession(row.childSessionId)}>
            Open delegated session
          </Button>
        </>
      ) : null}
      {row.kind === 'station-resource-summary' ? (
        <ResourceDetails row={row} />
      ) : null}
      {row.kind === 'surface-answer-contribution' ? (
        <dl>
          <dt>Review</dt>
          <dd>{row.reviewedSource.review}</dd>
          <dt>Currentness</dt>
          <dd>{row.reviewedSource.currentness}</dd>
          <dt>Checked</dt>
          <dd>{row.reviewedSource.checkedAt}</dd>
        </dl>
      ) : null}
      {row.kind === 'flow-gate-verdict' ||
      row.kind === 'flow-policy-verdict' ||
      row.kind === 'gate-evaluation' ? (
        <>
          <h4>Recorded verdict</h4>
          <p>{row.verdict}</p>
          <p>
            {row.kind === 'flow-gate-verdict'
              ? row.gateId
              : row.kind === 'flow-policy-verdict'
                ? row.policyId
                : row.evaluationId}
          </p>
        </>
      ) : null}
      {row.kind === 'flow-agents-narrative' ? (
        <>
          <h4>Retained narrative</h4>
          <p>Captured {row.capturedAt}</p>
          <p>{row.narrativeRef}</p>
        </>
      ) : null}
      {'taskId' in row ? (
        <>
          <h4>Kept reference</h4>
          <p>Task: {row.taskId}</p>
          <p>Reference: {row.referenceId}</p>
        </>
      ) : null}
      {row.kind === 'station-session-output' ? (
        <>
          <h4>Declared output</h4>
          <p>{row.output.label ?? row.output.descriptor.kind}</p>
          <p>
            Declared {row.output.declaredAt}. Use{' '}
            {row.output.descriptor.kind === 'workspace-file'
              ? 'Open'
              : 'Inspect'}{' '}
            below to see it.
          </p>
        </>
      ) : null}
      {bodyOwnsFooter ? null : footer}
    </section>
  );
}
