import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useTestAgentConnectionMutation } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  runtimeCatalogSourceLabel,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import { modelOptionLabel } from '../../utils/modelCapabilities';
import { describeStationFailure } from '../../utils/stationFailure';

const COLLAPSED_MODELS = 8;

export function EngineModels({
  connection,
  engineOn,
  disabled,
  onModelChange,
  feedback,
}: {
  connection: AgentConnectionView;
  engineOn: boolean;
  disabled: boolean;
  onModelChange: (id: string) => void;
  feedback: ReactNode;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const requestScope = useHostRequestAuthorityScope();
  const refresh = useTestAgentConnectionMutation({ requestScope });
  const catalogModels = runtimeCatalogVisibleModels(connection);
  const models = catalogModels.length
    ? catalogModels
    : (connection.capabilityInventory?.models ?? []);
  const source = connection.runtimeCatalog?.source ?? 'none';
  const modelId = String(connection.config.defaultModel ?? '');
  return (
    <PageSection
      title="Models"
      actions={
        <>
          {source !== 'none' && (
            <StatusChip tone="neutral">
              {runtimeCatalogSourceLabel(source)}
            </StatusChip>
          )}
          <Button
            size="sm"
            variant="secondary"
            pending={refresh.isPending}
            disabled={!requestScope || !engineOn || disabled}
            onClick={() => {
              if (requestScope?.isCurrent()) refresh.mutate(connection.id);
            }}
          >
            Refresh
          </Button>
        </>
      }
    >
      <div className="editor-field">
        <label className="editor-label" htmlFor={id}>
          Default model
        </label>
        <Select
          id={id}
          value={modelId}
          disabled={disabled}
          onChange={(event) => onModelChange(event.target.value)}
        >
          <option value="">Let the engine choose</option>
          {modelId && !models.some((model) => model.id === modelId) && (
            <option value={modelId}>{modelId} (not currently listed)</option>
          )}
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {modelOptionLabel(model, true)}
            </option>
          ))}
        </Select>
      </div>
      {feedback}
      {!engineOn && (
        <p className="editor-help">Turn this engine on to list its models.</p>
      )}
      {engineOn && models.length === 0 && (
        <p className="editor-help">
          {connection.runtimeCatalog?.reason || 'No models reported.'}
        </p>
      )}
      {models.length > 0 && (
        <div id={`${id}-models`} className="editor-row">
          {(expanded ? models : models.slice(0, COLLAPSED_MODELS)).map(
            (model) => (
              <Tag key={model.id}>{modelOptionLabel(model, true)}</Tag>
            ),
          )}
        </div>
      )}
      {models.length > COLLAPSED_MODELS && (
        <DisclosureToggle
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
          controls={`${id}-models`}
        >
          {expanded ? 'Show fewer' : `Show all ${models.length}`}
        </DisclosureToggle>
      )}
      {refresh.error && (
        <p className="editor-error" role="alert">
          Couldn’t refresh models. {describeStationFailure(refresh.error).body}
        </p>
      )}
    </PageSection>
  );
}
