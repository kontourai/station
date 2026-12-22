import type {
  InputRequestDecisionBody,
  InputRequestDecisionOption,
} from '@kontourai/station-contracts/input-request';
import {
  APPROVAL_SESSION_GRANTS_MENU_LABEL,
  approvalDecisionLayout,
} from '@kontourai/station-shared/input-request';
import { useDecisionSurface } from '../../../lib/custom-appearance/decision-surfaces';
import { ActionRow } from '../../ActionRow';
import { Button } from '../../Button';
import '../InputRequestDecision.css';
import { memo, useContext, useMemo } from 'react';
import { useIsMobile } from '../../../hooks/useIsMobile';
import type { ChatMessage } from '../../../types';
import {
  projectedRuntimeErrorRaw,
  translateChatError,
} from '../../../utils/chatErrorTranslation';
import {
  currentChatError,
  translateProjectedRuntimeError,
} from '../../../utils/historyChatError';
import { LazyBoundary } from '../../LazyBoundary';
import { SkeletonBlock } from '../../state';
import { ApprovalsHeldContext } from '../approvalsHeld';
import { useBrowserActivityScope } from '../BrowserActivityContext';
import {
  BrowserActivityRun,
  isBrowserActivityRun,
} from '../BrowserActivityRun';
import { splitBrowserActivityRuns } from '../browser-activity-calls';
import { FilePartPreview } from '../FilePartPreview';
import { InputRequestRecordRow } from '../InputRequestRecordRow';
import { LazyMarkdown } from '../LazyMarkdown';
import { LoadFullContent } from '../LoadFullContent';
import { ReasoningSection } from '../ReasoningSection';
import {
  SubagentCardsForCalls,
  SubagentTranscriptCard,
} from '../SubagentTranscriptCard';
import { ChatErrorDetails } from '../SystemEventMessage';
import {
  ToolCallBatchBoundary,
  usePreloadToolCallBatch,
} from '../ToolCallBatchBoundary';
import type { ToolApprovalOutcome } from '../ToolCallDisplay';
import { TranscriptAppTools } from '../TranscriptAppTools';
import { renderTranscriptToolCall } from '../TranscriptToolCall';
import {
  foldTurnWork,
  isToolCallPart,
  runWithoutCalls,
  splitToolCallRuns,
} from '../tool-call-runs';
import {
  type TranscriptChild,
  useTranscriptChildBlocks,
  useTranscriptChildrenForCalls,
} from '../transcript-child-work';
import { uiBlockIdentity } from '../ui-block-identity';
import { blockHasVisibleContent } from './visibleContent';

type MessageContentPart = NonNullable<ChatMessage['contentParts']>[number];

const loadUIBlock = () =>
  import('../UIBlockRenderer').then(({ UIBlockRenderer }) => ({
    default: UIBlockRenderer,
  }));

const loadVisualReply = () =>
  import('../PublishedHtmlReply').then(({ PublishedHtmlReply }) => ({
    default: PublishedHtmlReply,
  }));

/** Activity runs longer than this collapse to the ToolCallBatch
 * inline summary. 1 means a solo call stays inline; a run with reasoning or 2+ calls
 * becomes one line that expands in the transcript. Shared with
 * `StreamingMessage` so a run does not change shape when the turn settles.
 * Opening the group
 * is an explicit disclosure and shows each call even when details are off.
 * A call that still needs a grant is rendered under the summary so Allow
 * Once is not behind a tap and the rest of the run stays collapsed. */
const INLINE_RUN_LIMIT = 1;

interface MessageContentProps {
  sessionId?: string;
  /**
   * What the server's open read says this caller may do in the
   * conversation; a reloaded runtime-error part picks its hint by it, as the
   * error card does. Absent means unknown, and the full hint shows.
   */
  callerAccess?: { continue?: boolean; startChat?: boolean };
  contentParts?: MessageContentPart[];
  messageKey?: string;
  pagedHistoryRowKey?: string;
  textContent: string;
  chatFontSize: number;
  /** False only for read-only readers; see `ChatMessageList`. */
  showReasoning?: boolean;
  isStreamingMessage: boolean;
  /**
   * Phone transcript, settled turn: all of the turn's tool work — and the
   * narration between calls — collapses to one summary row where the first
   * call was (`foldTurnWork`); the outcome after the last call stays. The
   * caller decides settledness; a live turn keeps the per-run shape it
   * streamed with so it does not change shape until it settles.
   */
  foldWork?: boolean;
  onToolApproval?: (
    part: MessageContentPart,
    action:
      | 'once'
      | 'trust'
      | 'trust-server'
      | 'trust-rule'
      | 'trust-all'
      | 'deny',
  ) => Promise<ToolApprovalOutcome>;
}

export function useTranscriptParts(
  parts: MessageContentPart[],
  appTools: ReadonlySet<string>,
  showReasoning: boolean,
  foldWork = false,
) {
  const browserScope = useBrowserActivityScope();
  const anchoredChildren = useTranscriptChildrenForCalls(
    parts.flatMap((part) => (part.toolCallId ? [part.toolCallId] : [])),
  );
  // A call that spawned child work is drawn as that child's card, which
  // carries its status; its own row would only repeat the title.
  const cardCallIds = useMemo(
    () =>
      new Set(
        anchoredChildren.flatMap((child) =>
          child.item.parent?.toolCallId ? [child.item.parent.toolCallId] : [],
        ),
      ),
    [anchoredChildren],
  );
  const shouldFold = foldWork && !browserScope;
  const baseBlocks = useMemo(
    () =>
      shouldFold
        ? foldTurnWork(parts, appTools, showReasoning, cardCallIds)
        : splitToolCallRuns(parts, appTools, showReasoning),
    [parts, shouldFold, cardCallIds, appTools, showReasoning],
  );
  const blocks = useTranscriptChildBlocks(
    browserScope ? splitBrowserActivityRuns(baseBlocks) : baseBlocks,
  );
  return { blocks, browserScope, cardCallIds, shouldFold };
}

export function transcriptTextState(parts: readonly MessageContentPart[]) {
  return {
    hasAnswerText: parts.some(
      (part) => part.type === 'text' && Boolean(part.content?.trim()),
    ),
    hasReasoningPart: parts.some(
      (part) => part.type === 'reasoning' && Boolean(part.content),
    ),
  };
}

export function hasVisibleStreamingParts(
  blocks: ReturnType<typeof useTranscriptParts>['blocks'],
  showReasoning: boolean,
  showTools: boolean,
) {
  return blocks.some((block) =>
    block.type === 'tool-call-run' ||
    (block.type === 'content-part' && isToolCallPart(block.part))
      ? showTools ||
        (showReasoning &&
          block.type === 'tool-call-run' &&
          Boolean(block.interludes?.length))
      : blockHasVisibleContent(block, { showReasoning }),
  );
}

type StreamingParts = {
  renderText: (
    content: string,
    index: number,
    key: string | number,
    last: boolean,
  ) => React.ReactNode;
  renderReasoning?: (
    content: string,
    index: number,
    hasAnswerText: boolean,
  ) => React.ReactNode;
};

type PartRenderer = (
  part: MessageContentPart,
  index: number,
  expanded?: boolean,
) => React.ReactNode;

export function TranscriptParts({
  transcript,
  contentParts,
  messageKey,
  pagedHistoryRowKey,
  callerAccess,
  chatFontSize,
  showReasoning,
  isStreamingMessage = false,
  hasAnswerText,
  renderToolCall,
  streaming,
}: {
  transcript: ReturnType<typeof useTranscriptParts>;
  contentParts: MessageContentPart[];
  messageKey: string;
  pagedHistoryRowKey?: string;
  callerAccess?: MessageContentProps['callerAccess'];
  chatFontSize: number;
  showReasoning: boolean;
  isStreamingMessage?: boolean;
  hasAnswerText: boolean;
  renderToolCall?: PartRenderer;
  streaming?: StreamingParts;
}) {
  const { blocks, browserScope, cardCallIds, shouldFold } = transcript;
  const isMobile = useIsMobile();
  const uniqueResultIds = useMemo(() => {
    const unique = new Set<string>();
    if (!pagedHistoryRowKey || shouldFold) return unique;
    const seen = new Set<string>();
    for (const part of contentParts ?? []) {
      const id = part.sourceEventId;
      if (!isToolCallPart(part) || !id?.trim()) continue;
      if (seen.has(id)) unique.delete(id);
      else if (part.state === 'result') unique.add(id);
      seen.add(id);
    }
    return unique;
  }, [contentParts, shouldFold, pagedHistoryRowKey]);
  usePreloadToolCallBatch(
    blocks.some((block) => block.type === 'tool-call-run'),
  );
  // A settled row normally keeps its reasoning in the turn's overflow menu
  // (#2211). When reasoning is all the row has (a pass the reader steered
  // away from before it answered), the row shows it as a collapsed
  // disclosure instead, so the bubble is never an empty card.
  const reasoningIsAllThereIs = !blocks.some((block) =>
    blockHasVisibleContent(block, { showReasoning: false }),
  );
  const renderInterlude = (part: MessageContentPart, index: number) =>
    streaming ? (
      streaming.renderReasoning?.(
        part.content ?? '',
        index,
        Boolean(renderToolCall) || hasAnswerText,
      )
    ) : part.type === 'reasoning' ? (
      <ReasoningSection
        key={`reasoning:${index}`}
        content={part.content ?? ''}
        fontSize={chatFontSize}
        show={showReasoning}
        hasAnswerText={hasAnswerText}
        autoExpand={false}
      />
    ) : (
      <LazyMarkdown key={`interlude:${index}`}>
        {part.content ?? ''}
      </LazyMarkdown>
    );

  // The one run at the live edge of a streaming row: nothing but reasoning
  // after it. Only that batch keeps the latest thought on screen; an earlier
  // batch, or one the answer already follows, is history.
  const liveRunKey = streaming
    ? (() => {
        for (let index = blocks.length - 1; index >= 0; index -= 1) {
          const block = blocks[index]!;
          if (block.type === 'tool-call-run') return block.key;
          if (block.type !== 'content-part' || block.part.type !== 'reasoning')
            return undefined;
        }
        return undefined;
      })()
    : undefined;
  if (blocks.length) {
    return (
      <>
        {blocks.map((block) => {
          if (block.type === 'html-reply')
            return (
              <LazyBoundary
                key={block.key}
                load={loadVisualReply}
                componentProps={{ reference: block.reference }}
                surface={{ id: 'visual-reply', label: 'visual reply' }}
                pending={<SkeletonBlock label="Loading visual reply" />}
                shareAcrossMounts
              />
            );
          if (block.type === 'subagent')
            return (
              <SubagentTranscriptCard key={block.key} child={block.child} />
            );
          if (block.type === 'tool-call-run') {
            if (!renderToolCall)
              return block.interludes?.map(({ part, index }) =>
                renderInterlude(part, index),
              );
            if (browserScope && isBrowserActivityRun(block))
              return (
                <BrowserActivityRun
                  key={block.key}
                  run={block}
                  renderCall={renderToolCall}
                />
              );
            // A solo call stays inline. Calls with reasoning or sibling
            // calls share one summary line. The
            // live and settled share this threshold so a run does not
            // change shape when the turn completes.
            // A subagent a call spawned is drawn after the run, outside any
            // collapsed summary, so a folded turn never hides it.
            const subagents = (
              <SubagentCardsForCalls
                key={`subagents:${block.key}`}
                calls={block.calls}
              />
            );
            // A call drawn as its child's card leaves the run, so the run
            // neither repeats it nor folds it into "Ran N commands".
            const run = runWithoutCalls(block, cardCallIds);
            if (run.calls.length === 0)
              return [
                ...(run.interludes ?? []).map(({ part, index }) =>
                  renderInterlude(part, index),
                ),
                subagents,
              ];
            if (
              run.calls.length + (run.interludes?.length ?? 0) <=
              INLINE_RUN_LIMIT
            ) {
              return [
                ...run.calls.map(({ part, index }) =>
                  renderToolCall(part, index),
                ),
                subagents,
              ];
            }
            return [
              <ToolCallBatchBoundary
                key={block.key}
                // The streaming row's live-edge run keeps the latest thought
                // on screen between calls, not only while a call runs.
                live={block.key === liveRunKey}
                run={run}
                renderCall={renderToolCall}
                renderInterlude={renderInterlude}
              />,
              subagents,
            ];
          }

          const { index, part } = block;
          if (isToolCallPart(part)) return renderToolCall?.(part, index);
          if (streaming && part.type === 'reasoning' && part.content)
            return streaming.renderReasoning?.(
              part.content,
              index,
              hasAnswerText,
            );
          if (part.type === 'reasoning' && part.content) {
            // #2211: reasoning is the STREAMING row's follow-along surface.
            // Once a row settles, the reasoning record opens from the turn's
            // overflow menu (TurnActionsMenu) instead of occupying a
            // disclosure row inside the answer bubble. StreamingMessage owns
            // the live path; this component renders settled rows, so only the
            // last-message-while-active case keeps the section here.
            if (!isStreamingMessage && !reasoningIsAllThereIs) return null;
            return (
              <ReasoningSection
                key={index}
                content={part.content}
                fontSize={chatFontSize}
                show={showReasoning}
                // A settled reasoning-only row starts collapsed: the answer
                // is not still coming, so there is nothing to follow along.
                hasAnswerText={isStreamingMessage ? hasAnswerText : true}
                autoExpand={!isMobile}
              />
            );
          }
          if (part.type === 'text' && part.content) {
            // #765 A1: a runtime-error part rehydrated from the durable
            // projection carries the structured code beside its raw engine
            // prose. Render the same translated copy the live path shows
            // instead of the raw text (e.g. a bare
            // "No conversation found with session ID: <uuid>"); an uncoded
            // or unmapped failure keeps its verbatim prose.
            if (part.runtimeError) {
              const raw = projectedRuntimeErrorRaw(part.content);
              const translated = translateProjectedRuntimeError(
                part.content,
                part.runtimeErrorCode,
                callerAccess,
              );
              if (translated) {
                const recordedError = {
                  message: raw,
                  code: part.runtimeErrorCode,
                };
                const wantsDetails =
                  translateChatError(recordedError).disclosureRaw ||
                  translateChatError(currentChatError(recordedError))
                    .disclosureRaw;
                return (
                  <div key={index}>
                    <LazyMarkdown>{translated}</LazyMarkdown>
                    {wantsDetails ? <ChatErrorDetails raw={raw} /> : null}
                  </div>
                );
              }
            }
            // docs/design/event-content-spill.md: a prompt or reply shown as
            // its stored preview offers the rest on demand.
            if (part.spilledText) {
              const spilled = part.spilledText;
              return (
                <LoadFullContent
                  key={block.key ?? index}
                  threadId={spilled.threadId}
                  value={spilled.ref}
                >
                  {(full) => (
                    <LazyMarkdown>
                      {typeof full === 'string' ? full : part.content}
                    </LazyMarkdown>
                  )}
                </LoadFullContent>
              );
            }
            if (streaming)
              return streaming.renderText(
                part.content,
                index,
                block.key ?? index,
                block === blocks.at(-1),
              );
            // archive#3354: persisted text parts keep their highlighting —
            // they previously rendered plain once the turn settled.
            // Paging prepends parts to this same row. When prose borders a
            // single durable result, its Markdown can keep its mounted state
            // even though the part's position changed.
            const next = contentParts?.[index + 1];
            const neighbor = next ?? contentParts?.[index - 1];
            const resultId =
              isToolCallPart(neighbor) && !part.runtimeError
                ? neighbor?.sourceEventId
                : undefined;
            const pagedKey =
              resultId && uniqueResultIds.has(resultId)
                ? JSON.stringify([
                    pagedHistoryRowKey,
                    next ? 'before' : 'after',
                    resultId,
                  ])
                : undefined;
            return (
              <LazyMarkdown key={block.key ?? pagedKey ?? index}>
                {part.content}
              </LazyMarkdown>
            );
          }
          // A record's own note inside a turn (a stop, hook feedback, a
          // part left out): shown, but not the agent's words.
          if (part.type === 'notice' && part.content) {
            return (
              <p key={index} className="message-notice">
                {part.content}
              </p>
            );
          }
          if (part.type === 'file') {
            return (
              <FilePartPreview
                key={index}
                part={part}
                allParts={contentParts}
              />
            );
          }
          if (part.type === 'ui-block' && part.uiBlock) {
            const identity = uiBlockIdentity(contentParts, index, messageKey);
            return (
              <LazyBoundary
                key={identity}
                load={loadUIBlock}
                componentProps={{ instanceKey: identity, block: part.uiBlock }}
                surface={{ id: 'ui-block', label: 'interactive content' }}
                pending={<SkeletonBlock label="Loading interactive content" />}
                shareAcrossMounts
              />
            );
          }
          if (part.type === 'input-request' && part.inputRequestRecord) {
            return (
              <InputRequestRecordRow
                key={index}
                record={part.inputRequestRecord}
              />
            );
          }
          return null;
        })}
      </>
    );
  }

  return null;
}

const noChildToolCalls = new Set<string>();

export function StandaloneTranscriptChild({
  child,
  rowId,
  chatFontSize,
}: {
  child: TranscriptChild;
  rowId: string;
  chatFontSize: number;
}) {
  return (
    <TranscriptParts
      transcript={{
        blocks: [{ type: 'subagent', key: rowId, child }],
        browserScope: null,
        cardCallIds: noChildToolCalls,
        shouldFold: false,
      }}
      contentParts={[]}
      messageKey={rowId}
      chatFontSize={chatFontSize}
      showReasoning={false}
      hasAnswerText={false}
    />
  );
}

function MessageContentComponent({
  sessionId,
  callerAccess,
  contentParts,
  messageKey = 'message',
  pagedHistoryRowKey,
  textContent,
  chatFontSize,
  showReasoning = true,
  isStreamingMessage,
  foldWork = false,
  onToolApproval,
  appTools,
}: MessageContentProps & { appTools: ReadonlySet<string> }) {
  const parts = useMemo<MessageContentPart[]>(
    () =>
      contentParts?.length
        ? contentParts
        : textContent
          ? [{ type: 'text', content: textContent }]
          : [],
    [contentParts, textContent],
  );
  const transcript = useTranscriptParts(
    parts,
    appTools,
    showReasoning,
    foldWork,
  );
  const currentMessageProjection = useMemo(
    () => <div>{textContent}</div>,
    [textContent],
  );
  const approvalsHeld = useContext(ApprovalsHeldContext);
  const renderToolCall: PartRenderer = (part, index) =>
    renderTranscriptToolCall(part, index, {
      sessionId,
      showDetails: true,
      // #2316: a durably bound request can be answered from any row. An
      // unbound request must still be on the live row.
      onApprove:
        !approvalsHeld &&
        part.needsApproval &&
        (isStreamingMessage || part.approvalEventId)
          ? (action) =>
              onToolApproval?.(part, action) ??
              Promise.reject(new Error('This chat cannot answer requests.'))
          : undefined,
    });

  if (
    contentParts?.length ||
    transcript.blocks.some((block) => block.type === 'subagent')
  ) {
    return (
      <TranscriptParts
        transcript={transcript}
        contentParts={parts}
        messageKey={messageKey}
        pagedHistoryRowKey={pagedHistoryRowKey}
        callerAccess={callerAccess}
        chatFontSize={chatFontSize}
        showReasoning={showReasoning}
        isStreamingMessage={isStreamingMessage}
        hasAnswerText={
          Boolean(textContent.trim()) ||
          transcriptTextState(parts).hasAnswerText
        }
        renderToolCall={renderToolCall}
      />
    );
  }

  if (!textContent) return null;

  return (
    <LazyMarkdown loadingProjection={currentMessageProjection}>
      {textContent}
    </LazyMarkdown>
  );
}

function areMessageContentPropsEqual(
  previous: Readonly<MessageContentProps>,
  next: Readonly<MessageContentProps>,
) {
  // A plain message does not consume any of the tool/reasoning controls or
  // approval callback.  Keep its current rendered Markdown projection stable
  // while parent chat state changes (such as composer input) refresh those
  // unrelated values.
  if (!previous.contentParts?.length && !next.contentParts?.length) {
    return previous.textContent === next.textContent;
  }
  return (
    previous.sessionId === next.sessionId &&
    previous.contentParts === next.contentParts &&
    previous.textContent === next.textContent &&
    previous.chatFontSize === next.chatFontSize &&
    previous.showReasoning === next.showReasoning &&
    previous.isStreamingMessage === next.isStreamingMessage &&
    previous.foldWork === next.foldWork &&
    previous.pagedHistoryRowKey === next.pagedHistoryRowKey &&
    previous.onToolApproval === next.onToolApproval &&
    // By value: an open read that lands later must refresh a reloaded error
    // part's hint, but a new object with the same answer must not re-render.
    previous.callerAccess?.continue === next.callerAccess?.continue &&
    previous.callerAccess?.startChat === next.callerAccess?.startChat
  );
}

export const MessageContent = memo(function MessageContentWithApps(
  props: MessageContentProps,
) {
  return (
    <TranscriptAppTools calls={props.contentParts ?? []}>
      {(appTools) => <MessageContentComponent {...props} appTools={appTools} />}
    </TranscriptAppTools>
  );
}, areMessageContentPropsEqual);

/**
 * #3390: the renderer for a `decision` body — an approval's choices. It reads
 * the options' effect and scope, never a source. Answering one is a grant,
 * so it hands the choice to the approval's own authority path
 * (`onApprove`'s `once` / `trust` / `trust-server` / `trust-rule` /
 * `trust-all` / `deny`).
 */
type ApprovalAction =
  | 'once'
  | 'trust'
  | 'trust-server'
  | 'trust-rule'
  | 'trust-all'
  | 'deny';

function approvalActionForOption(
  option: InputRequestDecisionOption,
): ApprovalAction {
  if (option.effect === 'deny') return 'deny';
  return option.scope === 'session'
    ? option.sessionGrantScope === 'server'
      ? 'trust-server'
      : option.sessionGrantScope === 'rule'
        ? 'trust-rule'
        : option.sessionGrantScope === 'all'
          ? 'trust-all'
          : 'trust'
    : 'once';
}

/** Desktop: keep the one-call decision visible and the session grants in the menu. */
export function DecisionButtons({
  body,
  busy,
  inFlight = false,
  chosen,
  onChoose,
}: {
  body: InputRequestDecisionBody;
  busy: boolean;
  inFlight?: boolean;
  chosen?: ApprovalAction;
  onChoose: (action: ApprovalAction) => void;
}) {
  useDecisionSurface('tool-approval-decision');
  return (
    <DecisionActionRow
      body={body}
      busy={busy}
      inFlight={inFlight}
      chosen={chosen}
      onChoose={onChoose}
    />
  );
}

/**
 * The approval's actions (chat-14), on the inline card and pinned in the
 * request sheet (#3331): Deny is the secondary action, Allow once the primary,
 * and every session grant the request offered sits in one menu named
 * "Allow for this session" (`approvalDecisionLayout`).
 */
export function DecisionActionRow({
  body,
  busy,
  inFlight,
  chosen,
  onChoose,
  allowBlockedReason,
}: {
  body: InputRequestDecisionBody;
  busy: boolean;
  inFlight: boolean;
  chosen?: ApprovalAction;
  /** Why no allow, once or for the session, can be sent yet. */
  allowBlockedReason?: string;
  onChoose: (action: ApprovalAction) => void;
}) {
  useDecisionSurface('tool-approval-decision');
  const { once, deny, sessionGrants } = approvalDecisionLayout(body);
  return (
    <ActionRow
      className="approval-decision-row"
      overflowLabel={APPROVAL_SESSION_GRANTS_MENU_LABEL}
      secondary={
        deny ? (
          <Button
            variant="danger"
            disabled={busy}
            pending={inFlight && chosen === 'deny'}
            pendingLabel="Denying…"
            onClick={() => onChoose('deny')}
          >
            {deny.label}
          </Button>
        ) : undefined
      }
      primary={
        once ? (
          <Button
            variant="primary"
            disabled={busy || !!allowBlockedReason}
            // A session grant is an allow too; its overflow item cannot show
            // progress, so the primary allow carries it.
            pending={inFlight && chosen !== 'deny'}
            pendingLabel="Allowing…"
            onClick={() => onChoose('once')}
          >
            {once.label}
          </Button>
        ) : undefined
      }
      overflow={sessionGrants.map((option) => ({
        key: option.id,
        label: option.label,
        disabled: busy || !!allowBlockedReason,
        disabledReason: allowBlockedReason,
        onSelect: () => onChoose(approvalActionForOption(option)),
      }))}
    />
  );
}
