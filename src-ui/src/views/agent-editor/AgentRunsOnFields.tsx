import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { LockGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { runtimeCatalogVisibleModels } from '../../utils/execution';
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
  | 'onEngineKindChange'
  | 'stationConnectionId'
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
  const station = props.engineKind === 'model' && matrix.engineId === 'station';

  return (
    <div className="content-stack">
      {policy && (
        <SavedSharedModels
          key={form.slug}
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

function SavedSharedModels({
  models,
  project,
}: {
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
        description="Shared Task agents preview · Engine and model locked."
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
