import {
  collectRuntimeEventContentRefs,
  hasRuntimeEventContentRefs,
} from '@kontourai/station-contracts/runtime-event-content';
import { useApprovalContentQuery } from '@kontourai/station-sdk/runtime-event-content';
import {
  type ToolRequestRuleGrant,
  type ToolRequestServerGrant,
  type ToolRequestSessionGrant,
  toolApprovalPolicy,
  toolRequestAllGrantFromPayload,
  toolRequestFromPayload,
  toolRequestRuleGrantFromPayload,
  toolRequestServerGrantFromPayload,
  toolRequestSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  contentRefreshVersion,
  recordViewedContentDigest,
  subscribeContentRefresh,
} from '../../hooks/orchestration/answerRequest';
import { commandOnlyArgs } from '../../hooks/orchestration/pendingRequestRows';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import type { ToolCallData } from './ToolCallDisplay';

/**
 * docs/design/event-content-spill.md: an approval whose content was stored
 * out of line is loaded whole before any surface offers Allow. Until it has
 * loaded, `allowable` is false and the card offers only Deny; once it has,
 * the card shows the resolved arguments and derives its grants from the
 * resolved request, and the answer path sends the proof of the load.
 */
export interface ApprovalContentGate {
  status: 'not-needed' | 'loading' | 'ready' | 'error';
  allowable: boolean;
  /** Resolved arguments to show in place of the stored ones. */
  args?: unknown;
  sessionGrant?: ToolRequestSessionGrant;
  canAllowOnce?: boolean;
  serverGrant?: ToolRequestServerGrant;
  /** `null`: the resolved request offers no command-prefix grant. */
  ruleGrant?: ToolRequestRuleGrant | null;
  /** Whether the resolved request offers the session-wide grant. */
  allGrant?: boolean;
  retry: () => void;
}

const NOT_NEEDED: ApprovalContentGate = {
  status: 'not-needed',
  allowable: true,
  retry: () => {},
};
const LOADING: ApprovalContentGate = {
  status: 'loading',
  allowable: false,
  retry: () => {},
};

/**
 * The gate, and the loader element the caller renders. The query runs in
 * that element, so a row with nothing stored out of line (nearly every row)
 * mounts no query at all.
 */
export function useApprovalContent(
  toolCall: ToolCallData,
  active: boolean,
): { gate: ApprovalContentGate; loader: ReactNode } {
  const target = useOptionalConversationConnection();
  const threadId = toolCall.approvalThreadId;
  const requestId = toolCall.approvalId;
  const requestEventId = toolCall.approvalEventId;
  // A request needs loading when its stored form (or the call it binds)
  // shows a reference, or when the server refused an allow for content
  // this surface did not know about (a 409 marks it).
  const contentMark = () =>
    threadId && requestEventId
      ? contentRefreshVersion(threadId, requestEventId)
      : 0;
  // The same pure getter serves the client and the server render (the tool
  // batch's first frame renders static markup); it returns a primitive.
  const marked = useSyncExternalStore(
    subscribeContentRefresh,
    contentMark,
    contentMark,
  );
  const needed =
    active &&
    Boolean(threadId && requestId) &&
    (Boolean(toolCall.approvalContentEvent) ||
      // The bound call's arguments arrived spilled after the request.
      hasRuntimeEventContentRefs(toolCall.args) ||
      marked > 0);
  const [gate, setGate] = useState<{
    key: string;
    gate: ApprovalContentGate;
  }>();
  const narrow = (value: ApprovalContentGate): ApprovalContentGate => ({
    ...value,
    allowable:
      value.allowable &&
      (!target?.station ||
        target.station.capabilities.approvalAnswer.state === 'allowed'),
    ...(target?.station &&
    target.station.capabilities.approvalTrustTool.state !== 'allowed'
      ? { sessionGrant: 'none', ruleGrant: null, allGrant: false }
      : {}),
    ...(target?.station &&
    target.station.capabilities.approvalTrustServer.state !== 'allowed'
      ? { serverGrant: 'none' }
      : {}),
  });
  if (!needed) return { gate: narrow(NOT_NEEDED), loader: null };
  const key = JSON.stringify([
    target?.apiBase,
    target?.requestScope?.authorityKey,
    requestEventId ?? requestId,
    marked,
  ]);
  return {
    gate: narrow(gate?.key === key ? gate.gate : LOADING),
    loader: (
      <ApprovalContentLoader
        key={key}
        toolCall={toolCall}
        refreshVersion={marked}
        onChange={(next) => setGate({ key, gate: next })}
      />
    ),
  };
}

function ApprovalContentLoader({
  toolCall,
  refreshVersion,
  onChange,
}: {
  toolCall: ToolCallData;
  refreshVersion: number;
  onChange: (gate: ApprovalContentGate) => void;
}) {
  const threadId = toolCall.approvalThreadId;
  const requestEventId = toolCall.approvalEventId;
  // The server defines what is loaded and proved; the references this row
  // shows key the query, so a later bound `tool.started` refetches.
  const shownRefs = collectRuntimeEventContentRefs(toolCall.args).map(
    (ref) => ref.ref,
  );
  const target = useOptionalConversationConnection();
  const query = useApprovalContentQuery({
    ...target,
    threadId,
    requestId: toolCall.approvalId,
    requestEventId,
    shownRefs,
    refreshVersion,
  });
  const { data, isError, refetch } = query;
  // biome-ignore lint/correctness/useExhaustiveDependencies: onChange is a fresh closure per render; the query state and request identity are what matter.
  useEffect(() => {
    const retry = () => void refetch();
    if (!data) {
      onChange({
        status: isError ? 'error' : 'loading',
        allowable: false,
        retry,
      });
      return;
    }
    if (threadId && requestEventId && data.required)
      recordViewedContentDigest(
        threadId,
        requestEventId,
        data.viewedContentDigest,
        target?.requestScope?.authorityKey,
        target?.apiBase,
      );
    const payload =
      data.request.method === 'request.opened'
        ? data.request.payload
        : undefined;
    onChange({
      status: 'ready',
      allowable: true,
      args:
        commandOnlyArgs(payload) ??
        data.args ??
        toolRequestFromPayload(payload).toolInput ??
        toolCall.args,
      canAllowOnce: toolApprovalPolicy(payload, data.request.provider).once,
      sessionGrant: toolRequestSessionGrantFromPayload(
        payload,
        data.request.provider,
      ),
      serverGrant: toolRequestServerGrantFromPayload(
        payload,
        data.request.provider,
      ),
      ruleGrant:
        toolRequestRuleGrantFromPayload(payload, data.request.provider) ?? null,
      allGrant: toolRequestAllGrantFromPayload(payload, data.request.provider),
      retry,
    });
  }, [data, isError, refetch, threadId, requestEventId, target]);
  return null;
}
