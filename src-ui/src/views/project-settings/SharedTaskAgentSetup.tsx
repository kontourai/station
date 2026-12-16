import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import type { OwnAccessView } from '@kontourai/station-contracts/tool-library';
import {
  useAgentsQuery,
  useFeaturePreviewsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { createAgentDetailed } from '@kontourai/station-sdk/client';
import { useOwnToolAccess } from '@kontourai/station-sdk/tool-library';
import { Field, Input, Select, Textarea } from '@kontourai/ui/react';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { InlineLink } from '../../components/InlineLink';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { userFacingErrorMessage } from '../../utils/errorText';

export type SetupProject = Pick<ProjectConfig, 'id' | 'slug' | 'name'>;
type SavedAgent = { name: string; slug: string; warnings?: string[] };
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const audienceVersion = 'station.agent-audience/v1';
const sharedTurnsVersion = 'station.agent-shared-turns/v1';
const defaultPrompt =
  'Use the task brief and selected answers as context only. Flag gaps and suggest a next step.';

function canSetUp(access: OwnAccessView | undefined, project: SetupProject) {
  return (
    access?.station.operator === true &&
    access.projects.some(
      (row) =>
        row.id === project.id &&
        row.slug === project.slug &&
        row.role === 'operator' &&
        row.canManageAgents === true,
    )
  );
}

function sharedAgents(
  agents: EnrichedAgentProjection[],
  project: SetupProject,
) {
  return agents.filter(
    (agent) => agent.project === project.slug && agent.execution?.sharedTurns,
  );
}

function needsPolicyReview(agent: EnrichedAgentProjection) {
  const policy = agent.execution?.sharedTurns;
  return (
    agent.audience?.version !== audienceVersion ||
    policy?.version !== sharedTurnsVersion ||
    policy.mode !== 'model-only'
  );
}

function uniqueIds(rows: { id: string }[]) {
  const unique = new Set<string>();
  const duplicate = new Set<string>();
  for (const row of rows) {
    if (!row?.id || duplicate.has(row.id)) continue;
    if (unique.delete(row.id)) duplicate.add(row.id);
    else unique.add(row.id);
  }
  return unique;
}

// Connections may project a cached catalog or just a configured preference.
// A disk size distinguishes an Ollama listing from the preference alone.
// The server still checks the live tag and local digest on every request.
function localProviders(rows: ModelConnectionConfig[]) {
  const ids = uniqueIds(rows);
  return rows.filter(
    (row) =>
      row?.kind === 'model' &&
      row.type === 'ollama' &&
      row.enabled === true &&
      Array.isArray(row.capabilities) &&
      row.capabilities.includes('llm') &&
      !!row.config &&
      typeof row.id === 'string' &&
      !!row.id.trim() &&
      row.id.trim() === row.id &&
      ids.has(row.id) &&
      (row.config.baseUrl === undefined ||
        row.config.baseUrl === 'http://localhost:11434') &&
      Object.keys(row.config).every((key) =>
        ['baseUrl', 'defaultModel', 'modelOptions'].includes(key),
      ),
  );
}

function localTags(provider?: ModelConnectionConfig): string[] {
  const options = provider?.config.modelOptions;
  if (!Array.isArray(options)) return [];
  const ids = uniqueIds(options);
  const preferred = provider?.config.defaultModel;
  return options.flatMap((option) => {
    const id = option?.id;
    return typeof id === 'string' &&
      option.originalId === id &&
      /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(id) &&
      !/[:-]cloud$/i.test(id) &&
      !option.remote_host &&
      !option.remote_model &&
      Number.isFinite(option.sizeBytes) &&
      option.sizeBytes > 0 &&
      (preferred === undefined || preferred === id) &&
      ids.has(id)
      ? [id]
      : [];
  });
}

function previewOn(rows?: { id: string; enabled: boolean }[]) {
  return rows?.some(
    (row) => row.id === 'shared-task-agents' && row.enabled === true,
  );
}

export function SharedTaskAgentSetup({ project }: { project: SetupProject }) {
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    {
      enabled: !!scope?.isCurrent(),
      refetchOnMount: 'always',
    },
    scope,
  );
  if (!scope?.isCurrent() || !previews.isSuccess || !previewOn(previews.data))
    return null;
  return (
    <OperatorSetup
      key={JSON.stringify([
        scope.apiBase,
        scope.authorityKey,
        project.id,
        project.slug,
      ])}
      project={project}
      scope={scope}
      checkPreview={async () => {
        const result = await previews.refetch();
        return result.isSuccess && !!previewOn(result.data);
      }}
    />
  );
}

function OperatorSetup({
  project,
  scope,
  checkPreview,
}: {
  project: SetupProject;
  scope: Scope;
  checkPreview: () => Promise<boolean>;
}) {
  const access = useOwnToolAccess({
    apiBase: scope.apiBase,
    options: { requestScope: scope },
  });
  const operator = access.isSuccess && canSetUp(access.data, project);
  const agents = useAgentsQuery({
    enabled: operator,
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    refetchOnMount: 'always',
  });
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<SavedAgent>();
  if (access.isError)
    return (
      <ErrorState
        title="Couldn’t check Project access"
        variant="compact"
        onRetry={() => void access.refetch()}
      />
    );
  if (!operator) return null;
  if (agents.isLoading) return <SkeletonBlock />;
  if (!agents.isSuccess || agents.catalogState) {
    return (
      <ErrorState
        title="Couldn’t confirm shared Task agents"
        variant="compact"
        onRetry={() => void agents.refetch()}
      />
    );
  }
  const existing = sharedAgents(agents.data ?? [], project);
  const rows = saved && !existing.length ? [saved] : existing;
  if (rows.length)
    return (
      <>
        {rows.map((agent) => {
          const needsReview =
            (saved?.slug === agent.slug && !!saved.warnings?.length) ||
            ('execution' in agent && needsPolicyReview(agent));
          return (
            <PageRow
              key={agent.slug}
              title={agent.name}
              description="Shared Task agent"
              to={`/agents/${encodeURIComponent(agent.slug)}`}
              status={
                <StatusChip
                  role="status"
                  tone={needsReview ? 'caution' : 'neutral'}
                >
                  {needsReview ? 'Check setup' : 'Saved'}
                </StatusChip>
              }
            />
          );
        })}
        {saved?.warnings?.map((warning) => (
          <p key={warning} role="status">
            {warning}
          </p>
        ))}
      </>
    );
  async function checkProject() {
    const [preview, current, catalog] = await Promise.all([
      checkPreview(),
      access.refetch(),
      agents.refetch(),
    ]);
    return (
      preview &&
      current.isSuccess &&
      current.data.principalId === access.data?.principalId &&
      canSetUp(current.data, project) &&
      catalog.isSuccess &&
      !catalog.data.catalogState &&
      sharedAgents(catalog.data.agents, project).length === 0
    );
  }
  return (
    <>
      <PageRow
        title="Shared Task agent"
        description="Contributors can ask this agent and read its answers on shared Tasks."
        control={<Button onClick={() => setOpen(true)}>Set up</Button>}
      />
      {open && (
        <SetupDialog
          project={project}
          scope={scope}
          checkProject={checkProject}
          onClose={() => setOpen(false)}
          onSaved={setSaved}
        />
      )}
    </>
  );
}

function SetupDialog({
  project,
  scope,
  checkProject,
  onClose,
  onSaved,
}: {
  project: SetupProject;
  scope: Scope;
  checkProject: () => Promise<boolean>;
  onClose: () => void;
  onSaved: (agent: SavedAgent) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const models = useModelConnectionsQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    refetchOnMount: 'always',
  });
  const providers = localProviders(models.data ?? []);
  const [connection, setConnection] = useState('');
  const [model, setModel] = useState('');
  const provider = providers.find((row) => row.id === connection);
  const tags = localTags(provider);
  const initialName = `Task helper for ${project.name}`
    .slice(0, 100)
    .replace(/[\uD800-\uDBFF]$/, '');
  const [name, setName] = useState(initialName);
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { guard, DiscardModal } = useUnsavedGuard(
    !!connection || name !== initialName || prompt !== defaultPrompt,
  );
  const close = () => {
    if (!submitting.current) guard(onClose);
  };
  const tooLong =
    new TextEncoder().encode(prompt.trim()).byteLength > 32 * 1024;
  const valid =
    models.isSuccess &&
    !models.isFetching &&
    !!provider &&
    tags.includes(model) &&
    !!name.trim() &&
    !!prompt.trim() &&
    !tooLong &&
    // Reject unpaired surrogates before UTF-8 encoding can replace them.
    !/\p{Cs}/u.test(prompt) &&
    !/\p{Cs}/u.test(name);
  async function save() {
    if (!valid || submitting.current || !scope.isCurrent()) return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const [allowed, fresh] = await Promise.all([
        checkProject(),
        models.refetch(),
      ]);
      const selected = localProviders(fresh.data ?? []).find(
        (row) => row.id === connection,
      );
      if (!mounted.current || !scope.isCurrent()) return;
      if (
        !allowed ||
        !fresh.isSuccess ||
        !localTags(selected).includes(model)
      ) {
        setError(
          'Access or model choices changed. Review the setup and try again.',
        );
        return;
      }
      // AgentSpec checks both wire versions without preloading the Agent editor’s contracts.
      const spec = {
        name: name.trim(),
        prompt: prompt.trim(),
        project: project.slug,
        audience: {
          version: audienceVersion,
          kind: 'project-permission',
          permission: 'execute',
        },
        execution: {
          modelConnectionId: connection,
          modelId: model,
          sharedTurns: {
            version: sharedTurnsVersion,
            mode: 'model-only',
            allowedModelIds: [model],
          },
        },
      } satisfies AgentSpec;
      const { data, warnings } = await createAgentDetailed(
        scope.apiBase,
        spec,
        { requestScope: scope },
      ).finally(() => {
        // A lost reply can still mean the write succeeded.
        void client.invalidateQueries({ queryKey: ['agents'] });
      });
      if (!mounted.current || !scope.isCurrent()) return;
      const created = data as Partial<AgentSpec> & { slug?: string };
      const policy = created?.execution?.sharedTurns;
      if (
        typeof created?.slug !== 'string' ||
        !created.slug ||
        created.project !== project.slug ||
        created.audience?.version !== spec.audience.version ||
        created.audience.kind !== 'project-permission' ||
        created.audience.permission !== 'execute' ||
        created.execution?.modelConnectionId !== connection ||
        created.execution.modelId !== model ||
        policy?.version !== spec.execution.sharedTurns.version ||
        policy.mode !== 'model-only' ||
        policy.allowedModelIds?.length !== 1 ||
        policy.allowedModelIds[0] !== model
      ) {
        setError('Check the agent list before trying again.');
        return;
      }
      onSaved({ slug: created.slug, name: spec.name, warnings });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  const connections = (
    <InlineLink to="/customize/providers">Connections</InlineLink>
  );
  const refresh = (
    <Button
      variant="ghost"
      onClick={() => void models.refetch()}
      disabled={models.isFetching || pending}
    >
      Refresh models
    </Button>
  );
  return (
    <>
      <Dialog
        title="Shared Task agent"
        subtitle={`Contributors in ${project.name} can ask and refine answers on shared Tasks.`}
        closeLabel={pending ? undefined : 'Close shared Task agent setup'}
        onClose={close}
        dismissible={!pending}
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!valid || pending}
              pending={pending}
              pendingLabel="Creating…"
              onClick={() => void save()}
            >
              Create agent
            </Button>
          </>
        }
      >
        <div className="content-stack">
          {models.isLoading ? (
            <SkeletonBlock />
          ) : models.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn't load models"
              onRetry={() => void models.refetch()}
            />
          ) : providers.length === 0 ? (
            <Empty
              variant="compact"
              label="Connect Ollama"
              description={<>Enable local Ollama in {connections}.</>}
              action={refresh}
            />
          ) : (
            <>
              <Field label="Ollama connection" htmlFor={`${id}-provider`}>
                <Select
                  id={`${id}-provider`}
                  placeholder="Choose a local connection"
                  value={provider?.id ?? ''}
                  disabled={pending}
                  onChange={(event) => {
                    setConnection(event.target.value);
                    setModel('');
                  }}
                >
                  {providers.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {provider && tags.length === 0 ? (
                <Empty
                  variant="compact"
                  label="Set up a local model"
                  description={
                    <>
                      Install a model in Ollama and check the default in{' '}
                      {connections}.
                    </>
                  }
                  action={refresh}
                />
              ) : (
                <Field
                  label="Model"
                  htmlFor={`${id}-model`}
                  hint={
                    provider?.config.defaultModel !== undefined ? (
                      <>Change the default model in {connections}.</>
                    ) : undefined
                  }
                >
                  <Select
                    id={`${id}-model`}
                    placeholder="Choose a model"
                    value={tags.includes(model) ? model : ''}
                    disabled={!provider || pending}
                    onChange={(event) => setModel(event.target.value)}
                  >
                    {tags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Agent name" htmlFor={`${id}-name`}>
                <Input
                  id={`${id}-name`}
                  value={name}
                  maxLength={100}
                  disabled={pending}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field
                label="Instructions"
                hint="Shared answers may quote questions or instructions."
                htmlFor={`${id}-prompt`}
                error={
                  tooLong
                    ? 'Shorten the instructions to 32 KB or less.'
                    : undefined
                }
              >
                <Textarea
                  id={`${id}-prompt`}
                  rows={4}
                  value={prompt}
                  disabled={pending}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </Field>
              <span className="editor-hint">
                Station checks the local model for each request. Tools stay off.
              </span>
            </>
          )}
          {error && (
            <ErrorState
              variant="compact"
              title="Couldn’t confirm setup"
              description={error}
            />
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
