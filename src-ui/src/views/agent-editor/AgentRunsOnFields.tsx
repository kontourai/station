import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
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
  const { form, locked, setForm } = props;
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
      <AgentEditorEngineSelection {...props} agentConnections={engines} />
      {station ? (
        <AgentEditorModelSection
          {...props}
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
