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
import { runtimeCatalogVisibleModels } from '../utils/execution';
import { AgentDelegationDenialCatalog } from './agent-editor/AgentDelegationDenialCatalog';
import { AgentEditorApprovalDefault } from './agent-editor/AgentEditorApprovalDefault';
import { AgentEditorBasicTab } from './agent-editor/AgentEditorBasicTab';
import { AgentEditorCommandsTab } from './agent-editor/AgentEditorCommandsTab';
import { AgentEditorCredentialProfile } from './agent-editor/AgentEditorCredentialProfile';
import { AgentEditorDelegationApprovals } from './agent-editor/AgentEditorDelegationApprovals';
import { AgentEditorEngineSelection } from './agent-editor/AgentEditorEngineSelection';
import {
  AgentEditorModelOptionsSection,
  deliversModelOptions,
} from './agent-editor/AgentEditorModelOptionsSection';
import { AgentEditorModelSection } from './agent-editor/AgentEditorModelSection';
import { AgentEditorPromptTab } from './agent-editor/AgentEditorPromptTab';
import { AgentEditorSkillsTab } from './agent-editor/AgentEditorSkillsTab';
import { AgentEditorToolsTab } from './agent-editor/AgentEditorToolsTab';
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
export function AgentEditorForm(props: AgentEditorFormProps) {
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
          {sections.some((section) => section.key === 'skills') && (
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
          )}
          {sections.some((section) => section.key === 'tools') && (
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
            />
          )}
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
