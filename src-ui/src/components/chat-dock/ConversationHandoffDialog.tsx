import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import { readPendingHandoffIntent } from '../../hooks/pendingHandoffIntent';
import type { PreparedOutgoingText } from '../../hooks/useChatInput';
import {
  type AcceptedConversationHandoff,
  useConversationHandoffRun,
} from '../../hooks/useConversationHandoffRun';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { FileAttachment } from '../../types';
import type { DraftQuote } from '../../utils/answer-quotes';
import {
  sanitizeRuntimeOptionsForModel,
  updateModelRuntimeOption,
} from '../../utils/modelCapabilities';
import { Button } from '../Button';
import {
  ACCOUNT_ADMIN_ONLY,
  ACCOUNT_UNBOUND,
  allowanceLeftText,
  tightestWindow,
  useChatAccountUsage,
} from '../conversation-stats/ChatUsageAccount';
import { DisclosureToggle } from '../DisclosureToggle';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../ResponsiveDialogSurface';
import { Empty } from '../state';
import {
  AgentChoiceList,
  ModelChoiceField,
  settledModelId,
  useChatReadyAgentChoice,
} from './AgentModelChoice';
import {
  type ContinuedOnStation,
  ConversationStationChoice,
  ConversationStationHandoff,
  readPendingStationHandoff,
} from './ConversationStationHandoff';

interface ConversationHandoffDialogProps {
  agentPreset?: string;
  modelPreset?: string;
  apiBase: string;
  conversationId: string;
  sessionId: string;
  currentAgentId: string;
  executionPreset?: { executionAgentId?: string; modelId?: string };
  projectSlug?: string;
  agents: AgentData[];
  projects: ProjectMetadata[];
  initialMessage: string;
  attachments: FileAttachment[];
  blockedReason?: string;
  /**
   * The composer's send preparation (mentions, quotes, size and Station
   * checks). The dialog's own Continue runs it so a typed draft leaves the
   * same way an ordinary send would.
   */
  prepareDraft?: () => Promise<
    PreparedOutgoingText | { refused: string } | null
  >;
  /**
   * The client turn id this chat is busy with, if any. A busy chat refuses a
   * new handoff; only this request's own dispatch (`handoff:<key>`) does not.
   */
  busyTurnId?: string;
  /** The composer's quotes, which are part of its draft. */
  draftQuotes?: readonly DraftQuote[];
  onAccepted: (result: AcceptedConversationHandoff) => void;
  /**
   * Offer paired Stations as well: the chat's history moves to a new chat
   * there, which the dock opens and sends the first turn to.
   */
  onContinuedOnStation?: (result: ContinuedOnStation) => void;
  onDispatchStarted: (input: { message: string; clientTurnId: string }) => void;
  onDefiniteFailure: (
    clientTurnId: string,
    error: unknown,
    targetAgent: string,
    withMessage: boolean,
  ) => void;
  onStage?: (
    agent: AgentData,
    executionAgent?: AgentData,
    modelId?: string,
    resetEngine?: boolean,
  ) => void;
  onClose: () => void;
  returnFocusTarget?: HTMLTextAreaElement;
}

export {
  ENGINE_SWITCH_CATCH_UP_MESSAGE,
  HANDOFF_CATCH_UP_MESSAGE,
  handoffStatusFeedback,
} from '../../hooks/useConversationHandoffRun';

const NO_QUOTES: readonly DraftQuote[] = [];

/**
 * What a handoff keeps and resets, in plain words. Each sentence covers its
 * contract field list (`CONVERSATION_HANDOFF_CARRIED_FIELDS` and
 * `..._RESET_FIELDS`); a test pins those lists so a change there revisits
 * these.
 */
export const HANDOFF_KEEPS_SUMMARY =
  'Recent messages, the workspace, and the agent and model you chose.';
export const HANDOFF_STARTS_FRESH_SUMMARY =
  "The previous engine's own session and tools, approvals given in this chat, its task links, and anything queued or running.";

/**
 * The selected target's account limits. Drawn only with Chat workspace on, so
 * the preview-off dialog reads no authority or account usage; the read is for
 * the chosen target alone, once it is chosen (lane O, O-SQ1 item 5). Before
 * a target is chosen the section is not drawn at all.
 */
function HandoffAccountLimits({
  connectionId,
  profileRef,
}: {
  connectionId?: string;
  profileRef?: string | null;
}) {
  const account = useChatAccountUsage(connectionId, profileRef);
  const limit = tightestWindow(account.windows);
  return (
    <section aria-label="Account limits">
      <h3>Account</h3>
      {account.status === 'error' ? (
        <p>
          Couldn’t read account limits.{' '}
          <Button variant="ghost" tone="link" onClick={account.retry}>
            Retry
          </Button>
        </p>
      ) : (
        <p>
          {account.status === 'unbound'
            ? ACCOUNT_UNBOUND
            : account.status === 'restricted'
              ? ACCOUNT_ADMIN_ONLY
              : account.status === 'loading'
                ? 'Reading account limits…'
                : [account.planLabel, limit && allowanceLeftText(limit)]
                    .filter(Boolean)
                    .join(' · ') || 'Account limits not reported'}
        </p>
      )}
    </section>
  );
}

export function ConversationHandoffDialog({
  apiBase,
  conversationId,
  sessionId,
  currentAgentId,
  agentPreset,
  modelPreset,
  executionPreset,
  projectSlug,
  agents,
  projects,
  initialMessage,
  attachments,
  blockedReason,
  prepareDraft,
  draftQuotes = NO_QUOTES,
  busyTurnId,
  onAccepted,
  onContinuedOnStation,
  onDispatchStarted,
  onDefiniteFailure,
  onStage,
  onClose,
  returnFocusTarget,
}: ConversationHandoffDialogProps) {
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const chatDetails = useSurfaceVisibilityFlags().has('chat-workspace');
  const restoredIntent = useRef(
    readPendingHandoffIntent(apiBase, conversationId),
  ).current;
  const restoredStation = useRef(
    onContinuedOnStation
      ? readPendingStationHandoff(apiBase, conversationId)
      : null,
  ).current;
  const [where, setWhere] = useState(
    restoredStation?.environmentId ?? 'current',
  );
  const stationOffered = Boolean(
    onContinuedOnStation && !executionPreset && !restoredIntent,
  );
  const currentAgent = agents.find((agent) => agent.slug === currentAgentId);
  // With another Station chosen the chat moves there, it does not switch Agent.
  const basicDialogTitle =
    stationOffered && where !== 'current'
      ? 'Continue elsewhere'
      : executionPreset && !chatWorkspace
        ? 'Switch engine'
        : 'Switch agent';
  const { selection, chatReady } = useChatReadyAgentChoice({
    agents,
    projects,
    projectSlug,
  });
  const candidates = useMemo(
    () =>
      chatReady.filter((agent) =>
        agentPreset
          ? agent.slug === agentPreset
          : executionPreset
            ? agent.slug === currentAgentId
            : Boolean(onStage) || agent.slug !== currentAgentId,
      ),
    [agentPreset, chatReady, currentAgentId, executionPreset, onStage],
  );
  const [targetId, setTargetId] = useState<string | undefined>(
    restoredIntent?.targetId ??
      agentPreset ??
      (executionPreset ? currentAgentId : undefined),
  );
  const target = agents.find((candidate) => candidate.slug === targetId);
  const executionAgentId = restoredIntent
    ? restoredIntent.executionAgentId
    : executionPreset?.executionAgentId;
  const executionTarget = executionAgentId
    ? agents.find((agent) => agent.slug === executionAgentId)
    : target;
  const targetName = target?.name ?? `deleted Agent “${targetId}”`;
  // Only models this client can start are offered; a catalog entry marked
  // unavailable is not a choice here. A restored request is the exception:
  // its retry resends the retained request unchanged under the same
  // idempotency key (Station answers an accepted one with its receipt), so
  // its own model stays listed even if the catalog now marks it unavailable.
  const targetModels = executionTarget
    ? selection
        .modelsForAgent(executionTarget)
        .filter(
          (model) =>
            model.available !== false || model.id === restoredIntent?.modelId,
        )
    : [];
  const defaultModel = executionTarget
    ? selection.defaultEffectiveModelForAgent(executionTarget).id
    : undefined;
  const [modelId, setModelId] = useState<string | undefined>(
    restoredIntent?.modelId ?? executionPreset?.modelId ?? modelPreset,
  );
  const [modelOptions, setModelOptions] = useState<Record<string, unknown>>(
    restoredIntent?.modelOptions ?? {},
  );
  const [disclosureOpen, setDisclosureOpen] = useState(chatWorkspace);
  const engineLabel =
    executionTarget?.engineDisplayName ??
    (executionAgentId ? executionTarget?.name : undefined);
  const {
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
  } = useConversationHandoffRun({
    apiBase,
    conversationId,
    sessionId,
    projectSlug,
    initialMessage,
    draftQuotes,
    prepareDraft,
    hasAttachments: attachments.length > 0,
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
  });
  const fieldId = useId();
  const preconditionId = `${fieldId}-precondition`;
  const disclosureId = `${fieldId}-carries`;

  const inheritsAgentDefaults = Boolean(
    executionPreset &&
      !executionPreset.executionAgentId &&
      !executionPreset.modelId,
  );
  const modelsUnknown =
    selection.modelsLoading ||
    (executionTarget !== undefined &&
      targetModels.length === 0 &&
      selection.stillAnsweringFor(executionTarget).length > 0);
  useEffect(() => {
    if (mutationLocked || inheritsAgentDefaults) return;
    // A list that isn't there yet says nothing about the model already chosen.
    if (modelsUnknown) return;
    if (!target) {
      setModelId(undefined);
      return;
    }
    setModelId((current) =>
      settledModelId(current, targetModels, defaultModel),
    );
  }, [
    defaultModel,
    inheritsAgentDefaults,
    modelsUnknown,
    mutationLocked,
    target,
    targetModels,
  ]);

  const dialogTitle =
    chatDetails && where === 'current' && targetId && targetName
      ? `Switch this chat to ${targetName}?`
      : basicDialogTitle;
  const showConfirmation =
    where === 'current' &&
    (targetId || (chatWorkspace && candidates.length > 0));
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      ariaLabel={dialogTitle}
      returnFocusTarget={returnFocusTarget}
      panelClassName="conversation-handoff-dialog"
      overlayClassName="conversation-handoff-dialog__overlay"
      onClose={closeLocked ? () => {} : onClose}
    >
      <div className="conversation-handoff-dialog__header">
        <h3>{dialogTitle}</h3>
        <ResponsiveDialogCloseButton
          label={
            executionPreset ? 'Cancel engine change' : 'Cancel agent handoff'
          }
          onClick={onClose}
          disabled={closeLocked}
        />
      </div>

      {stationOffered && (
        <ConversationStationChoice
          apiBase={apiBase}
          value={where}
          disabled={mutationLocked}
          onChange={setWhere}
        />
      )}

      {stationOffered && where !== 'current' && onContinuedOnStation ? (
        currentAgent ? (
          <ConversationStationHandoff
            key={where}
            apiBase={apiBase}
            conversationId={conversationId}
            agent={currentAgent}
            environmentId={where}
            sourceProject={projects.find(
              (project) => project.slug === projectSlug,
            )}
            message={message}
            draft={composerHasDraft}
            composerText={initialMessage}
            composerQuotes={draftQuotes}
            prepareDraft={retained ? undefined : prepareDraft}
            catchUpMessage={catchUpMessage}
            blockedReason={
              blockedReason ??
              (attachments.length > 0
                ? 'Send or remove attachments before continuing on another Station.'
                : undefined)
            }
            restored={restoredStation}
            onContinued={onContinuedOnStation}
          />
        ) : (
          <Empty
            variant="compact"
            label="Agent unavailable"
            description="This chat's Agent isn't on this Station anymore."
          />
        )
      ) : executionPreset ? (
        <p className="conversation-handoff-dialog__summary">
          Keep the {targetName} agent and run this chat on{' '}
          {engineLabel ?? 'its default engine'}.
        </p>
      ) : candidates.length === 0 ? (
        <Empty
          variant="compact"
          label="Nothing available"
          description="Connect another agent in this chat's environment to continue."
        />
      ) : (
        <AgentChoiceList
          candidates={candidates}
          value={targetId}
          disabled={mutationLocked}
          onChange={(candidate) => {
            setTargetId(candidate.slug);
            setModelOptions({});
          }}
        />
      )}

      {showConfirmation && (
        <div className="conversation-handoff-dialog__confirmation">
          {targetId && (!onStage || retained) && targetModels.length > 0 && (
            <ModelChoiceField
              models={targetModels}
              loading={selection.modelsLoading}
              modelConnections={selection.modelConnections ?? []}
              modelId={modelId}
              modelOptions={modelOptions}
              defaultModel={defaultModel ?? undefined}
              disabled={mutationLocked}
              onSelect={(model) => {
                setModelId(model.id);
                setModelOptions((current) =>
                  sanitizeRuntimeOptionsForModel(model, current),
                );
              }}
              onReset={() => {
                setModelId(undefined);
                setModelOptions({});
              }}
              onRuntimeOptionChange={(key, value) =>
                setModelOptions((current) =>
                  updateModelRuntimeOption(current, key, value),
                )
              }
            />
          )}
          <div className="conversation-handoff-dialog__note">
            <span>
              {onStage && !retained
                ? 'Send starts a fresh Session with recent conversation text.'
                : displacesDraft
                  ? 'Retries the earlier request. Your new draft stays in the composer.'
                  : retained
                    ? 'Retries the earlier request.'
                    : composerHasDraft
                      ? 'Your draft is sent as the first message.'
                      : 'Starts with a short catch-up turn.'}
            </span>
            {!chatDetails && (
              <DisclosureToggle
                expanded={disclosureOpen}
                onToggle={() => setDisclosureOpen((open) => !open)}
                controls={disclosureId}
              >
                Details
              </DisclosureToggle>
            )}
          </div>
          {chatDetails && (
            <>
              {where === 'current' && targetId && (
                <HandoffAccountLimits
                  connectionId={executionTarget?.execution?.agentConnectionId}
                  profileRef={executionTarget?.execution?.credentialProfileRef}
                />
              )}
              <div className="page-columns">
                <section>
                  <h3>Carries over</h3>
                  <ul>
                    <li>Recent messages (up to about 8K tokens)</li>
                    <li>The folder</li>
                    <li>The agent and model you chose</li>
                    <li>The whole chat on screen</li>
                  </ul>
                </section>
                <section>
                  <h3>Starts fresh</h3>
                  <ul>
                    <li>
                      Approvals given to{' '}
                      {currentAgent?.name ?? 'the current agent'}
                    </li>
                    <li>Tool-server setup</li>
                    <li>Queued messages</li>
                    <li>The previous engine’s memory of older messages</li>
                  </ul>
                </section>
              </div>
              <p>Usage is shown per engine.</p>
            </>
          )}
          {!chatDetails && disclosureOpen && (
            <dl
              id={disclosureId}
              className="conversation-handoff-dialog__disclosure"
            >
              {(!onStage || retained) && (
                <>
                  <dt>First message</dt>
                  <dd>
                    {retained || !composerHasDraft
                      ? message
                      : 'Your draft from the composer'}
                  </dd>
                </>
              )}
              <dt>Keeps</dt>
              <dd>
                {onStage && !retained
                  ? 'Recent authorized text, the workspace, and the selected Agent and model.'
                  : HANDOFF_KEEPS_SUMMARY}
              </dd>
              <dt>Starts fresh</dt>
              <dd>{HANDOFF_STARTS_FRESH_SUMMARY}</dd>
            </dl>
          )}
          {preconditionReason && (
            <p
              id={preconditionId}
              role="status"
              className="conversation-handoff-dialog__precondition"
            >
              {preconditionReason}
            </p>
          )}
          {feedback && (
            <div role="alert" className="conversation-handoff-dialog__feedback">
              {feedback}
            </div>
          )}
          {/* The shared action row owns phone wrapping, tap targets and the
              safe area; this class keeps only the desktop alignment. */}
          {targetId && (
            <ResponsiveSurfaceActions className="conversation-handoff-dialog__actions">
              {state === 'indeterminate' && handoffReconcile.exhausted && (
                <Button onClick={() => void observe()}>Check status</Button>
              )}
              <Button
                variant="primary"
                disabled={primaryDisabled}
                aria-describedby={
                  preconditionReason ? preconditionId : undefined
                }
                onClick={() => void runHandoff()}
              >
                {onStage && !retained
                  ? targetId === currentAgentId && !executionPreset
                    ? 'Keep this Agent'
                    : `Use ${chatWorkspace && executionPreset ? (engineLabel ?? 'default engine') : targetName} on Send`
                  : state === 'pending'
                    ? executionPreset
                      ? 'Switching…'
                      : 'Continuing…'
                    : state === 'indeterminate'
                      ? 'Retry safely'
                      : executionPreset
                        ? `Switch to ${engineLabel ?? 'default engine'}`
                        : chatDetails
                          ? `Switch to ${targetName}`
                          : `Continue with ${targetName}`}
              </Button>
            </ResponsiveSurfaceActions>
          )}
        </div>
      )}
    </ResponsiveDialogSurface>
  );
}
