import { matchesSkillSource } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { agentAvailableInProject } from '@kontourai/station-contracts/project-reference-integrity';
import {
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useToolLibrary } from '@kontourai/station-sdk/tool-library';
import { type AgentPageTab, agentPagePath } from '../../app-shell/agent-routes';
import { getPathForView } from '../../app-shell/routing';
import { skillDetailPath } from '../../app-shell/skill-routes';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { engineSignInVerified } from '../../components/home/found-engines';
import { InlineLink } from '../../components/InlineLink';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageSection, PageSectionGroup } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { jobLabel } from '../../components/scheduler/jobName';
import { scheduleForJob } from '../../components/scheduler/scheduleValue';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import type { AgentData } from '../../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { useSchedulerJobs } from '../../hooks/useScheduler';
import {
  allowancePercent,
  weeklyAllowanceLeft,
} from '../../lib/accountAllowance';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { joinNames } from '../../utils/joinNames';
import { AGENT_DEFINITION, agentToolProblem } from './agentListModel';
import { agentToolPath } from './ToolLibraryContext';
import type { AgentFormData } from './types';

export function audienceWords(audience: AgentData['audience']) {
  switch (audience?.kind) {
    case 'project-permission':
      return `People in its project with the ${audience.permission} permission`;
    case 'project-roles':
      return `People with these roles in its project: ${joinNames(audience.roles)}`;
    default:
      return 'Only you';
  }
}

export function AgentProjectAvailability({
  agent,
  bare,
}: {
  agent: AgentData;
  bare?: boolean;
}) {
  const projects = useScopedProjectsQuery();
  if (projects.isPending)
    return <SkeletonList count={2} label="Loading projects" />;
  if (projects.isError && !projects.data)
    return <ErrorState variant="compact" title="Couldn't load projects" />;
  const visible = (projects.data ?? []).filter(
    (project): project is ProjectMetadata => !('kind' in project),
  );
  if (visible.length === 0)
    return (
      <Empty variant="compact" label="Projects will appear here when added" />
    );

  const rows = visible.map((project) => {
    const available = agentAvailableInProject(
      project.slug,
      project.agents,
      agent,
    );
    return (
      <PageRow
        key={project.id}
        label={project.name}
        description={
          available
            ? agent.project === project.slug
              ? 'Available in its own project'
              : project.agents === undefined
                ? 'Available · all global agents'
                : 'Available · selected in project settings'
            : 'Unavailable in this project'
        }
        control={
          <InlineLink
            className="agent-page__tool-action"
            to={`/projects/${encodeURIComponent(project.slug)}/settings?section=agents`}
          >
            Project settings
          </InlineLink>
        }
      />
    );
  });
  return bare ? rows : <PageGroupList>{rows}</PageGroupList>;
}

function AgentAutomations({ slug }: { slug: string }) {
  const { apiBase } = useApiBase();
  const requestScope = useHostRequestAuthorityScope();
  const jobs = useSchedulerJobs(undefined, undefined, {
    apiBase,
    requestScope,
  });
  if (jobs.isPending)
    return <SkeletonList count={2} label="Loading automations" />;
  if (jobs.isError && !jobs.data)
    return <ErrorState variant="compact" title="Couldn't load automations" />;
  const named =
    jobs.data?.filter((job) =>
      job.target?.kind === 'dedicated'
        ? job.target.agent === slug
        : !job.target && job.agent === slug,
    ) ?? [];

  return (
    <>
      {named.length > 0 ? (
        <PageGroupList>
          {named.map((job) => (
            <PageRow
              key={job.name}
              title={jobLabel(job)}
              description={scheduleSentence(
                scheduleForJob(job),
                Intl.DateTimeFormat().resolvedOptions().timeZone,
              )}
              to={`/automations/${encodeURIComponent(job.name)}`}
            />
          ))}
        </PageGroupList>
      ) : (
        <Empty variant="compact" label="None yet" />
      )}
    </>
  );
}

export function AgentOverview({
  agent,
  form,
  skills,
  tabs,
}: {
  agent: AgentData;
  form: AgentFormData;
  skills: ReadonlyArray<{ id?: string; name: string; sourceId?: string }>;
  tabs: readonly AgentPageTab[];
}) {
  const config = useConfig();
  const scope = useHostRequestAuthorityScope();
  const engineRead = useEngineConnectionsQuery();
  const providerRead = useModelConnectionsQuery();
  const integrationRead = useIntegrationsQuery();
  const engines = engineRead.isError ? [] : (engineRead.data ?? []);
  const providers = providerRead.isError ? [] : (providerRead.data ?? []);
  const integrations = integrationRead.isError
    ? []
    : (integrationRead.data ?? []);
  const library = useToolLibrary(
    { apiBase: scope?.apiBase ?? '', options: { requestScope: scope } },
    form.project || undefined,
    !!scope && form.tools.mcpServers.length > 0,
  );
  const engine = engines.find(
    (item) => item.id === form.execution.agentConnectionId,
  );
  const subscription =
    !!engine &&
    !engine.config.proxyConnectionId &&
    (engine.type === 'claude' ||
      engine.type === 'codex' ||
      engine.type === 'muse');
  const accounts = useEngineAccountsQuery(
    engine?.id ?? '',
    scope ?? { apiBase: '', authorityKey: '' },
    subscription && !!scope,
  );
  const listing =
    subscription && scope && !accounts.isError ? accounts.data : undefined;
  const ref =
    form.execution.credentialProfileRef ?? listing?.activeProfileRef ?? null;
  const active = listing?.accounts.find((item) => item.ref === ref);
  const weeklyUsageEnabled =
    subscription &&
    !!scope &&
    active?.authState === 'authenticated' &&
    (engine?.type === 'claude' || engine?.type === 'codex');
  const usage = useEngineAccountUsageQuery(
    engine?.id ?? '',
    ref,
    scope ?? { apiBase: '', authorityKey: '' },
    weeklyUsageEnabled,
  );
  const left =
    weeklyUsageEnabled && !usage.isError && usage.data?.status === 'ok'
      ? weeklyAllowanceLeft(usage.data.windows)
      : undefined;
  const route = agentRunsOn(
    {
      execution: {
        ...agent.execution,
        agentConnectionId: form.execution.agentConnectionId
          ? engineConnectionId(form.execution.agentConnectionId)
          : undefined,
        modelConnectionId: form.execution.modelConnectionId || undefined,
        modelId: form.modelId || undefined,
        credentialProfileRef: form.execution.credentialProfileRef,
      },
      engineDisplayName:
        form.execution.agentConnectionId === agent.execution?.agentConnectionId
          ? agent.engineDisplayName
          : undefined,
      engineId:
        form.execution.agentConnectionId === agent.execution?.agentConnectionId
          ? agent.engineId
          : undefined,
      model: agent.model,
      modelOptions: agent.modelOptions,
    },
    engines,
    providers,
    {
      providerId: config?.defaultLLMProvider,
      model: config?.defaultModel,
      accounts: listing,
    },
  );
  const problem = agentToolProblem({ toolsConfig: form.tools }, integrations);
  const parts: Array<{
    tab: AgentPageTab;
    label: string;
    body: string;
    sources?: Array<{ name: string; path?: string }>;
  }> = [
    {
      tab: 'instructions',
      label: 'Instructions',
      body:
        form.prompt.trim().split('\n')[0] ||
        (route.engineId === 'station'
          ? "None yet. Uses Station's default instructions."
          : `None. ${route.engine} uses its own.`),
    },
    {
      tab: 'skills',
      label: 'Skills',
      body: form.inheritConnectionSkills
        ? 'Engine defaults'
        : form.skillBindings?.mode === 'inherit'
          ? `${form.skills.length} inherited`
          : form.skills.length
            ? `${form.skills.length} ${form.skills.length === 1 ? 'skill' : 'skills'}`
            : 'None yet',
      sources: form.skills.slice(0, 3).map((id) => {
        const skill = skills.find((item) => item.id === id || item.name === id);
        return skill && matchesSkillSource(skill, form.skillBindings)
          ? { name: skill.name, path: skillDetailPath(skill.name) }
          : { name: `${id} (unavailable)` };
      }),
    },
    {
      tab: 'tools',
      label: 'Tools',
      body: form.tools.mcpServers.length
        ? `${form.tools.mcpServers.length} tool ${form.tools.mcpServers.length === 1 ? 'server' : 'servers'}`
        : 'None yet',
      sources: form.tools.mcpServers.slice(0, 3).flatMap((id) => {
        const server = integrations.find((item) => item.id === id);
        const bound =
          form.toolSourceReview?.[id] ??
          form.toolsOriginal?.mcpServerInstances?.[id];
        const source = library.isError
          ? undefined
          : library.data?.sources.find(
              (item) => item.kind === 'integration' && item.id === id,
            );
        const path = agentToolPath(server, source, bound);
        return path && source ? [{ name: source.name, path }] : [];
      }),
    },
    { tab: 'runs-on', label: 'Runs on', body: route.text },
  ];
  const enginePath =
    engine &&
    getPathForView({ type: 'connections-engine-edit', id: engine.id });
  const providerPath = route.providerId
    ? getPathForView({ type: 'connections-model-edit', id: route.providerId })
    : subscription && engine && engineSignInVerified(engine)
      ? getPathForView({ type: 'connections-subscription', id: engine.id })
      : undefined;
  const allowanceLabel =
    left !== undefined && active
      ? `${allowancePercent(left)} left this week on ${route.account ?? route.provider ?? active.label}`
      : undefined;

  return (
    <div className="agent-overview page-columns">
      <div className="page-columns__main">
        <PageSection
          title={`What ${agent.name} is made of`}
          bodyClassName="content-stack"
        >
          <p className="editor-hint">{AGENT_DEFINITION}</p>
          <div className="agent-overview__parts">
            {parts.map(({ tab, label, body, sources }) => (
              <PageRow
                key={tab}
                title={label}
                description={
                  <>
                    <span className="agent-overview__part-summary">{body}</span>
                    {sources?.map(({ name, path }) =>
                      path ? (
                        <InlineLink
                          key={path}
                          className="agent-page__source"
                          to={path}
                        >
                          {name}
                        </InlineLink>
                      ) : (
                        <span className="agent-page__source" key={name}>
                          {name}
                        </span>
                      ),
                    )}
                    {tab === 'tools' && problem && (
                      <StatusChip tone="caution">{problem}</StatusChip>
                    )}
                  </>
                }
                to={
                  tabs.includes(tab)
                    ? agentPagePath(agent.slug, tab)
                    : undefined
                }
              />
            ))}
          </div>
        </PageSection>
        <PageSection title="Where it's used">
          <PageSectionGroup title="Available in">
            <AgentProjectAvailability agent={agent} bare />
          </PageSectionGroup>
          <PageSectionGroup title="Automations that name this agent">
            <AgentAutomations slug={agent.slug} />
          </PageSectionGroup>
          <PageSectionGroup title="Who can use it">
            <p className="editor-hint">{audienceWords(agent.audience)}</p>
          </PageSectionGroup>
        </PageSection>
      </div>
      <aside className="page-columns__aside">
        <PageSection
          title="Runs on"
          bodyClassName="content-stack"
          actions={
            <InlineLink
              className="agent-overview__action"
              to={agentPagePath(agent.slug, 'runs-on')}
            >
              Change
            </InlineLink>
          }
        >
          <dl className="page-facts">
            {[
              ['Engine', route.engine, enginePath],
              ['Provider', route.provider, providerPath],
              ['Account', route.account],
              ['Model', route.model],
            ].flatMap(([label, value, path]) =>
              value
                ? [
                    <dt key={`${label}-term`}>{label}</dt>,
                    <dd key={`${label}-value`}>
                      {path ? (
                        <InlineLink className="agent-page__source" to={path}>
                          {value}
                        </InlineLink>
                      ) : (
                        value
                      )}
                    </dd>,
                  ]
                : [],
            )}
          </dl>
          {allowanceLabel && left !== undefined && (
            <div className="content-stack">
              <AllowanceMeter left={left} label="Weekly limit" />
              <p className="editor-hint">{allowanceLabel}</p>
            </div>
          )}
        </PageSection>
      </aside>
    </div>
  );
}
