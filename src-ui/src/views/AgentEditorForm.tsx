import { deriveAgentEditorTabs } from '@kontourai/station-contracts/agent-capability-profile';
import {
  type AuthoredCapabilityFlags,
  agentEngineValidationFindings,
} from '@kontourai/station-contracts/agent-validation';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import type { AgentPageTab } from '../app-shell/agent-routes';
import { PageRow } from '../components/PageRow';
import { PageSection } from '../components/PageSection';
import type { AgentData } from '../contexts/AgentsContext';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { runtimeCatalogVisibleModels } from '../utils/execution';
import { AgentDelegationDenialCatalog } from './agent-editor/AgentDelegationDenialCatalog';
import { AgentEditorApprovalDefault } from './agent-editor/AgentEditorApprovalDefault';
import { AgentEditorBasicTab } from './agent-editor/AgentEditorBasicTab';
import { AgentEditorCommandsTab } from './agent-editor/AgentEditorCommandsTab';
import { AgentEditorCredentialProfile } from './agent-editor/AgentEditorCredentialProfile';
import { AgentEditorDelegationApprovals } from './agent-editor/AgentEditorDelegationApprovals';
import { AgentEditorEngineSelection } from './agent-editor/AgentEditorEngineSelection';
import { AgentEditorIdentityFields } from './agent-editor/AgentEditorIdentityFields';
import {
  AgentEditorModelOptionsSection,
  deliversModelOptions,
} from './agent-editor/AgentEditorModelOptionsSection';
import { AgentEditorModelSection } from './agent-editor/AgentEditorModelSection';
import { AgentEditorProjectOwnership } from './agent-editor/AgentEditorProjectOwnership';
import { AgentEditorPromptTab } from './agent-editor/AgentEditorPromptTab';
import { AgentEditorSkillsTab } from './agent-editor/AgentEditorSkillsTab';
import { AgentEditorToolsTab } from './agent-editor/AgentEditorToolsTab';
import {
  AgentProjectAvailability,
  audienceWords,
} from './agent-editor/AgentOverview';
import { AgentRunsOnFields } from './agent-editor/AgentRunsOnFields';
import type { AgentEditorFormProps } from './agent-editor/types';
import './editor-layout.css';

export type { AgentFormData } from './agent-editor/types';

/**
 * DESIGN.md §3 — ONE scrolling page. The tabs are gone (§8): they hid the
 * engine question behind a tab strip while the answer decided what every
 * other tab could even contain.
 *
 * Section order is the dependency order (P1): Basics, Engine, one matrix-led
 * Model surface, then the agent-owned sections.
 */
export function AgentEditorForm(
  props: AgentEditorFormProps & {
    tab?: Exclude<AgentPageTab, 'overview'>;
    agent?: AgentData;
  },
) {
  const {
    form,
    availableTools,
    availableSkills,
    integrationTools,
    onNavigate,
    onOpenAddModal,
    authoredCommands,
    engineKind,
    onEngineKindChange,
    stationConnectionId,
  } = props;

  const { data: engineConnections = [] } = useEngineConnectionsQuery() as {
    data?: AgentConnectionView[];
  };
  const [expandedIntegrations, setExpandedIntegrations] = useState<
    Record<string, boolean>
  >({});

  const boundConnection = engineConnections.find(
    (connection) => connection.id === form.execution.agentConnectionId,
  );
  const matrix = resolveEngineCapabilityMatrix(
    form.execution.agentConnectionId,
    boundConnection,
  );
  const authored: AuthoredCapabilityFlags = {
    prompt: !!form.prompt.trim(),
    skills: form.skills.length > 0,
    tools: form.tools.mcpServers.length > 0,
    commands: !!authoredCommands && Object.keys(authoredCommands).length > 0,
  };
  const sections = deriveAgentEditorTabs(matrix, authored);

  const engineDisplayName =
    boundConnection?.name || engineDisplayLabel(matrix.engineId) || 'Station';
  const findings = agentEngineValidationFindings(
    matrix,
    authored,
    engineDisplayName,
  );
  const findingFor = (capability: 'prompt' | 'skills' | 'tools' | 'commands') =>
    findings.find((finding) => finding.capability === capability);

  const toolsSupported = matrix.toolServers.state !== 'unsupported';
  const engineDefaultToolsHint = toolsSupported
    ? ((
        boundConnection?.config as { provideToolServers?: string[] } | undefined
      )?.provideToolServers?.length ?? undefined)
    : undefined;
  const skillsSupported = matrix.skills.state !== 'unsupported';
  const engineDefaultSkillsHint = skillsSupported
    ? ((boundConnection?.config as { provideSkills?: string[] } | undefined)
        ?.provideSkills?.length ?? undefined)
    : undefined;

  // `engineKind` remains authoritative during creation when a person has
  // chosen the external-engine path but has not yet named a connection. An
  // absent binding resolves to Station everywhere else by contract.
  const stationEngine = engineKind === 'model' && matrix.engineId === 'station';
  const cliModels = runtimeCatalogVisibleModels(boundConnection);
  const modelSelectable = matrix.modelSelection.state !== 'unsupported';
  const modelCarriesContent =
    !!form.modelId.trim() ||
    Object.keys(form.execution.runtimeOptions).length > 0 ||
    Object.keys(form.execution.modelOptions ?? {}).length > 0;
  const showExternalModelControls =
    !stationEngine &&
    deliversModelOptions({
      modelSelectable,
      models: cliModels,
      selectedModelId: form.modelId,
    });
  const showModelSection =
    stationEngine || showExternalModelControls || modelCarriesContent;

  const skillsTab = (
    <AgentEditorSkillsTab
      form={form}
      setForm={props.setForm}
      locked={props.locked}
      availableSkills={availableSkills}
      onNavigate={onNavigate}
      onOpenAddModal={onOpenAddModal}
      finding={findingFor('skills')}
      engineDefaultSkillsHint={engineDefaultSkillsHint}
    />
  );
  const toolsTab = (
    <AgentEditorToolsTab
      form={form}
      setForm={props.setForm}
      locked={props.locked}
      availableTools={availableTools}
      integrationTools={integrationTools}
      expandedIntegrations={expandedIntegrations}
      setExpandedIntegrations={setExpandedIntegrations}
      onNavigate={onNavigate}
      onOpenAddModal={onOpenAddModal}
      finding={findingFor('tools')}
      engineDefaultToolsHint={engineDefaultToolsHint}
      engineId={matrix.engineId}
      showToolDiscovery={!props.tab}
    />
  );

  if (props.tab) {
    switch (props.tab) {
      case 'instructions':
        return (
          <PageSection title="Instructions">
            <AgentEditorPromptTab
              {...props}
              finding={findingFor('prompt')}
              firstTurnDelivery={
                matrix.systemPrompt.state === 'unsupported' &&
                matrix.instructionsInFirstTurn.state !== 'unsupported'
              }
            />
          </PageSection>
        );
      case 'skills':
        return skillsTab;
      case 'tools':
        return toolsTab;
      case 'runs-on':
        return <AgentRunsOnFields {...props} />;
      case 'permissions':
        return (
          props.agent && <AgentPermissions agent={props.agent} {...props} />
        );
      case 'advanced':
        return (
          <div className="content-stack">
            <AgentEditorIdentityFields {...props} advanced />
            {stationEngine && (
              <AgentEditorModelSection
                {...props}
                modelChoices={cliModels}
                part="advanced"
                maxStepsError={props.validationErrors.maxSteps}
              />
            )}
            {matrix.engineId === 'claude' && (
              <div className="editor-field">
                <label htmlFor="agent-tool-discovery" className="editor-label">
                  Tool discovery
                </label>
                <select
                  id="agent-tool-discovery"
                  className="editor-select"
                  disabled={props.locked}
                  value={form.tools.mcpLoading ?? ''}
                  onChange={(event) => {
                    const mode = event.target.value;
                    props.setForm((current) => ({
                      ...current,
                      tools: {
                        ...current.tools,
                        mcpLoading:
                          mode === 'always' || mode === 'on-demand'
                            ? mode
                            : undefined,
                      },
                    }));
                  }}
                >
                  <option value="">Engine default</option>
                  <option value="always">Load up front</option>
                  <option value="on-demand">Find tools as needed</option>
                </select>
              </div>
            )}
          </div>
        );
    }
  }

  return (
    <>
      <section className="agent-editor__section" aria-labelledby="agent-basics">
        <h3 id="agent-basics" className="agent-editor__section-title">
          Basics
        </h3>
        <AgentEditorBasicTab {...props} />
      </section>

      <section className="agent-editor__section" aria-labelledby="agent-engine">
        <AgentEditorEngineSelection
          form={form}
          setForm={props.setForm}
          locked={props.locked}
          agentConnections={engineConnections}
          engineKind={engineKind}
          onEngineKindChange={onEngineKindChange}
          stationConnectionId={stationConnectionId}
        />
        {/* archive#3551: which ACCOUNT of the bound engine. Renders nothing
            for engines with no app-home channel — see its docblock. */}
        <AgentEditorCredentialProfile
          form={form}
          setForm={props.setForm}
          locked={props.locked}
        />
        <AgentEditorApprovalDefault
          form={form}
          setForm={props.setForm}
          locked={props.locked}
        />
      </section>

      {showModelSection && (
        <section
          className="agent-editor__section"
          aria-labelledby="agent-model"
        >
          <h3 id="agent-model" className="agent-editor__section-title">
            Model
          </h3>
          <p className="agent-editor__section-desc">
            What {engineDisplayName} runs this agent on.
          </p>
          {stationEngine ? (
            <AgentEditorModelSection
              form={form}
              setForm={props.setForm}
              appConfig={props.appConfig}
              locked={props.locked}
              isPlugin={props.isPlugin}
              isLocked={props.isLocked}
              modelChoices={runtimeCatalogVisibleModels(boundConnection)}
              maxStepsError={props.validationErrors.maxSteps}
            />
          ) : modelSelectable ? (
            <AgentEditorModelOptionsSection
              form={form}
              setForm={props.setForm}
              locked={props.locked}
              modelSelectable={modelSelectable}
              models={cliModels}
            />
          ) : (
            <div className="agent-editor__capability-banner" role="status">
              <strong>
                {engineDisplayName} can’t receive model selection from Station.
              </strong>{' '}
              The authored model settings are preserved read-only and will not
              be delivered by this engine.
              {form.modelId && <div>Model: {form.modelId}</div>}
              {Object.keys(form.execution.runtimeOptions).length > 0 && (
                <pre>
                  {JSON.stringify(form.execution.runtimeOptions, null, 2)}
                </pre>
              )}
              {Object.keys(form.execution.modelOptions ?? {}).length > 0 && (
                <pre>
                  {JSON.stringify(form.execution.modelOptions, null, 2)}
                </pre>
              )}
            </div>
          )}
        </section>
      )}

      <section
        className="agent-editor__section"
        aria-labelledby="agent-instructions"
      >
        <h3 id="agent-instructions" className="agent-editor__section-title">
          Instructions
        </h3>
        <AgentEditorPromptTab
          {...props}
          finding={findingFor('prompt')}
          firstTurnDelivery={
            matrix.systemPrompt.state === 'unsupported' &&
            matrix.instructionsInFirstTurn.state !== 'unsupported'
          }
        />
      </section>

      {(sections.some((section) => section.key === 'tools') ||
        sections.some((section) => section.key === 'skills')) && (
        <section
          className="agent-editor__section"
          aria-labelledby="agent-skills-tools"
        >
          <h3 id="agent-skills-tools" className="agent-editor__section-title">
            Skills and tools
          </h3>
          {sections.some((section) => section.key === 'skills') && skillsTab}
          {sections.some((section) => section.key === 'tools') && toolsTab}
        </section>
      )}

      {sections.some((section) => section.key === 'commands') && (
        <section
          className="agent-editor__section"
          aria-labelledby="agent-commands"
        >
          <h3 id="agent-commands" className="agent-editor__section-title">
            Commands
          </h3>
          <AgentEditorCommandsTab
            commands={authoredCommands ?? {}}
            finding={findingFor('commands')}
            onNavigate={onNavigate}
          />
        </section>
      )}

      <AgentEditorDelegationApprovals
        form={form}
        setForm={props.setForm}
        locked={props.locked}
      />
      <AgentDelegationDenialCatalog delegation={form.delegation} />
    </>
  );
}

function AgentPermissions({
  agent,
  form,
  setForm,
  locked,
  appConfig,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked' | 'appConfig'> & {
  agent: AgentData;
}) {
  const { data: projects = [] } = useScopedProjectsQuery();
  const memberAudience = agent.audience && agent.audience.kind !== 'operator';
  return (
    <div className="content-stack">
      <AgentEditorApprovalDefault
        form={form}
        setForm={setForm}
        locked={locked}
        settingsMode={appConfig?.defaultApprovalMode}
      />
      <PageRow
        label="Unattended approvals"
        description={form.tools.unattendedAutoApprove.join(', ') || 'None'}
      />
      <PageSection title="Available in">
        <AgentProjectAvailability agent={agent} />
      </PageSection>
      <PageRow
        label="Who can use it"
        description={audienceWords(agent.audience)}
      />
      <AgentEditorProjectOwnership
        form={form}
        setForm={setForm}
        locked={locked || !!memberAudience}
        projects={projects}
      />
      <details className="editor-disclosure">
        <summary>More</summary>
        <AgentEditorDelegationApprovals
          form={form}
          setForm={setForm}
          locked={locked}
        />
        <AgentDelegationDenialCatalog delegation={form.delegation} />
      </details>
    </div>
  );
}
