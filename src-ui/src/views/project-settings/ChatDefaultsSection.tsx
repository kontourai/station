import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import {
  settledAgentName,
  startAgentProblem,
} from '../../components/chat-start/start-agent-problem';
import { Dialog } from '../../components/Dialog';
import { InlineLink } from '../../components/InlineLink';
import { ModelSelector } from '../../components/ModelSelector';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useResolvedProjectChatDefault } from '../../hooks/useResolvedProjectChatDefault';
import {
  APPROVAL_MODE_OPTIONS,
  approvalModeLabel,
} from '../../utils/approvalMode';
import { runtimeCatalogVisibleModels } from '../../utils/execution';
import { connectionMayStart } from '../../utils/readiness-wait';
import { ProjectEngineAccount } from '../project-page/ProjectDefaultsCard';
import type { ProjectForm, SetProjectField } from './types';
import { globalAgentsOnly } from './utils';

function connectionModels(connection: ModelConnectionConfig | undefined) {
  const models = connection?.config.modelOptions;
  if (!Array.isArray(models)) return undefined;
  return models.flatMap(
    (model: { id?: unknown; name?: unknown; originalId?: unknown }) =>
      typeof model?.id === 'string'
        ? [
            {
              id: model.id,
              name: typeof model.name === 'string' ? model.name : model.id,
              originalId:
                typeof model.originalId === 'string'
                  ? model.originalId
                  : model.id,
            },
          ]
        : [],
  );
}

function AgentsOffered({
  name,
  value,
  onChange,
}: {
  name: string;
  value: ProjectForm['agents'];
  onChange(value: ProjectForm['agents']): void;
}) {
  const agents = globalAgentsOnly(useAgents());
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const chosen = new Set(draft ?? agents.map(({ slug }) => slug));
  return (
    <>
      <PageRow
        label="Agents offered"
        description={
          value
            ? `${agents.filter(({ slug }) => value.includes(slug)).length} of ${agents.length} agents`
            : 'All agents'
        }
      >
        <Button
          variant="secondary"
          onClick={() => {
            setDraft(value);
            setOpen(true);
          }}
        >
          Change
        </Button>
      </PageRow>
      <Dialog
        open={open}
        overlayClassName="responsive-sheet"
        title={`Agents offered in ${name}`}
        closeLabel="Close agents offered"
        onClose={() => setOpen(false)}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              onChange(draft);
              setOpen(false);
            }}
          >
            Done
          </Button>
        }
      >
        {draft !== undefined && (
          <Button variant="ghost" onClick={() => setDraft(undefined)}>
            Use all agents
          </Button>
        )}
        {agents.map((agent) => (
          <PageRow key={agent.slug} label={agent.name}>
            <Checkbox
              checked={chosen.has(agent.slug)}
              onChange={(checked) => {
                const next = new Set(chosen);
                if (checked) next.add(agent.slug);
                else next.delete(agent.slug);
                setDraft([...next]);
              }}
            >
              <span className="sr-only">Offer {agent.name}</span>
            </Checkbox>
          </PageRow>
        ))}
      </Dialog>
    </>
  );
}

export default function ChatDefaultsSection({
  slug,
  form,
  setField,
  coordinationOn,
}: {
  slug: string;
  form: ProjectForm;
  setField: SetProjectField;
  coordinationOn: boolean;
}) {
  const config = useConfig();
  const scope = useHostRequestAuthorityScope();
  const agents = useAgents();
  const { selection, ...defaults } = useResolvedProjectChatDefault(
    slug,
    form.defaultAgent,
  );
  const { modelConnections, agentConnections } = selection;
  const offered = agents.filter(
    (agent) =>
      agent.project === slug ||
      (!agent.project && (!form.agents || form.agents.includes(agent.slug))),
  );
  const stationAgentId = config?.newChatDefault?.agent;
  const stationAgent =
    agents.find((agent) => agent.slug === stationAgentId)?.name ??
    (stationAgentId &&
      (settledAgentName({ slug: stationAgentId, by: 'default' }) ??
        stationAgentId));
  // The Station's default is what counts here, and this Station has it no more.
  const { settledAgent, defaultSelection } = selection;
  const defaultGone =
    !form.defaultAgent &&
    settledAgent !== undefined &&
    settledAgent.slug === stationAgentId &&
    defaultSelection.settledGone;
  const providers = modelConnections.filter(
    (connection) =>
      connection.kind === 'model' && connectionMayStart(connection),
  );
  const modelProvider = providers.find(
    ({ id }) => id === form.defaultProviderId,
  );
  const engine = agentConnections.find(
    ({ id }) => id === defaults.engineConnectionId,
  );
  const models = defaults.externalEngine
    ? runtimeCatalogVisibleModels(engine)
    : connectionModels(modelProvider);
  const providerAccount = (label?: string) =>
    [defaults.providerLabel ?? defaults.engineLabel, label]
      .filter(Boolean)
      .join(' · ');
  const hasOlderSettings =
    !!form.taskModel ||
    !!form.taskProviderId ||
    form.taskEffort !== 'inherit' ||
    form.coordinatorEffort !== 'inherit';
  const approval = config?.defaultApprovalMode;
  const approvalDefault =
    approval === 'ask' || approval === 'auto' || approval === 'never'
      ? approvalModeLabel(approval)
      : undefined;
  const agentInput = useId();
  const approvalsInput = useId();
  return (
    <PageSection
      description={`What a new chat in ${form.name} starts with. Choices in the composer still win.`}
    >
      <PageRow
        label={<label htmlFor={agentInput}>Agent</label>}
        description={
          defaultGone
            ? `${startAgentProblem(settledAgent, true)} Choose one here.`
            : defaults.engineLabel && `Runs on ${defaults.engineLabel}.`
        }
      >
        <Select
          id={agentInput}
          className="editor-select"
          value={form.defaultAgent ?? ''}
          onChange={(event) =>
            setField(
              'defaultAgent',
              event.target.value ? agentId(event.target.value) : undefined,
            )
          }
        >
          <option value="">
            {stationAgent
              ? `Station default (${stationAgent})`
              : 'Station default'}
          </option>
          {offered.map((agent) => (
            <option key={agent.slug} value={agent.slug}>
              {agent.name}
            </option>
          ))}
          {form.defaultAgent &&
            !offered.some((agent) => agent.slug === form.defaultAgent) && (
              <option value={form.defaultAgent}>
                {form.defaultAgent} (unavailable)
              </option>
            )}
        </Select>
      </PageRow>
      {defaults.externalEngine && engine ? (
        <PageRow
          label="Provider and account"
          description={
            <InlineLink
              to={`/customize/engines/${encodeURIComponent(engine.id)}`}
            >
              Change this engine in Customize
            </InlineLink>
          }
        >
          {scope ? (
            <ProjectEngineAccount
              id={engine.id}
              scope={scope}
              agentProfile={defaults.agent?.execution?.credentialProfileRef}
            >
              {providerAccount}
            </ProjectEngineAccount>
          ) : (
            providerAccount()
          )}
        </PageRow>
      ) : (
        <PageRow label="Provider">
          <Select
            aria-label="Provider"
            className="editor-select"
            value={form.defaultProviderId ?? ''}
            onChange={(event) => {
              const provider = providers.find(
                ({ id }) => id === event.target.value,
              );
              const declared = provider?.config.defaultModel;
              setField('defaultProviderId', event.target.value);
              setField(
                'defaultModel',
                typeof declared === 'string'
                  ? declared
                  : (connectionModels(provider)?.[0]?.id ?? ''),
              );
            }}
          >
            <option value="">Station default</option>
            {form.defaultProviderId && !modelProvider && (
              <option value={form.defaultProviderId}>
                Unavailable provider
              </option>
            )}
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </Select>
        </PageRow>
      )}
      <PageRow
        label="Model"
        description={
          !defaults.externalEngine && !modelProvider
            ? 'Choose a provider to pick a project model.'
            : undefined
        }
      >
        <div className="content-stack">
          <ModelSelector
            value={form.defaultModel ?? ''}
            models={models}
            disabled={!defaults.externalEngine && !modelProvider}
            onChange={(model) => setField('defaultModel', model)}
            placeholder="Station default"
          />
          <Checkbox
            checked={form.defaultModelSelection === 'last-used'}
            onChange={(checked) =>
              setField('defaultModelSelection', checked ? 'last-used' : 'fixed')
            }
          >
            Use the last model I picked instead
          </Checkbox>
        </div>
      </PageRow>
      <PageRow label={<label htmlFor={approvalsInput}>Approvals</label>}>
        <div className="content-stack">
          <Select
            id={approvalsInput}
            className="editor-select"
            value={form.defaultApprovalMode}
            onChange={(event) =>
              setField(
                'defaultApprovalMode',
                event.target.value as ProjectForm['defaultApprovalMode'],
              )
            }
          >
            <option value="inherit">
              {approvalDefault
                ? `Station default (${approvalDefault})`
                : 'Station default'}
            </option>
            {APPROVAL_MODE_OPTIONS.filter(
              ({ value }) =>
                value === 'ask' || value === 'auto' || value === 'never',
            ).map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <Checkbox
            checked={form.defaultApprovalModeSelection === 'last-used'}
            onChange={(checked) =>
              setField(
                'defaultApprovalModeSelection',
                checked ? 'last-used' : 'fixed',
              )
            }
          >
            Use the last mode I picked instead
          </Checkbox>
        </div>
      </PageRow>
      <AgentsOffered
        name={form.name}
        value={form.agents}
        onChange={(value) => setField('agents', value)}
      />
      {coordinationOn && hasOlderSettings && (
        <PageRow label="This project has older Task model and effort settings.">
          <Button
            variant="ghost"
            onClick={() => {
              setField('taskModel', '');
              setField('taskProviderId', '');
              setField('taskEffort', 'inherit');
              setField('coordinatorEffort', 'inherit');
            }}
          >
            Clear
          </Button>
        </PageRow>
      )}
      {selection.setupError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load chat defaults"
          action={
            <Button onClick={() => void selection.refreshSetup()}>Retry</Button>
          }
        />
      ) : selection.runtimeLoading ? (
        <SkeletonBlock count={1} label="Loading engines" />
      ) : null}
      <p className="editor-hint">
        Only Station's own engine can use a different provider in each project.
        Other engines use one account for the whole Station.
      </p>
    </PageSection>
  );
}
