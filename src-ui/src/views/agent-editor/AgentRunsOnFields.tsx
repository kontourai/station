import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { LockGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { runtimeCatalogVisibleModels } from '../../utils/execution';
import {
  SharedRequestsFix,
  sharedRequestsProblem,
} from '../project-settings/shared-requests-issue';
import { AgentEditorCredentialProfile } from './AgentEditorCredentialProfile';
import { AgentEditorEngineSelection } from './AgentEditorEngineSelection';
import {
  AgentEditorModelOptionsSection,
  deliversModelOptions,
} from './AgentEditorModelOptionsSection';
import { AgentEditorModelSection } from './AgentEditorModelSection';
import type { AgentEditorFormProps } from './types';

type RunsOnFieldsProps = Pick<
  AgentEditorFormProps,
  | 'form'
  | 'setForm'
  | 'locked'
  | 'engineKind'
  | 'appConfig'
  | 'isPlugin'
  | 'isLocked'
>;

export function AgentRunsOnFields(props: RunsOnFieldsProps) {
  const { form, setForm } = props;
  const policy = form.execution.sharedTurns;
  const locked = props.locked || !!policy;
  const { data: engines = [] } = useEngineConnectionsQuery();
  const connection = engines.find(
    (engine) => engine.id === form.execution.agentConnectionId,
  );
  const matrix = resolveEngineCapabilityMatrix(
    form.execution.agentConnectionId,
    connection,
  );
  const models = runtimeCatalogVisibleModels(connection);
  const modelSelectable = matrix.modelSelection.state !== 'unsupported';
  const displayName =
    connection?.name ?? engineDisplayLabel(matrix.engineId) ?? 'This engine';
  const station = props.engineKind === 'model';

  return (
    <div className="content-stack">
      {policy && (
        <SavedSharedModels
          key={form.slug}
          slug={form.slug}
          models={policy.allowedModelIds}
          project={
            props.isPlugin || form.slug === 'station' ? undefined : form.project
          }
        />
      )}
      <AgentEditorEngineSelection
        {...props}
        locked={locked}
        agentConnections={engines}
      />
      {station ? (
        <AgentEditorModelSection
          {...props}
          locked={locked}
          modelChoices={models}
          part="route"
        />
      ) : (
        <>
          <AgentEditorCredentialProfile
            form={form}
            setForm={setForm}
            locked={locked}
          />
          {deliversModelOptions({
            modelSelectable,
            models,
            selectedModelId: form.modelId,
          }) ? (
            <AgentEditorModelOptionsSection
              form={form}
              setForm={setForm}
              locked={locked}
              modelSelectable={modelSelectable}
              models={models}
            />
          ) : (
            <div className="content-stack">
              <p className="editor-hint">{displayName} chooses its model.</p>
              {!modelSelectable && form.modelId && (
                <p className="editor-hint">Saved model: {form.modelId}</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Whether shared requests can run, in the server's words when they can't. */
function SharedRequestsState({
  slug,
  project,
}: {
  slug: string;
  project?: string;
}) {
  const scope = useHostRequestAuthorityScope();
  const features = useFeaturePreviewsQuery(
    scope?.apiBase,
    // Someone may have changed this since the page was last open.
    { enabled: !!scope, refetchOnMount: 'always' },
    scope ?? undefined,
  );
  // The list follows connection changes. This Agent's own read may not.
  const issue = useAgentsQuery().data?.find(
    (agent) => agent.slug === slug,
  )?.sharedRequestsIssue;
  // A remembered answer can be wrong, and some advice here can't be undone.
  if (!features.isFetchedAfterMount) return null;
  if (features.isSuccess) {
    const feature = features.data?.find(
      ({ id }) => id === 'shared-task-agents',
    );
    // Missing means this Station doesn't offer it. If the preview is retired and
    // always on, it is missing too: change this then.
    if (!feature) return <>Shared requests aren't available on this Station.</>;
    // Nothing else can be changed until they are on, including turning this
    // Agent's own list off.
    if (!feature.enabled)
      return (
        <>
          Shared requests are off. Turn them on in{' '}
          <InlineLink to="/settings?view=feature-previews&highlight=feature-previews">
            Settings
          </InlineLink>
          .
        </>
      );
  }
  if (!issue) return null;
  return (
    <>
      {sharedRequestsProblem(issue)}{' '}
      <SharedRequestsFix issue={issue} project={project} />
    </>
  );
}

function SavedSharedModels({
  slug,
  models,
  project,
}: {
  slug: string;
  models: readonly string[];
  project?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="agent-page__shared-policy">
      <PageRow
        icon={<LockGlyph />}
        title="Shared Task models"
        description={
          <>
            <SharedRequestsState slug={slug} project={project} /> Engine and
            model locked.
          </>
        }
        control={
          <Button
            type="button"
            aria-controls={id}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? 'Hide' : 'View'} {models.length}{' '}
            {models.length === 1 ? 'model' : 'models'}
          </Button>
        }
      />
      <ul id={id} hidden={!open} className="agent-page__shared-models">
        {models.map((model) => (
          <li key={model}>
            <bdi>{model}</bdi>
          </li>
        ))}
      </ul>
      {open && project && (
        <InlineLink to={`/projects/${encodeURIComponent(project)}/edit#agents`}>
          Manage models in Project settings
        </InlineLink>
      )}
    </div>
  );
}
