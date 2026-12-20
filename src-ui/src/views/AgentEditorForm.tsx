import {
  type AuthoredCapabilityFlags,
  agentEngineValidationFindings,
} from '@kontourai/station-contracts/agent-validation';
import {
  deliversAuthoredToolServers,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import type { AgentPageTab } from '../app-shell/agent-routes';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { PageRow } from '../components/PageRow';
import { PageSectionGroup } from '../components/PageSection';
import type { AgentData } from '../contexts/AgentsContext';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { runtimeCatalogVisibleModels } from '../utils/execution';
import { AgentDelegationDenialCatalog } from './agent-editor/AgentDelegationDenialCatalog';
import { AgentEditorApprovalDefault } from './agent-editor/AgentEditorApprovalDefault';
import { AgentEditorDelegationApprovals } from './agent-editor/AgentEditorDelegationApprovals';
import { AgentEditorIdentityFields } from './agent-editor/AgentEditorIdentityFields';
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

export function AgentEditorForm(
  props: AgentEditorFormProps & {
    tab: Exclude<AgentPageTab, 'overview'>;
    agent?: AgentData;
    pinnedSkillAdd?: boolean;
    addingTools?: boolean;
    onCloseToolAdd?: () => void;
  },
) {
  const {
    form,
    availableSkills,
    onOpenAddModal,
    authoredCommands,
    engineKind,
  } = props;

  const { data: engineConnections = [] } = useEngineConnectionsQuery() as {
    data?: AgentConnectionView[];
  };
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

  const engineDisplayName =
    boundConnection?.name || engineDisplayLabel(matrix.engineId) || 'Station';
  const findings = agentEngineValidationFindings(
    matrix,
    authored,
    engineDisplayName,
  );
  const findingFor = (capability: 'prompt' | 'skills' | 'tools' | 'commands') =>
    findings.find((finding) => finding.capability === capability);

  const toolsSupported = deliversAuthoredToolServers(matrix);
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
  const skillsTab = (
    <AgentEditorSkillsTab
      form={form}
      setForm={props.setForm}
      locked={props.locked}
      availableSkills={availableSkills}
      pinnedAdd={props.pinnedSkillAdd}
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
      finding={findingFor('tools')}
      adding={props.addingTools}
      onCloseAdd={props.onCloseToolAdd}
      engineDefaultToolsHint={engineDefaultToolsHint}
      engineId={matrix.engineId}
      engineName={engineDisplayName}
    />
  );

  function renderTab() {
    switch (props.tab) {
      case 'instructions':
        return (
          <AgentEditorPromptTab
            {...props}
            finding={findingFor('prompt')}
            firstTurnDelivery={
              matrix.systemPrompt.state === 'unsupported' &&
              matrix.instructionsInFirstTurn.state !== 'unsupported'
            }
          />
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
                <Select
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
                </Select>
              </div>
            )}
          </div>
        );
    }
  }

  return <div className="page-measure">{renderTab()}</div>;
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
  const [more, setMore] = useState(false);
  const moreId = useId();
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
      <PageSectionGroup title="Available in">
        <AgentProjectAvailability agent={agent} />
      </PageSectionGroup>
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
      <div className="page-disclosure">
        <DisclosureToggle
          expanded={more}
          onToggle={() => setMore(!more)}
          controls={moreId}
        >
          More
        </DisclosureToggle>
        {more && (
          <div id={moreId} className="content-stack">
            <AgentEditorDelegationApprovals
              form={form}
              setForm={setForm}
              locked={locked}
            />
            <AgentDelegationDenialCatalog delegation={form.delegation} />
          </div>
        )}
      </div>
    </div>
  );
}
