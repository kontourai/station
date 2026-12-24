import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { type Dispatch, type SetStateAction, useState } from 'react';
import type { AgentPageTab } from '../../app-shell/agent-routes';
import {
  type AgentFixRoute,
  agentFixRoute,
} from '../../components/AgentReadinessCell';
import { agentRunnability } from '../../components/agent-runnability';
import { Button } from '../../components/Button';
import { InfoGlyph, LockGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { ErrorState } from '../../components/state/ErrorState';
import { WriteOutcome } from '../../components/WriteOutcome';
import type { AgentData } from '../../contexts/AgentsContext';
import type { WriteState } from '../../hooks/useConfirmedWrite';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { NavigationView, Tool } from '../../types';
import { AgentAddModal } from '../AgentAddModal';
import { AgentEditorForm, type AgentFormData } from '../AgentEditorForm';
import type { EngineKind } from './AgentEditorEngineSelection';
import {
  AgentEditorLoadFailureState,
  AgentEditorLoadingState,
  AgentEditorNotFoundState,
  AgentEditorNotSetUpState,
} from './AgentEditorStateViews';
import { AgentOverview } from './AgentOverview';
import { AgentPage } from './AgentPage';

interface AgentsViewEditorPaneProps {
  tab?: AgentPageTab;
  isLoading: boolean;
  notFound: boolean;
  loadError: string | null;
  error: string | null;
  onDuplicate: (agent: AgentData) => void;
  onFixAgent: (agent: AgentData, route: AgentFixRoute) => void;
  engineKind: EngineKind;
  createdNotice: string | null;
  onChat: () => void;
  selectedSlug: string | null;
  selectedAgent?: AgentData;
  isAcpManaged: boolean;
  isPlugin: boolean;
  locked: boolean;
  isLocked: boolean;
  dirty: boolean;
  unsavedCount: number;
  saveState: WriteState;
  onCheckSave: () => void;
  onDiscard: () => void;
  isSaving: boolean;
  validationErrors: Record<string, string>;
  availableTools: Tool[];
  availableSkills: any[];
  integrationTools: Record<string, Tool[]>;
  appConfig: any;
  draftInstructions: () => void;
  isEnriching: boolean;
  onNavigate: (view: NavigationView) => void;
  onDeselect: () => void;
  onRetryLoad: () => void;
  onDelete: () => void;
  onSave: () => void;
  onUnlockPlugin: () => void;
  form: AgentFormData;
  setForm: Dispatch<SetStateAction<AgentFormData>>;
  /** Shared with the New Chat picker and Home's card — see `agent-runnability`. */
  readinessAgent?: AgentData;
  readinessIssue?: { title: string; retry: () => void };
  /** A registry engine identity with no Agent file behind it yet. */
  selectedIsUnmaterializedEngine: boolean;
  onEnable: () => void;
  enableInFlight: boolean;
  onConfigureConnection: () => void;
  /** Its tools read is still retrying a "this Agent is activating" refusal. */
  toolsActivating: boolean;
  /** Activation never arrived inside the retry window. */
  toolsActivationTimedOut: boolean;
  /** The runtime gave up activating this Agent, and why. */
  activationFailure?: { reason: string; at: string };
  onRetryActivation: () => void;
}

export function AgentsViewEditorPane({
  tab,
  isLoading,
  notFound,
  loadError,
  error,
  onDuplicate,
  onFixAgent,
  engineKind,
  createdNotice,
  onChat,
  selectedSlug,
  selectedAgent,
  isAcpManaged,
  isPlugin,
  locked,
  isLocked,
  dirty,
  unsavedCount,
  saveState,
  onCheckSave,
  onDiscard,
  isSaving,
  validationErrors,
  availableTools,
  availableSkills,
  integrationTools,
  appConfig,
  draftInstructions,
  isEnriching,
  onNavigate,
  onDeselect,
  onRetryLoad,
  onDelete,
  onSave,
  onUnlockPlugin,
  form,
  setForm,
  readinessAgent,
  readinessIssue,
  selectedIsUnmaterializedEngine,
  onEnable,
  enableInFlight,
  onConfigureConnection,
  toolsActivating,
  toolsActivationTimedOut,
  activationFailure,
  onRetryActivation,
}: AgentsViewEditorPaneProps) {
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [addingTools, setAddingTools] = useState(false);
  const [addModalType, setAddModalType] = useState<'skills' | null>(null);
  const { data: agentConnections = [] } = useEngineConnectionsQuery();
  // archive#4521: the mobile footer is the ONE save affordance on a
  // touch/narrow surface (DetailHeader's own sticky bar below), so the
  // header's row must not ALSO render one there — that produced two Save
  // rows on screen at once. Same breakpoint DetailHeader.css gates the
  // footer's visibility on (`MOBILE_MEDIA_QUERY` mirrors the CSS literal).
  const isMobile = useIsMobile();

  const validationMessages = Object.values(validationErrors);
  const selectedRunnability = readinessAgent
    ? agentRunnability(readinessAgent)
    : undefined;
  const notRunnable =
    selectedRunnability && !selectedRunnability.runnable
      ? selectedRunnability
      : undefined;
  const editorUnavailable =
    isLoading || notFound || !!loadError || selectedIsUnmaterializedEngine;
  // archive#4521 items 1/2: `agentFixRoute` reads the SAME server-derived
  // `unavailableFix.kind` the Agents list and New Chat picker's repair verb
  // come from. It is consulted for exactly ONE additional case below — a
  // Station-engine agent with no `agentConnectionId` to point "Configure in
  // Connections" at (`fixRoute === 'models'`) — not for every route that
  // table can name: `enable`/`edit`/`policy`/`none` still render no action
  // here in the (marginal) shapes that reach them, unchanged from before
  // this route was consulted at all. A materialization (`notRunnable.enable`)
  // or a specific bound connection already has its own precise remedy below
  // (`onEnable`/`onConfigureConnection`).
  const fixRoute = readinessAgent ? agentFixRoute(readinessAgent) : undefined;

  return (
    <>
      {selectedIsUnmaterializedEngine ? (
        <AgentEditorNotSetUpState
          name={selectedAgent?.name ?? selectedSlug ?? 'This engine'}
          reason={notRunnable?.reason ?? 'It has no agent definition yet.'}
          {...(notRunnable?.enable
            ? { actionLabel: 'Enable', onAction: onEnable }
            : selectedAgent?.execution?.agentConnectionId
              ? {
                  actionLabel: 'Configure in Customize',
                  onAction: onConfigureConnection,
                }
              : {})}
          actionPending={enableInFlight}
          error={error}
          onDeselect={onDeselect}
        />
      ) : isLoading ? (
        <AgentEditorLoadingState />
      ) : notFound ? (
        <AgentEditorNotFoundState
          selectedSlug={selectedSlug}
          onDeselect={onDeselect}
        />
      ) : loadError ? (
        <AgentEditorLoadFailureState
          selectedSlug={selectedSlug}
          error={loadError}
          onRetry={onRetryLoad}
          onDeselect={onDeselect}
        />
      ) : (
        <div className="agent-inline-editor">
          {error && (
            <div className="agent-editor__error-banner" role="alert">
              {error}
            </div>
          )}

          {readinessIssue && (
            <ErrorState
              variant="compact"
              title={readinessIssue.title}
              action={<Button onClick={readinessIssue.retry}>Retry</Button>}
            />
          )}
          {createdNotice && (
            <div className="editor__lock-banner editor__lock-banner--info">
              <span>
                <InfoGlyph /> {createdNotice}
              </span>
            </div>
          )}

          {/*
            AC5. A create returns as soon as its write is durable, so opening
            the new Agent immediately can outrun its activation. That is a
            WAIT, not a failure — say so, rather than showing an empty tool
            list that reads as "this Agent has no tools". If activation never
            lands, the second banner stops implying it still might.
*/}
          {toolsActivating && (
            <div className="editor__lock-banner editor__lock-banner--info">
              <span>
                <InfoGlyph /> Finishing setup — this agent’s tools are still
                becoming available.
              </span>
            </div>
          )}
          {/*
            Activation was tried and abandoned. "Hasn't finished activating"
            was true for a while and then became a lie — this says what
            actually failed and offers the one action that can change it.
*/}
          {activationFailure ? (
            <div className="agent-editor__error-banner" role="alert">
              <strong>This agent couldn’t be activated.</strong>{' '}
              {activationFailure.reason} Everything here is saved and editable.
              <div className="agent-editor__state-actions">
                <button
                  type="button"
                  className="editor-btn"
                  onClick={onRetryActivation}
                >
                  Retry
                </button>
              </div>
            </div>
          ) : (
            toolsActivationTimedOut && (
              <div className="agent-editor__error-banner" role="alert">
                This agent hasn’t finished activating, and couldn't load its
                tools. Everything else here is saved and editable.
                <div className="agent-editor__state-actions">
                  <button
                    type="button"
                    className="editor-btn"
                    onClick={onRetryActivation}
                  >
                    Retry
                  </button>
                </div>
              </div>
            )
          )}

          {validationMessages.length > 0 && (
            <div className="agent-editor__error-banner" role="alert">
              <strong>Fix these to save:</strong>
              <ul className="agent-editor__validation-summary">
                {validationMessages.map((msg) => (
                  <li key={msg}>{msg}</li>
                ))}
              </ul>
            </div>
          )}

          {isPlugin && locked && (
            <div className="editor__lock-banner">
              <span>
                <LockGlyph /> Managed by a plugin. Updates keep your engine,
                model and approvals, and replace other edits.
              </span>
              <button
                type="button"
                className="editor__lock-btn"
                onClick={onUnlockPlugin}
              >
                Unlock
              </button>
            </div>
          )}

          {isAcpManaged && (
            <div className="editor__lock-banner editor__lock-banner--info">
              <span>
                <InfoGlyph /> This agent is managed by its engine connection.
                Configuration is read-only.
              </span>
              {selectedAgent?.execution?.agentConnectionId && (
                <button
                  type="button"
                  className="editor__lock-btn"
                  onClick={onConfigureConnection}
                >
                  Configure in Customize
                </button>
              )}
            </div>
          )}

          {/*
            A persisted Agent that exists but cannot run right now. Its editor
            stays open — the user may well be here to fix it — but the state
            and its reason are stated, in the same words the New Chat picker
            and the list row use, with the one repair that addresses a
            connection-level cause.
*/}
          {notRunnable && (
            <div className="editor__lock-banner editor__lock-banner--info">
              <span>
                <InfoGlyph /> Not set up: {notRunnable.reason}
              </span>
              {notRunnable.enable ? (
                <button
                  type="button"
                  className="editor__lock-btn"
                  onClick={onEnable}
                  disabled={enableInFlight}
                >
                  {enableInFlight ? 'Setting up…' : 'Enable'}
                </button>
              ) : selectedAgent?.execution?.agentConnectionId ? (
                <button
                  type="button"
                  className="editor__lock-btn"
                  onClick={onConfigureConnection}
                >
                  Configure in Customize
                </button>
              ) : (
                // archive#4521 items 1/2: Station's own engine has no
                // `agentConnectionId` to point Connections at — this is the
                // "no enabled LLM provider connection is configured" case,
                // and the branch above rendered NOTHING for it (a reason
                // with no route). `fixRoute` reads the SAME server-derived
                // `unavailableFix.kind` the list row and New Chat picker's
                // repair verb come from (`agentFixRoute`), so this button
                // and the Model section's own "Add model connection"
                // banner further down this same page (which this navigates
                // to) can never disagree about the remedy.
                fixRoute === 'models' &&
                selectedAgent && (
                  <button
                    type="button"
                    className="editor__lock-btn"
                    onClick={() => onFixAgent(selectedAgent, 'models')}
                  >
                    Add provider
                  </button>
                )
              )}
            </div>
          )}

          <div className="agent-inline-editor__body">
            {selectedAgent ? (
              <AgentPage
                agent={selectedAgent}
                readinessAgent={readinessAgent}
                form={form}
                setForm={setForm}
                tab={tab}
                locked={locked}
                dirty={dirty}
                outcome={
                  <WriteOutcome state={saveState} onCheck={onCheckSave} />
                }
                saveRefusal={
                  saveState.kind === 'refused' ? saveState.said : undefined
                }
                sectionAction={(active) =>
                  locked ? undefined : active === 'skills' ? (
                    <Button onClick={() => setAddModalType('skills')}>
                      Add skill
                    </Button>
                  ) : active === 'tools' &&
                    // #6067: Station tools a person removed can be added
                    // back on any engine, so the action is offered then too.
                    (form.tools.stationDefaults === false ||
                      ['claude', 'station'].includes(
                        resolveEngineCapabilityMatrix(
                          form.execution.agentConnectionId,
                          agentConnections.find(
                            (row) =>
                              row.id === form.execution.agentConnectionId,
                          ),
                        ).engineId,
                      )) ? (
                    <Button onClick={() => setAddingTools(true)}>
                      Add tool server
                    </Button>
                  ) : undefined
                }
                save={
                  !isAcpManaged && dirty ? (
                    <>
                      {!isMobile && <span>{unsavedCount} unsaved</span>}
                      <Button onClick={onDiscard} disabled={isSaving}>
                        Discard
                      </Button>
                      <Button
                        variant="primary"
                        className="agent-editor__save-btn"
                        disabled={
                          locked || isSaving || saveState.kind === 'unconfirmed'
                        }
                        onClick={onSave}
                      >
                        Save
                      </Button>
                    </>
                  ) : undefined
                }
                onChat={selectedRunnability?.runnable ? onChat : undefined}
                onDuplicate={
                  isAcpManaged ? undefined : () => onDuplicate(selectedAgent)
                }
                onDelete={
                  locked || selectedAgent.slug === 'station'
                    ? undefined
                    : () => setShowDeleteModal(true)
                }
              >
                {(active, tabs) =>
                  active === 'overview' ? (
                    <AgentOverview
                      agent={selectedAgent}
                      form={form}
                      skills={availableSkills}
                      tabs={tabs}
                    />
                  ) : (
                    <AgentEditorForm
                      tab={active}
                      pinnedSkillAdd={isMobile}
                      addingTools={addingTools}
                      onCloseToolAdd={() => setAddingTools(false)}
                      agent={selectedAgent}
                      form={form}
                      setForm={setForm}
                      engineKind={engineKind}
                      isCreating={false}
                      locked={locked}
                      isPlugin={isPlugin}
                      isLocked={isLocked}
                      validationErrors={validationErrors}
                      promptIsRequired={false}
                      availableTools={availableTools}
                      availableSkills={availableSkills}
                      integrationTools={integrationTools}
                      appConfig={appConfig}
                      draftInstructions={draftInstructions}
                      isEnriching={isEnriching}
                      onNavigate={onNavigate}
                      onOpenAddModal={(type) => setAddModalType(type)}
                      agentConnections={agentConnections}
                      authoredCommands={selectedAgent?.commands}
                    />
                  )
                }
              </AgentPage>
            ) : null}
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={!editorUnavailable && !locked && showDeleteModal}
        title="Delete agent"
        message={`Are you sure you want to delete "${form.name || selectedSlug}"? This cannot be undone. Your chats with it stay in your chat list, but what it remembers of them is deleted.`}
        confirmLabel="Delete"
        onConfirm={onDelete}
        onCancel={() => setShowDeleteModal(false)}
        variant="danger"
      />

      {!editorUnavailable && addModalType && (
        <AgentAddModal
          type={addModalType}
          availableSkills={availableSkills}
          form={form}
          setForm={setForm}
          onClose={() => setAddModalType(null)}
        />
      )}
    </>
  );
}
