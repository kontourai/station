import type { McpAppPreviewReference } from '@kontourai/station-contracts/board';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { StationControlRefusalView } from '@kontourai/station-contracts/station-control-refusal';
import {
  type ToolRequestRuleGrant,
  type ToolRequestServerGrant,
  type ToolRequestSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import { memo } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { OutgoingSessionMessage } from './agent-message/OutgoingSessionMessage';
import { hasStationControlCallRow } from './agent-message/station-control-calls';
import {
  appearanceProposalResult,
  isAppearanceProposalCall,
} from './appearance-proposal-result';
import { ClaudeArtifactCard } from './ClaudeArtifactCard';
import { claudeArtifactLinkOf } from './claude-artifact-link';
import { DeviceAccessProposalCard } from './DeviceAccessProposalCard';
import {
  deviceAccessProposalId,
  isDeviceAccessProposalCall,
} from './device-access-proposal-result';
import { LoadFullContent } from './LoadFullContent';
import type { ToolApprovalHandler } from './ToolApprovalControls';
import { ToolCallRow } from './ToolCallRow';
import { TranscriptAppTools } from './TranscriptAppTools';
import { isToolCallAwaitingApproval } from './tool-call-labels';
import type { ToolCallLike } from './tool-call-runs';
import { useCallWithObservedRunning } from './useObservedRunningToolCalls';

const loadAppearanceProposalCard = () =>
  import('./AppearanceProposalCard').then((module) => ({
    default: module.AppearanceProposalCard,
  }));

/*
 * A tool call in a transcript, composed from its parts: the row
 * (`ToolCallRow`), its expanded details (`ToolCallDetails`) and a pending
 * call's approval controls (`ToolCallApproval`).
 */

/**
 * Flat `tool-invocation` shape — the single chat tool-part vocabulary shared by
 * the orchestration live path, the AI-SDK streaming path, the SDK refresh path
 * (`mapConversationMessages`), and the durable runtime-event projection. The
 * `input`/`output`/`errorText` fields cover the SDK refresh part naming; the
 * `args`/`result`/`error` fields cover the live + projection naming.
 */
export interface ToolCallData {
  type: string;
  toolCallId?: string;
  name?: string;
  toolName?: string;
  /** The engine's own category (ACP `ToolKind`), when it reported one. */
  toolKind?: string;
  /** The engine's own display names for the tool and its server. */
  toolTitle?: string;
  toolServerTitle?: string;
  server?: string;
  originalName?: string;
  purpose?: string;
  args?: any;
  input?: any;
  result?: any;
  output?: any;
  error?: string;
  errorText?: string;
  /** A station-control refusal, kept whole by Station (history reads). */
  stationControlRefusal?: StationControlRefusalView;
  /** A Claude Code Artifact publish's page; see `claude-artifact-link.ts`. */
  claudeArtifact?: unknown;
  appearanceProposal?: unknown;
  mcpAppPreview?: McpAppPreviewReference;
  state?: string;
  progressMessage?: string;
  /** When the call started (ISO), for a running row's elapsed time. */
  startedAt?: string;
  outputTruncated?: boolean;
  needsApproval?: boolean;
  approvalId?: string;
  /** #2316: the thread of the request that set `approvalId`. */
  approvalThreadId?: string;
  approvalEventId?: string;
  /** See `MessagePart.approvalContentEvent`. */
  approvalContentEvent?: CanonicalRuntimeEvent;
  /** See `MessagePart.contentThreadId`. */
  contentThreadId?: string;
  /** See `MessagePart.approvalToolName` — what the session grant names. */
  approvalToolName?: string;
  /** #2915/#2916: what a session answer grants; see `MessagePart`. */
  approvalSessionGrant?: ToolRequestSessionGrant;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
  approvalServerGrant?: ToolRequestServerGrant;
  approvalRuleGrant?: ToolRequestRuleGrant;
  approvalAllGrant?: true;
  cancelled?: boolean;
  approvalStatus?:
    | 'auto-approved'
    | 'user-approved'
    | 'user-denied'
    | 'policy-denied'
    | 'expired';
  /** See `MessagePart.approvalDecidedBy`. */
  approvalDecidedBy?: string;
}

/**
 * #2316: how an approval decision landed. `already-settled` means Station
 * refused it because the request is no longer open (answered elsewhere,
 * closed by the engine, cancelled, or expired) — verified against the
 * request itself, not inferred from an error.
 */
export type { ToolApprovalOutcome } from './ToolApprovalControls';

export interface ToolCallDisplayProps {
  toolCall: ToolCallData;
  /**
   * #2316: resolves when Station accepted the decision (or found it already
   * settled), rejects when it did not. The card stays actionable and says so
   * on rejection.
   */
  onApprove?: ToolApprovalHandler;
  showDetails?: boolean;
  sessionId?: string;
}

/** The row's kind glyph; see `ToolCallRow`. */
export { ToolCallGlyph } from './ToolCallRow';

/**
 * #3419: a call that sends a message to another Session reads as that
 * message in the sender's transcript ("Sent to <Session>") rather than as a
 * generic tool row. A call still waiting on a grant keeps the ordinary row,
 * because that is where its Allow and Deny live.
 */
function ToolCallDisplayComponent(
  props: ToolCallDisplayProps & { appTools: ReadonlySet<string> },
) {
  // A Claude Code Artifact publish reads as the page it published. Any other
  // Artifact action, a failure, or a link that does not check out keeps the
  // ordinary row with its raw result.
  if (isAppearanceProposalCall(props.toolCall)) {
    return (
      <LoadFullContent
        threadId={props.toolCall.contentThreadId}
        value={{ output: props.toolCall.output ?? props.toolCall.result }}
      >
        {(full) => {
          const proposal = appearanceProposalResult(
            full
              ? { ...props.toolCall, result: undefined, output: full.output }
              : props.toolCall,
          );
          return (
            <>
              <ToolCallRow {...props} />
              {proposal && (
                <LazyBoundary
                  key={proposal.id}
                  load={loadAppearanceProposalCard}
                  pending={
                    <SkeletonBlock
                      label="Loading appearance proposal"
                      count={1}
                    />
                  }
                  componentProps={{ proposal, sessionId: props.sessionId }}
                />
              )}
            </>
          );
        }}
      </LoadFullContent>
    );
  }
  if (isDeviceAccessProposalCall(props.toolCall)) {
    return (
      <LoadFullContent
        threadId={props.toolCall.contentThreadId}
        value={{ output: props.toolCall.output ?? props.toolCall.result }}
      >
        {(full) => {
          const id = deviceAccessProposalId(
            full?.output ?? props.toolCall.output ?? props.toolCall.result,
          );
          return (
            <>
              <ToolCallRow {...props} />
              {id && <DeviceAccessProposalCard key={id} id={id} />}
            </>
          );
        }}
      </LoadFullContent>
    );
  }
  const artifact = claudeArtifactLinkOf(props.toolCall);
  if (artifact) return <ClaudeArtifactCard link={artifact} />;
  return hasStationControlCallRow(props.toolCall) &&
    !isToolCallAwaitingApproval(props.toolCall) &&
    props.toolCall.approvalStatus !== 'user-denied' &&
    props.toolCall.approvalStatus !== 'policy-denied' ? (
    <OutgoingSessionMessage
      toolCall={props.toolCall}
      senderSessionId={props.sessionId}
    />
  ) : (
    <ToolCallRow {...props} />
  );
}

export const ToolCallDisplay = memo(function ToolCallDisplay(
  props: ToolCallDisplayProps,
) {
  // A call still running in the background reads as running, as its tool
  // batch and the Agents pane read it, not as "No result recorded".
  // ToolCallData is the narrower view of the same transcript part.
  const toolCall = useCallWithObservedRunning(
    props.toolCall as ToolCallLike,
  ) as ToolCallData;
  return (
    <TranscriptAppTools calls={[toolCall]}>
      {(appTools) => (
        <ToolCallDisplayComponent
          {...props}
          toolCall={toolCall}
          appTools={appTools}
        />
      )}
    </TranscriptAppTools>
  );
});
