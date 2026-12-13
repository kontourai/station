import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { ConversationHandoffEffectStatus } from '@kontourai/station-contracts/orchestration';
import {
  type ConversationHandoffReceipt,
  getConversationHandoffStatus,
  handoffExecutionMessage,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useRef, useState } from 'react';
import { conversationRefusalMessage } from '../components/chat-dock/conversationRefusalCopy';
import type { AgentData } from '../contexts/AgentsContext';
import {
  type DraftQuote,
  draftQuoteKeys,
  parseDraftQuote,
} from '../utils/answer-quotes';
import { userFacingErrorMessage } from '../utils/errorText';
import type { SelectableModel } from '../utils/modelCapabilities';
import { useBackgroundStatusReconciliation } from './useBackgroundStatusReconciliation';
import type { PreparedOutgoingText } from './useChatInput';

export interface AcceptedConversationHandoff {
  receipt: ConversationHandoffReceipt;
  target?: AgentData;
  targetId: string;
  connectionId?: string;
  message: string;
  /**
   * Whether the accepted request was the composer's current draft. A retried
   * earlier request leaves a newer draft in place.
   */
  clearsComposer: boolean;
  /** The quotes the sent message carried, to consume from the draft. */
  sentQuotes: readonly DraftQuote[];
}

/**
 * The handoff's first turn when the person continues without typing. The
 * route starts the target Session with a real provider turn (its receipt is
 * that turn's identity), so "Continue now" sends this visible, fixed request
 * through the same idempotent path a typed message takes. It asks the new
 * Agent to orient itself rather than to resume work nobody asked it to do.
 */
export const HANDOFF_CATCH_UP_MESSAGE =
  'You are taking over this conversation. Briefly summarize where things stand and what you would do next, then wait for my reply.';
/** The same request for an engine switch, where the Agent stays the same. */
export const ENGINE_SWITCH_CATCH_UP_MESSAGE =
  'This conversation now runs on a different engine. Briefly summarize where things stand and what you would do next, then wait for my reply.';

interface PendingHandoffIntent {
  idempotencyKey: string;
  targetId: string;
  connectionId?: string;
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  modelId?: string;
  modelOptions?: Record<string, unknown>;
  message: string;
  /**
   * The raw composer draft and quotes `message` was prepared from (mentions
   * expanded, quotes composed in), so a later draft is compared like for like.
   */
  draft?: string;
  quotes?: readonly DraftQuote[];
}

function pendingStorageKey(apiBase: string, conversationId: string): string {
  return `station.conversation-handoff.pending.v1:${encodeURIComponent(apiBase)}:${conversationId}`;
}

export function readPendingHandoffIntent(
  apiBase: string,
  conversationId: string,
): PendingHandoffIntent | null {
  try {
    const parsed = JSON.parse(
      sessionStorage.getItem(pendingStorageKey(apiBase, conversationId)) ??
        'null',
    ) as Partial<PendingHandoffIntent> | null;
    return parsed &&
      typeof parsed.idempotencyKey === 'string' &&
      typeof parsed.targetId === 'string' &&
      typeof parsed.message === 'string'
      ? {
          idempotencyKey: parsed.idempotencyKey,
          targetId: parsed.targetId,
          message: parsed.message,
          ...(typeof parsed.connectionId === 'string'
            ? { connectionId: parsed.connectionId }
            : {}),
          ...(typeof parsed.executionAgentId === 'string'
            ? { executionAgentId: parsed.executionAgentId }
            : {}),
          ...(typeof parsed.expectedDefinitionFingerprint === 'string'
            ? {
                expectedDefinitionFingerprint:
                  parsed.expectedDefinitionFingerprint,
              }
            : {}),
          ...(typeof parsed.modelId === 'string'
            ? { modelId: parsed.modelId }
            : {}),
          ...(parsed.modelOptions &&
          typeof parsed.modelOptions === 'object' &&
          !Array.isArray(parsed.modelOptions)
            ? { modelOptions: parsed.modelOptions }
            : {}),
          ...(typeof parsed.draft === 'string' ? { draft: parsed.draft } : {}),
          // Each quote is checked: an element that does not parse drops the
          // whole list, so a damaged record never consumes the wrong quote.
          ...(Array.isArray(parsed.quotes) &&
          parsed.quotes.every((quote) => parseDraftQuote(quote))
            ? { quotes: parsed.quotes as DraftQuote[] }
            : {}),
        }
      : null;
  } catch {
    return null;
  }
}

function clearPendingIntent(apiBase: string, conversationId: string): void {
  try {
    sessionStorage.removeItem(pendingStorageKey(apiBase, conversationId));
  } catch {
    // A cleanup refusal cannot overturn an accepted server receipt.
  }
}

/**
 * Did Station definitively refuse the handoff? Only a response Station itself
 * answered, and not an indeterminate one, clears the retained request. A
 * failure with no status never reached an answer, and a proxy's page (an
 * HTML 403 or 502) keeps its status but is not Station's answer (#2708).
 */
function isDefiniteHandoffFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { status, outcome, stationEnvelope } = error as {
    status?: unknown;
    outcome?: unknown;
    stationEnvelope?: unknown;
  };
  return (
    typeof status === 'number' &&
    outcome !== 'indeterminate' &&
    stationEnvelope !== false
  );
}

/** What an observed, not-yet-applied switch status means for the user. */
export function handoffStatusFeedback(
  status: ConversationHandoffEffectStatus,
): string {
  switch (status) {
    case 'reserved':
      return "The switch started but the new agent hasn't replied. Restore its setup, then retry.";
    case 'accepted':
    case 'completed':
      return 'The switch went through. Check status to open it.';
    case 'failed':
      return 'The switch failed. Your message is kept, so you can retry.';
    case 'indeterminate':
      return "Station couldn't confirm whether the switch ran. Check status before retrying.";
    default: {
      const unhandled: never = status;
      return unhandled;
    }
  }
}

const NO_QUOTES: readonly DraftQuote[] = [];

/**
 * Station's reason for a refused handoff, in words the person can act on
 * where Station says which refusal it is.
 */
function handoffRefusalFeedback(error: unknown): string {
  return conversationRefusalMessage(error);
}

interface ConversationHandoffRunInput {
  apiBase: string;
  conversationId: string;
  sessionId: string;
  projectSlug?: string;
  initialMessage: string;
  draftQuotes?: readonly DraftQuote[];
  prepareDraft?: () => Promise<
    PreparedOutgoingText | { refused: string } | null
  >;
  hasAttachments: boolean;
  busyTurnId?: string;
  blockedReason?: string;
  restoredIntent: PendingHandoffIntent | null;
  executionPreset?: { executionAgentId?: string; modelId?: string };
  executionAgentId?: string;
  targetId?: string;
  target?: AgentData;
  executionTarget?: AgentData;
  candidates: readonly AgentData[];
  targetModels: readonly SelectableModel[];
  targetName: string;
  engineLabel?: string;
  modelId?: string;
  modelOptions: Record<string, unknown>;
  onAccepted: (result: AcceptedConversationHandoff) => void;
  onDispatchStarted: (input: { message: string; clientTurnId: string }) => void;
  onDefiniteFailure: (clientTurnId: string) => void;
  onStage?: (
    agent: AgentData,
    executionAgent?: AgentData,
    modelId?: string,
    resetEngine?: boolean,
  ) => void;
  onClose: () => void;
}

export function useConversationHandoffRun({
  apiBase,
  conversationId,
  sessionId,
  projectSlug,
  initialMessage,
  draftQuotes = NO_QUOTES,
  prepareDraft,
  hasAttachments,
  busyTurnId,
  blockedReason,
  restoredIntent,
  executionPreset,
  executionAgentId,
  targetId,
  target,
  executionTarget,
  candidates,
  targetModels,
  targetName,
  engineLabel,
  modelId,
  modelOptions,
  onAccepted,
  onDispatchStarted,
  onDefiniteFailure,
  onStage,
  onClose,
}: ConversationHandoffRunInput) {
  const retainedIntent = useRef<PendingHandoffIntent | null>(restoredIntent);
  // No field edits this: the composer's draft is the first turn, and an empty draft means the catch-up request.
  // A retained uncertain request is retried exactly as it was sent; a newer
  // draft is not part of it and stays in the composer.
  const composerDraft = initialMessage.trim();
  const composerHasDraft = Boolean(composerDraft) || draftQuotes.length > 0;
  const catchUpMessage = executionPreset
    ? ENGINE_SWITCH_CATCH_UP_MESSAGE
    : HANDOFF_CATCH_UP_MESSAGE;
  // The request this dialog holds (restored after a reload, or made in this
  // open and left uncertain). Read each render: every change to it comes
  // with a state change.
  const retained = retainedIntent.current;
  // Like for like: the composer's raw draft and quotes against the raw draft
  // and quotes the retained request was prepared from (an older request
  // without them is compared by its sent text).
  const displacesDraft = Boolean(
    retained &&
      composerHasDraft &&
      (initialMessage.trim() !== (retained.draft ?? retained.message).trim() ||
        draftQuoteKeys(draftQuotes) !== draftQuoteKeys(retained.quotes ?? [])),
  );
  const message = retained?.message ?? (composerDraft || catchUpMessage);
  const sentQuotes = useRef<readonly DraftQuote[]>(
    restoredIntent?.quotes ?? NO_QUOTES,
  );
  const starting = useRef(false);
  const [state, setState] = useState<
    'idle' | 'pending' | 'indeterminate' | 'error'
  >(restoredIntent ? 'indeterminate' : 'idle');
  const [feedback, setFeedback] = useState<string | undefined>(
    restoredIntent
      ? "The last switch hasn't finished. Check its status before retrying."
      : undefined,
  );
  const idempotencyKey = useRef(
    restoredIntent?.idempotencyKey ?? randomCorrelationId(),
  );
  const mutationLocked = state === 'pending' || state === 'indeterminate';
  const closeLocked = state === 'pending';
  const retryEligible = Boolean(
    target &&
      executionTarget &&
      (!restoredIntent?.connectionId ||
        executionTarget.execution?.agentConnectionId ===
          restoredIntent.connectionId) &&
      (!modelId || targetModels.some((model) => model.id === modelId)),
  );

  const changeLabel = executionPreset
    ? 'switching engines'
    : 'continuing with another agent';
  // A precondition the caller must resolve outside this dialog. The submit is
  // disabled while one holds and the reason is shown beside it, so the form
  // never offers an action it would refuse. An uncertain request whose
  // retained target no longer resolves here cannot be retried as-is either;
  // say so rather than leave "Retry safely" greyed out without a reason.
  // An uncertain request is not a new turn: its own dispatch is what makes
  // the chat read busy, and a same-key retry only ever answers with that
  // request's receipt. A send the queue fence refused was never made, and a
  // chat busy with any other turn is guarded like any.
  // A retry resends the stored request as it was made: the chat being busy
  // with that very request, or holding attachments it never carried, does
  // not block it.
  const ownTurnBusy = Boolean(
    retained && busyTurnId === `handoff:${idempotencyKey.current}`,
  );
  const effectiveBlockedReason = ownTurnBusy ? undefined : blockedReason;
  const preconditionReason =
    (onStage && !retained ? undefined : effectiveBlockedReason) ??
    (!onStage && hasAttachments && !retained
      ? `Send or remove attachments before ${changeLabel}.`
      : state === 'indeterminate' && !retryEligible
        ? 'This request’s agent, engine or model isn’t available here. Restore that setup to retry.'
        : undefined);
  const runHandoff = async () => {
    if (!targetId || state === 'pending' || starting.current) return;
    if (onStage && !retainedIntent.current) {
      if (target && executionTarget && retryEligible) {
        onStage(
          target,
          executionAgentId ? executionTarget : undefined,
          executionPreset?.modelId,
          Boolean(executionPreset && !executionAgentId),
        );
        onClose();
      }
      return;
    }
    if (effectiveBlockedReason) {
      setState('error');
      setFeedback(effectiveBlockedReason);
      return;
    }
    if (hasAttachments && !retainedIntent.current) {
      setState('error');
      setFeedback(`Send or remove attachments before ${changeLabel}.`);
      return;
    }
    let firstMessage = message;
    let firstDraft = initialMessage;
    if (!retainedIntent.current) {
      // A new request names a target this client can still start: the
      // catalog can change while the picker is open.
      if (
        !target ||
        !executionTarget ||
        (!executionPreset &&
          !candidates.some((candidate) => candidate.slug === targetId)) ||
        (modelId && !targetModels.some((model) => model.id === modelId))
      ) {
        setState('error');
        setFeedback(
          `${executionPreset ? (engineLabel ?? 'That engine') : targetName} isn’t available anymore. Choose again.`,
        );
        return;
      }
      if (prepareDraft) {
        // Mentions can take a moment to read: show the request as going.
        starting.current = true;
        setState('pending');
        setFeedback(undefined);
        let prepared: Awaited<ReturnType<typeof prepareDraft>>;
        try {
          prepared = await prepareDraft();
        } catch {
          // Nothing was sent and the draft stays in the composer; the
          // dialog must not stay locked in "Continuing…".
          setState('error');
          setFeedback(
            "Your draft couldn't be prepared, so nothing was sent. Try again.",
          );
          return;
        } finally {
          starting.current = false;
        }
        if (!prepared || 'refused' in prepared) {
          setState('error');
          setFeedback(
            prepared
              ? prepared.refused
              : 'Your draft changed while it was being prepared. Try again.',
          );
          return;
        }
        firstMessage = prepared.text.trim() || catchUpMessage;
        firstDraft = prepared.draft;
        sentQuotes.current = prepared.quotes;
      }
    }
    const intent: PendingHandoffIntent = retainedIntent.current ?? {
      idempotencyKey: idempotencyKey.current,
      targetId,
      message: firstMessage,
      draft: firstDraft,
      ...(sentQuotes.current.length > 0 ? { quotes: sentQuotes.current } : {}),
      ...(executionAgentId
        ? {
            executionAgentId,
            expectedDefinitionFingerprint: target?.definitionFingerprint,
          }
        : {}),
      ...(executionTarget?.execution?.agentConnectionId
        ? { connectionId: executionTarget.execution.agentConnectionId }
        : {}),
      ...(modelId ? { modelId } : {}),
      ...(Object.keys(modelOptions).length > 0 ? { modelOptions } : {}),
    };
    try {
      sessionStorage.setItem(
        pendingStorageKey(apiBase, conversationId),
        JSON.stringify(intent),
      );
    } catch {
      setState('error');
      setFeedback(
        "This browser blocks session storage, so a retry isn't safe. Enable it and try again.",
      );
      return;
    }
    retainedIntent.current = intent;
    const clientTurnId = `handoff:${idempotencyKey.current}`;
    setState('pending');
    setFeedback(undefined);
    try {
      const { outboundDispatch } = await import('../lib/outboundQueue');
      const fenced = await outboundDispatch.fenceConversationHandoff(
        { conversationId, sessionId },
        async () => {
          onDispatchStarted({ message: intent.message, clientTurnId });
          const result = await handoffExecutionMessage(
            apiBase,
            conversationId,
            {
              idempotencyKey: idempotencyKey.current,
              target: {
                environment: { kind: 'current' },
                agent: intent.executionAgentId
                  ? {
                      kind: 'agent-execution-override',
                      agent: agentId(intent.targetId),
                      executionAgent: agentId(intent.executionAgentId),
                      ...(intent.expectedDefinitionFingerprint
                        ? {
                            expectedDefinitionFingerprint:
                              intent.expectedDefinitionFingerprint,
                          }
                        : {}),
                    }
                  : agentId(intent.targetId),
                ...(projectSlug
                  ? { workspace: { kind: 'project', projectSlug } as const }
                  : {}),
                ...(intent.modelId || intent.modelOptions
                  ? {
                      model: {
                        ...(intent.modelId ? { override: intent.modelId } : {}),
                        ...(intent.modelOptions
                          ? { options: intent.modelOptions }
                          : {}),
                      },
                    }
                  : {}),
              },
              message: intent.message,
              clientTurnId,
            },
          );
          clearPendingIntent(apiBase, conversationId);
          onAccepted({
            receipt: result.handoff,
            target,
            targetId,
            message: intent.message,
            clearsComposer: !displacesDraft,
            sentQuotes: sentQuotes.current,
          });
        },
      );
      if (fenced.status === 'blocked') {
        // Nothing was sent: no request is retained to retry or check.
        clearPendingIntent(apiBase, conversationId);
        retainedIntent.current = null;
        setState('error');
        setFeedback(
          `Send or discard this chat’s queued messages before ${changeLabel}.`,
        );
      }
    } catch (error) {
      if (!isDefiniteHandoffFailure(error)) {
        setState('indeterminate');
        setFeedback(
          "Station didn't confirm the switch. Retrying won't run it twice.",
        );
      } else {
        clearPendingIntent(apiBase, conversationId);
        retainedIntent.current = null;
        onDefiniteFailure(clientTurnId);
        setState('error');
        setFeedback(handoffRefusalFeedback(error));
      }
    }
  };

  const observe = async ({
    background = false,
  }: {
    background?: boolean;
  } = {}): Promise<'settled' | 'pending'> => {
    if (!background) {
      setState('pending');
      setFeedback(undefined);
    }
    try {
      const result = await getConversationHandoffStatus(
        apiBase,
        conversationId,
        idempotencyKey.current,
      );
      if (
        result.status === 'accepted' ||
        result.status === 'completed' ||
        (result.status === 'failed' && result.providerTurnId)
      ) {
        clearPendingIntent(apiBase, conversationId);
        onAccepted({
          target,
          targetId: result.marker.targetAgentId,
          message,
          clearsComposer: !displacesDraft,
          sentQuotes: sentQuotes.current,
          receipt: {
            predecessorSessionId: result.marker.predecessorSessionId,
            sessionId: result.marker.sessionId,
            currentSessionId: result.currentSessionId,
            outcome: 'existing',
            target: {
              agentId: agentId(result.marker.targetAgentId),
              ...(result.marker.targetExecutionAgentId
                ? {
                    executionAgentId: agentId(
                      result.marker.targetExecutionAgentId,
                    ),
                  }
                : {}),
              ...(result.marker.targetProvider
                ? { provider: result.marker.targetProvider }
                : {}),
              ...(result.marker.expectedDefinitionFingerprint
                ? {
                    expectedDefinitionFingerprint:
                      result.marker.expectedDefinitionFingerprint,
                  }
                : {}),
              engine: result.marker.targetConnectionId
                ? {
                    kind: 'connection',
                    connectionId: engineConnectionId(
                      result.marker.targetConnectionId,
                    ),
                  }
                : { kind: 'station' },
              ...(result.marker.targetModelId
                ? { modelId: result.marker.targetModelId }
                : {}),
            },
            carried: result.marker.carried,
            reset: result.marker.reset,
          },
        });
        return 'settled';
      }
      setState('indeterminate');
      setFeedback(handoffStatusFeedback(result.status));
      return result.status === 'reserved' || result.status === 'failed'
        ? 'settled'
        : 'pending';
    } catch (error) {
      setState('indeterminate');
      if (!background) {
        setFeedback(
          error instanceof Error
            ? userFacingErrorMessage(error)
            : String(error),
        );
      }
      return 'pending';
    }
  };

  const handoffReconcile = useBackgroundStatusReconciliation({
    active: state === 'indeterminate',
    resetKey: `${apiBase}:${conversationId}:${idempotencyKey.current}`,
    initialDelayMs: 1_500,
    intervalsMs: [2_500, 5_000],
    check: () => observe({ background: true }),
  });

  const primaryDisabled =
    state === 'pending' || !retryEligible || Boolean(preconditionReason);

  return {
    catchUpMessage,
    closeLocked,
    composerHasDraft,
    displacesDraft,
    feedback,
    handoffReconcile,
    message,
    mutationLocked,
    observe,
    preconditionReason,
    primaryDisabled,
    retained,
    runHandoff,
    state,
  };
}
