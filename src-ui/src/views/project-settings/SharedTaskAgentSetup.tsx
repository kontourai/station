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
import {
  createAgentDetailed,
  updateAgentRaw,
} from '@kontourai/station-sdk/client';
import { useOwnToolAccess } from '@kontourai/station-sdk/tool-library';
import { Field, Input, Select, Textarea } from '@kontourai/ui/react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import { InlineLink } from '../../components/InlineLink';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  SharedRequestsFix,
  sharedRequestsProblem,
} from './shared-requests-issue';

import './SharedTaskAgentSetup.css';

/** Same rule as the Agent editor's slug. Kept local so project settings do not
 * split the editor's helpers into a separate chunk loaded before Home paints. */
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export type SetupProject = Pick<ProjectConfig, 'id' | 'slug' | 'name'>;
type SavedAgent = { name: string; slug: string; warnings?: string[] };
type Review = { agent: EnrichedAgentProjection; principalId: string };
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
    policy.mode !== 'model-only' ||
    agent.sharedRequestsIssue !== undefined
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
// The server checks the live local tag on each request.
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

/**
 * Whether the Project's Station offers shared Task agents: it lists the
 * graduated entry as on where it serves them (personal hosts), and an older
 * Station lists its preview choice.
 */
function sharedAgentsServed(rows?: { id: string; enabled: boolean }[]) {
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
  if (
    !scope?.isCurrent() ||
    !previews.isSuccess ||
    !sharedAgentsServed(previews.data)
  )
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
        return result.isSuccess && !!sharedAgentsServed(result.data);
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
  const [review, setReview] = useState<Review>();
  const [turnedOff, setTurnedOff] = useState<string>();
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
  const rows =
    saved && !existing.length && agents.isFetching ? [saved] : existing;
  if (rows.length || review)
    return (
      <>
        {rows.map((agent) => {
          const justSaved = saved?.slug === agent.slug;
          const needsReview =
            (justSaved && !!saved.warnings?.length) ||
            ('execution' in agent && needsPolicyReview(agent));
          return (
            <PageRow
              key={agent.slug}
              className="page-row--control-inline shared-model-row"
              statusPlacement="label"
              title={agent.name}
              description={
                'sharedRequestsIssue' in agent && agent.sharedRequestsIssue
                  ? sharedRequestsProblem(agent.sharedRequestsIssue)
                  : 'Shared Task agent'
              }
              to={`/agents/${encodeURIComponent(agent.slug)}`}
              control={
                'definitionFingerprint' in agent &&
                agent.definitionFingerprint &&
                !agent.plugin &&
                agent.slug !== 'station' && (
                  <Button
                    onClick={() => {
                      if (justSaved && !needsReview) setSaved(undefined);
                      setReview({
                        agent: structuredClone(agent),
                        principalId: access.data!.principalId,
                      });
                    }}
                  >
                    Manage models
                  </Button>
                )
              }
              status={
                (justSaved || needsReview) && (
                  <StatusChip
                    role="status"
                    tone={needsReview ? 'caution' : 'neutral'}
                  >
                    {needsReview ? 'Check setup' : 'Saved'}
                  </StatusChip>
                )
              }
            />
          );
        })}
        {review && (
          <ManageModelsDialog
            project={project}
            scope={scope}
            review={review}
            issue={
              (
                existing.find(({ slug }) => slug === review.agent.slug) ??
                review.agent
              ).sharedRequestsIssue
            }
            checkProject={() => checkProject(review)}
            onClose={() => setReview(undefined)}
            onSaved={(off) => {
              setReview(undefined);
              if (off) setTurnedOff(review.agent.slug);
              setSaved(
                off
                  ? undefined
                  : { name: review.agent.name, slug: review.agent.slug },
              );
            }}
          />
        )}
        {saved &&
          rows.some((agent) => agent.slug === saved.slug) &&
          saved.warnings?.map((warning) => (
            <p key={warning} role="status">
              {warning}
            </p>
          ))}
      </>
    );
  async function checkProject(snapshot?: Review) {
    const [preview, current, catalog] = await Promise.all([
      checkPreview(),
      access.refetch(),
      agents.refetch(),
    ]);
    return (
      preview &&
      current.isSuccess &&
      current.data.principalId ===
        (snapshot?.principalId ?? access.data?.principalId) &&
      canSetUp(current.data, project) &&
      catalog.isSuccess &&
      !catalog.data.catalogState &&
      (snapshot
        ? sharedAgents(catalog.data.agents, project).some(
            (row) =>
              !row.plugin &&
              row.slug === snapshot.agent.slug &&
              row.definitionFingerprint ===
                snapshot.agent.definitionFingerprint &&
              hashKey([row.execution]) === hashKey([snapshot.agent.execution]),
          )
        : sharedAgents(catalog.data.agents, project).length === 0)
    );
  }
  // A missing policy alone cannot distinguish a former helper from any
  // other Project agent. Only label a confirmed turn-off in this session.
  const retained = agents.data?.find(
    (agent) => agent.slug === turnedOff && agent.project === project.slug,
  );
  return (
    <>
      <PageRow
        title={retained?.name ?? 'Shared Task agent'}
        to={retained && `/agents/${encodeURIComponent(retained.slug)}`}
        statusPlacement="label"
        status={
          retained && <StatusChip role="status">Shared requests off</StatusChip>
        }
        className="page-row--control-inline shared-model-row"
        description={
          retained
            ? 'Set up a new agent. Past answers stay available.'
            : 'Contributors can ask this agent and read its answers on shared Tasks.'
        }
        control={<Button onClick={() => setOpen(true)}>Set up</Button>}
      />
      {open && (
        <SetupDialog
          agents={agents.data ?? []}
          project={project}
          scope={scope}
          checkProject={checkProject}
          onClose={() => setOpen(false)}
          onSaved={(agent) => {
            setOpen(false);
            setSaved(agent);
          }}
        />
      )}
    </>
  );
}

function ManageModelsDialog({
  project,
  scope,
  review,
  issue,
  checkProject,
  onClose,
  onSaved,
}: {
  project: SetupProject;
  scope: Scope;
  review: Review;
  /** From the current catalog, not the reviewed copy. */
  issue: EnrichedAgentProjection['sharedRequestsIssue'];
  checkProject: () => Promise<boolean>;
  onClose: () => void;
  onSaved: (off: boolean) => void;
}) {
  const client = useQueryClient();
  const choiceId = useId();
  const { agent, principalId } = review;
  const execution = agent.execution!;
  const original = execution.sharedTurns!.allowedModelIds;
  const models = useModelConnectionsQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    refetchOnMount: 'always',
  });
  const unsupported =
    execution.agentConnectionId !== undefined ||
    execution.credentialProfileRef != null ||
    !!execution.runtimeOptions ||
    !!execution.modelOptions;
  const connection = (rows: ModelConnectionConfig[]) =>
    unsupported
      ? undefined
      : localProviders(rows).find(
          (row) => row.id === execution.modelConnectionId,
        );
  const provider = models.isSuccess ? connection(models.data ?? []) : undefined;
  const tags = localTags(provider);
  const [selected, setSelected] = useState(() => new Set(original));
  const choices = [...new Set([...original, ...selected, ...tags])];
  const dirty =
    selected.size !== original.length ||
    original.some((id) => !selected.has(id));
  const [confirm, setConfirm] = useState(false);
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
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const close = () => {
    if (!submitting.current) guard(onClose);
  };
  const valid =
    dirty &&
    selected.size > 0 &&
    selected.size <= 160 &&
    !models.isFetching &&
    [...selected].every((id) => tags.includes(id));
  async function save(off: boolean) {
    if ((!off && !valid) || submitting.current || !scope.isCurrent()) return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const [allowed, fresh] = await Promise.all([
        checkProject(),
        off ? undefined : models.refetch(),
      ]);
      if (!mounted.current || !scope.isCurrent()) return;
      if (!allowed) {
        setError('Access or agent settings changed. Reopen shared models.');
        return;
      }
      const allowedModelIds = off
        ? null
        : choices.filter((id) => selected.has(id));
      if (allowedModelIds) {
        const available = fresh?.isSuccess
          ? localTags(connection(fresh.data ?? []))
          : [];
        if (!allowedModelIds.every((id) => available.includes(id))) {
          setError('Model choices changed. Check your selection.');
          return;
        }
      }
      const result = (await updateAgentRaw(
        scope.apiBase,
        agent.slug,
        {
          editorSave: {
            sharedTaskModels: {
              projectId: project.id,
              project: project.slug,
              principalId,
              definitionFingerprint: agent.definitionFingerprint,
              expectedExecution: execution,
              allowedModelIds,
            },
          },
        },
        { requestScope: scope },
      ).finally(() => {
        void client.invalidateQueries({ queryKey: ['agents'] });
      })) as Partial<AgentSpec>;
      if (!mounted.current || !scope.isCurrent()) return;
      const { sharedTurns, ...personal } = execution;
      const expected = allowedModelIds
        ? { ...personal, sharedTurns: { ...sharedTurns, allowedModelIds } }
        : personal;
      if (
        result?.project !== project.slug ||
        hashKey([result.execution]) !== hashKey([expected])
      ) {
        setError('Reopen shared models to check what was saved.');
        return;
      }
      onSaved(off);
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <Dialog
        title="Shared Task models"
        subtitle={`${agent.name}. Changes cancel queued requests. Active requests may finish.`}
        closeLabel={pending ? undefined : 'Close shared models'}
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
              pending={pending && !confirm}
              pendingLabel="Saving…"
              onClick={() => void save(false)}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="content-stack">
          <PageRow
            className="page-row--control-inline shared-model-row"
            title={provider?.name ?? 'Local models'}
            description={
              issue ? (
                <>
                  {sharedRequestsProblem(issue)}{' '}
                  <SharedRequestsFix issue={issue} managing />
                </>
              ) : !models.isSuccess ? undefined : !tags.length ? (
                <>
                  Can't find these models. Check Ollama in{' '}
                  <InlineLink to="/customize/providers">Providers</InlineLink>.
                </>
              ) : provider?.config.defaultModel !== undefined ? (
                <>
                  Only the default model can be used. Change it in{' '}
                  <InlineLink to="/customize/providers">Providers</InlineLink>.
                </>
              ) : undefined
            }
            control={
              <Button
                variant="ghost"
                disabled={pending || models.isFetching}
                onClick={() => {
                  void models.refetch();
                  void client.invalidateQueries({ queryKey: ['agents'] });
                }}
              >
                Refresh
              </Button>
            }
          />
          {models.isLoading ? (
            <SkeletonBlock />
          ) : (
            models.isError && (
              <ErrorState
                variant="compact"
                title="Couldn’t check local models"
                onRetry={() => void models.refetch()}
              />
            )
          )}
          <div>
            {choices.map((id, index) => {
              const inputId = `${choiceId}-${index}`;
              const available = tags.includes(id);
              const checked = selected.has(id);
              return (
                <PageRow
                  key={id}
                  className="page-row--control-inline shared-model-row shared-model-row--choice"
                  title={
                    <label htmlFor={inputId}>
                      <bdi>{id}</bdi>
                    </label>
                  }
                  description={
                    !available && !models.isLoading ? 'Unavailable' : undefined
                  }
                  control={
                    <Checkbox
                      id={inputId}
                      checked={checked}
                      disabled={
                        pending ||
                        (!checked && (!available || selected.size >= 160))
                      }
                      onChange={(include) => {
                        const next = new Set(selected);
                        if (include) next.add(id);
                        else next.delete(id);
                        setSelected(next);
                        setError(undefined);
                      }}
                    />
                  }
                />
              );
            })}
          </div>
          {error && !confirm && (
            <ErrorState
              variant="compact"
              title="Couldn’t confirm changes"
              description={error}
            />
          )}
          <PageRow
            className="page-row--control-inline"
            title="Shared requests"
            description="Your personal model stays the same."
            control={
              <Button
                variant="danger"
                disabled={pending}
                onClick={() => {
                  setConfirm(true);
                  setError(undefined);
                }}
              >
                Turn off…
              </Button>
            }
          />
        </div>
      </Dialog>
      <ConfirmModal
        isOpen={confirm}
        variant="danger"
        title="Turn off shared requests?"
        message={`New and waiting requests for ${agent.name} will stop. Work in progress may continue.`}
        details="You can't turn shared requests back on for this agent. Its audience and past answers stay in place."
        confirmLabel="Turn off"
        onCancel={() => {
          if (!submitting.current) {
            setConfirm(false);
            setError(undefined);
          }
        }}
        onConfirm={() => void save(true)}
        pending={pending}
        error={error}
      />
      <DiscardModal />
    </>
  );
}

function suggestedName(project: SetupProject, occupied: Set<string>) {
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : ` ${number}`;
    const base = `Task helper for ${project.name}`
      .slice(0, 100 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd();
    const name = base + suffix;
    if (!occupied.has(slugify(name))) return name;
  }
}

function SetupDialog({
  agents,
  project,
  scope,
  checkProject,
  onClose,
  onSaved,
}: {
  agents: EnrichedAgentProjection[];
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
  const occupied = new Set(
    agents.flatMap((agent) => [agent.slug, slugify(agent.name)]),
  );
  const [initialName] = useState(() => suggestedName(project, occupied));
  const [name, setName] = useState(initialName);
  const slug = slugify(name);
  const nameError =
    !slug && name.trim()
      ? 'Include a letter from A to Z or a number.'
      : occupied.has(slug)
        ? 'Choose a different agent name.'
        : undefined;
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
    !nameError &&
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
    <InlineLink to="/customize/providers">Providers</InlineLink>
  );
  const refresh = (
    <Button
      variant="ghost"
      onClick={() => void models.refetch()}
      disabled={models.isFetching || pending}
    >
      Refresh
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
              <Field
                label="Agent name"
                error={nameError}
                htmlFor={`${id}-name`}
              >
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
