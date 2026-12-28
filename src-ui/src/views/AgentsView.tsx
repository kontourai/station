import { useDeleteAgentMutation } from '@kontourai/station-sdk';
import { GLOBAL_CONTEXT } from '../components/modals/new-chat-modal-utils';
import { type AgentData } from '../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { dispatchNewChatIntent } from '../lib/newChatIntent';
import type { NavigationView } from '../types';
import { AgentsListPage } from './agent-editor/AgentsListPage';
import { AgentsViewEditorPane } from './agent-editor/AgentsViewEditorPane';
import { NewAgentDialog } from './agent-editor/NewAgentDialog';
import { useAgentsViewModel } from './agent-editor/useAgentsViewModel';
import './editor-layout.css';
import './page-layout.css';

interface AgentsViewProps {
  agents: AgentData[];
  apiBase?: string;
  availableModels: Array<{ id: string; name: string }>;
  defaultModel?: string;
  onNavigate: (view: NavigationView) => void;
  route?: NavigationView;
}

export function AgentsView(props: AgentsViewProps) {
  const authority = useHostRequestAuthorityScope();
  return (
    <AgentsViewForStation
      key={JSON.stringify([
        authority?.apiBase ?? props.apiBase,
        authority?.authorityKey,
      ])}
      {...props}
      authority={authority}
    />
  );
}

function AgentsViewForStation({
  agents,
  onNavigate,
  route,
  authority,
}: AgentsViewProps & {
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
  const {
    DiscardModal,
    appConfig,
    availableSkills,
    availableTools,
    dirty,
    discardDraft,
    unsavedCount,
    saveState,
    checkSave,
    editorId,
    enableInFlight,
    draftInstructions,
    error,
    form,
    handleConfigureConnection,
    handleDelete,
    handleEnableSelected,
    handleDeselect,
    handleNew,
    handleRetryLoad,
    handleSave,
    integrationTools,
    isAcpManaged,
    isCreating,
    isEnriching,
    isLoading,
    isLocked,
    isPlugin,
    isSaving,
    loadError,
    locked,
    notFound,
    selectedAgent,
    selectedIsUnmaterializedEngine,
    readinessAgent,
    readinessIssue,
    toolsActivating,
    toolsActivationTimedOut,
    activationFailure,
    onRetryActivation,
    selectedSlug,
    setForm,
    setIsLocked,
    copySource,
    creationRunsOn,
    refreshInventory,
    refreshingInventory,
    handleBlank,
    handleCopyAgent,
    handleDuplicate,
    handleFixAgent,
    engineKind,
    createdNotice,
    validationErrors,
  } = useAgentsViewModel({ agents, onNavigate, route, authority });
  const { mutateAsync: deleteAgent } = useDeleteAgentMutation({
    requestScope: authority,
  });
  const chatWith = (
    agent: AgentData | undefined,
    slug: string | null | undefined,
  ) =>
    dispatchNewChatIntent({
      selection: {
        context: agent?.project || GLOBAL_CONTEXT,
        agentSlug: slug || undefined,
      },
    });

  return (
    <>
      {editorId && !isCreating ? (
        <AgentsViewEditorPane
          // The page no longer remounts per selection (#2992), so the pane's
          // own state — an open overflow menu or delete confirmation — is
          // scoped to the record here instead.
          key={editorId ?? 'none'}
          tab={route?.type === 'agent-edit' ? route.tab : undefined}
          isLoading={isLoading}
          notFound={notFound}
          loadError={loadError}
          error={error}
          onDuplicate={handleDuplicate}
          onFixAgent={handleFixAgent}
          engineKind={engineKind}
          createdNotice={createdNotice}
          onChat={() => chatWith(selectedAgent, selectedSlug)}
          selectedSlug={selectedSlug}
          selectedAgent={selectedAgent}
          isAcpManaged={isAcpManaged}
          isPlugin={isPlugin}
          locked={locked}
          isLocked={isLocked}
          dirty={dirty}
          unsavedCount={unsavedCount}
          saveState={saveState}
          onCheckSave={checkSave}
          onDiscard={discardDraft}
          isSaving={isSaving}
          validationErrors={validationErrors}
          availableTools={availableTools}
          availableSkills={availableSkills}
          integrationTools={integrationTools}
          appConfig={appConfig}
          draftInstructions={draftInstructions}
          isEnriching={isEnriching}
          onNavigate={onNavigate}
          onDeselect={handleDeselect}
          onRetryLoad={handleRetryLoad}
          onDelete={handleDelete}
          onSave={handleSave}
          onUnlockPlugin={() => setIsLocked(false)}
          form={form}
          setForm={setForm}
          readinessAgent={readinessAgent}
          readinessIssue={readinessIssue}
          selectedIsUnmaterializedEngine={selectedIsUnmaterializedEngine}
          onEnable={handleEnableSelected}
          enableInFlight={enableInFlight}
          onConfigureConnection={handleConfigureConnection}
          toolsActivating={toolsActivating}
          toolsActivationTimedOut={toolsActivationTimedOut}
          activationFailure={activationFailure}
          onRetryActivation={onRetryActivation}
        />
      ) : (
        <AgentsListPage
          agents={agents}
          onNew={handleNew}
          onCopy={handleDuplicate}
          onFix={handleFixAgent}
          onChat={(agent) => chatWith(agent, agent.slug)}
          onDelete={(agent) => deleteAgent(agent.slug)}
        />
      )}

      {isCreating && (
        <NewAgentDialog
          refreshInventory={refreshInventory}
          refreshingInventory={refreshingInventory}
          agents={agents}
          form={form}
          setForm={setForm}
          copySource={copySource}
          onCopy={handleCopyAgent}
          onBlank={handleBlank}
          onClose={handleDeselect}
          onCreate={handleSave}
          runsOn={creationRunsOn}
          error={error}
          saving={isSaving}
          engineKind={engineKind}
          appConfig={appConfig}
          draftInstructions={draftInstructions}
          isEnriching={isEnriching}
          validationErrors={validationErrors}
        />
      )}
      <DiscardModal />
    </>
  );
}
