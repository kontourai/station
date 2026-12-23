import {
  type AgentId,
  agentId,
} from '@kontourai/station-contracts/agent-identity';
import { useAgentsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import type { Dispatch, SetStateAction } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { ErrorState, Skeleton } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { SetupProject } from './SharedTaskAgentSetup';
import type { ProjectForm } from './types';
import { globalAgentsOnly } from './utils';

const loadSharedTaskAgentSetup = () =>
  import('./SharedTaskAgentSetup').then((module) => ({
    default: module.SharedTaskAgentSetup,
  }));

const loadProjectAgentRoster = () =>
  import('../../components/room/ProjectAgentRoster');

export function AgentsSection({
  form,
  setForm,
  projectSlug,
  setupProject,
}: {
  form: ProjectForm;
  projectSlug?: string;
  setupProject?: SetupProject;
  setForm: Dispatch<SetStateAction<ProjectForm | null>>;
}) {
  const agentsQuery = useAgentsQuery();
  const scope = useHostRequestAuthorityScope();
  const fetchedAgents = agentsQuery.data ?? [];
  // §3.3: the availability filter selects among GLOBAL agents only — a
  // project-owned agent is implicitly available in its own project and
  // never subject to this opt-in filter.
  const allAgents = globalAgentsOnly(fetchedAgents);
  const selected = new Set(form.agents ?? []);
  const allSelected = form.agents === undefined;
  const defaultAgents = fetchedAgents.filter(
    (agent) =>
      agent.project === projectSlug ||
      (agent.project === undefined &&
        (allSelected || selected.has(agent.slug))),
  );

  function toggle(slug: AgentId) {
    setForm((currentForm) => {
      if (!currentForm) return currentForm;
      if (currentForm.agents === undefined) {
        return {
          ...currentForm,
          agents: allAgents
            .map((agent) => agent.slug)
            .filter((agentSlug) => agentSlug !== slug),
        };
      }
      const current = new Set(currentForm.agents ?? []);
      if (current.has(slug)) current.delete(slug);
      else current.add(slug);
      return { ...currentForm, agents: [...current] };
    });
  }

  return (
    <PageSection
      id="section-agents"
      className="project-settings__section"
      title="Agents"
      description="Choose which agents are available in this Project."
    >
      {agentsQuery.isLoading ? (
        <Skeleton variant="block" />
      ) : agentsQuery.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load agents"
          action={
            <Button onClick={() => void agentsQuery.refetch()}>Retry</Button>
          }
        />
      ) : null}
      {setupProject && (
        <LazyBoundary
          load={loadSharedTaskAgentSetup}
          componentProps={{ project: setupProject }}
          surface={{
            id: 'shared-task-agent-setup',
            label: 'shared Task agent setup',
          }}
          pending={<Skeleton variant="line" />}
        />
      )}
      {projectSlug && scope && (
        <LazyBoundary
          load={loadProjectAgentRoster}
          componentProps={{ scope, projectSlug }}
          surface={{ id: 'project-agent-roster', label: 'Project agents' }}
          pending={null}
        />
      )}
      <PageRow
        title="Default agent"
        description="New chats use your last choice, or this agent for your first chat."
      >
        <Select
          aria-label="Default agent"
          disabled={agentsQuery.isLoading || agentsQuery.isError}
          value={form.defaultAgent ?? ''}
          onChange={(event) =>
            setForm((current) =>
              current
                ? {
                    ...current,
                    defaultAgent: event.target.value
                      ? agentId(event.target.value)
                      : undefined,
                  }
                : current,
            )
          }
        >
          <option value="">Use the Station suggestion</option>
          {defaultAgents.map((agent) => (
            <option key={agent.slug} value={agent.slug}>
              {agent.name}
            </option>
          ))}
          {form.defaultAgent &&
            !defaultAgents.some(
              (agent) => agent.slug === form.defaultAgent,
            ) && (
              <option value={form.defaultAgent}>
                {form.defaultAgent} (unavailable)
              </option>
            )}
        </Select>
      </PageRow>
      <span className="editor-hint">
        {allSelected
          ? 'All global agents are available.'
          : `${selected.size} agent${selected.size !== 1 ? 's' : ''} selected.`}
      </span>
      {!allSelected && (
        <Button
          size="sm"
          disabled={agentsQuery.isLoading || agentsQuery.isError}
          type="button"
          onClick={() =>
            setForm((currentForm) =>
              currentForm ? { ...currentForm, agents: undefined } : currentForm,
            )
          }
        >
          Use all global agents
        </Button>
      )}
      <div className="editor__tools-server">
        <div className="editor__tools-list">
          {allAgents.map((agent) => (
            <div
              key={agent.slug}
              className={`editor__tool-item${allSelected || selected.has(agent.slug) ? ' editor__tool-item--active' : ''}`}
            >
              <Checkbox
                id={`project-agent-${agent.slug}`}
                disabled={agentsQuery.isLoading || agentsQuery.isError}
                checked={allSelected || selected.has(agent.slug)}
                onChange={() => toggle(agent.slug)}
              >
                <span className="sr-only">Make {agent.name} available</span>
              </Checkbox>
              <label
                htmlFor={`project-agent-${agent.slug}`}
                className="editor__tool-info"
              >
                <div className="editor__tool-name">
                  <AgentIcon
                    agent={agent}
                    size="small"
                    className="editor-icon-preview"
                  />{' '}
                  {agent.name}
                </div>
              </label>
            </div>
          ))}
        </div>
      </div>
    </PageSection>
  );
}
