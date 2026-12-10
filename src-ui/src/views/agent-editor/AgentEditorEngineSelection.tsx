import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { Select } from '@kontourai/ui/react';
import { EngineCapabilitySummary } from '../../components/acp-connections/EngineCapabilitySummary';
import { InfoTip } from '../../components/InfoTip';
import { navigationStore } from '../../contexts/navigation-store';
import {
  connectionStatusLabel,
  isAgentConnectionSelectable,
} from '../../utils/execution';
import { settingsDeepLinkUrl } from '../settings/settings-deep-link';
import type { AgentEditorFormProps, AgentFormData } from './types';

/** Creation-only branch state: Station, or an external engine not named yet. */
export type EngineKind = 'model' | 'cli';

/** The enabled engine connections a person may actually wrap. */
export function externalEngineOptions(
  agentConnections: ConnectionConfig[],
): ConnectionConfig[] {
  return agentConnections.filter((connection) => {
    if (connection.kind !== 'agent' || !connection.enabled) return false;
    if (!connection.capabilities.includes('agent-runtime')) return false;
    return (
      resolveEngineCapabilityMatrix(connection.id, connection).engineId !==
      'station'
    );
  });
}

/**
 * DESIGN.md §3.2 — the engine question, asked first, as peer engine rows.
 *
 * `engineKind` is a PROP, not a derivation, for one case the derivation
 * cannot express: during creation an external engine row is chosen
 * BEFORE any CLI is, and an absent `agentConnectionId` reads as Station
 * everywhere else in the codebase (`docs/design/agent-engine-unification.md`
 * §7.1) — so a derived answer would silently bounce the user back to the
 * model card the moment they picked the CLI branch. On a persisted agent the
 * caller passes the derived value and nothing changes.
 */
export function AgentEditorEngineSelection({
  form,
  setForm,
  locked,
  agentConnections,
  onEngineKindChange,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'> & {
  agentConnections: ConnectionConfig[];
  engineKind: EngineKind;
  onEngineKindChange: (kind: EngineKind) => void;
  /**
   * The selectable Station-engine connection to bind when "Use a model
   * connection" is chosen, or `''` when none is ready. Passing the id keeps
   * the model catalogue reachable (`runtimeCatalogVisibleModels`); `''` is
   * the persisted Station shape when there is nothing ready to name.
   */
  stationConnectionId: string;
}) {
  const boundConnectionId = form.execution.agentConnectionId;
  const boundConnection = agentConnections.find(
    (connection) => connection.id === boundConnectionId,
  );
  const isStationBound =
    resolveEngineCapabilityMatrix(boundConnectionId, boundConnection)
      .engineId === 'station';
  const cliOptions = externalEngineOptions(agentConnections);
  const selected = isStationBound ? '' : boundConnectionId;

  function bindEngine(value: string) {
    onEngineKindChange(value ? 'cli' : 'model');
    setForm((current: AgentFormData) => ({
      ...current,
      modelId: '',
      execution: {
        ...current.execution,
        agentConnectionId: value,
        modelConnectionId: '',
        credentialProfileRef: undefined,
        runtimeOptions: {},
        modelOptions: {},
      },
    }));
  }

  /**
   * The built-in Station Agent's engine is NOT an Agent field.
   * `AppConfig.builtinAgentEngineConnectionId` owns it, resolved per boot
   * against live readiness, and the record deliberately never carries the
   * result (`docs/design/agent-engine-unification.md` §7.1.1, archive#3662
   * delta). A picker here would have written a value no reader consults
   * and the write boundary drops — an engine choice that silently does
   * nothing. So this states where the setting lives instead of offering one.
   */
  if (isStationAgentIdentity(form.slug)) {
    return (
      <div className="editor-field">
        <div className="editor-label-row">
          <h3 id="agent-engine" className="agent-editor__section-title">
            Engine
          </h3>
          <InfoTip label="Engine capabilities">
            <p>The Station agent uses the engine chosen in Settings.</p>
            <EngineCapabilitySummary
              matrix={resolveEngineCapabilityMatrix(
                boundConnectionId,
                boundConnection,
              )}
              connectionName={
                isStationBound
                  ? 'Station'
                  : (boundConnection?.name ??
                    engineDisplayLabel(
                      resolveEngineCapabilityMatrix(
                        boundConnectionId,
                        boundConnection,
                      ).engineId,
                    ) ??
                    boundConnectionId)
              }
            />
          </InfoTip>
        </div>
        <output className="editor-readonly" aria-labelledby="agent-engine">
          {isStationBound
            ? 'Station'
            : (boundConnection?.name ??
              engineDisplayLabel(
                resolveEngineCapabilityMatrix(
                  boundConnectionId,
                  boundConnection,
                ).engineId,
              ) ??
              boundConnectionId)}
        </output>
        <span className="editor-hint">
          <button
            type="button"
            className="agent-editor__capability-banner-action"
            onClick={() =>
              navigationStore.navigate(
                settingsDeepLinkUrl({
                  // #2182: the row moved to Agent runs. The highlight is what
                  // makes this link self-healing, but the view is stated
                  // correctly anyway — a bare stale view is NOT healed.
                  view: 'agent-runs',
                  highlight: 'builtin-agent-engine',
                }),
              )
            }
          >
            Change it in Settings
          </button>
        </span>
      </div>
    );
  }

  return (
    <div className="editor-field">
      <label className="editor-label" htmlFor="ae-engine-selection">
        Engine
      </label>
      <Select
        id="ae-engine-selection"
        className="editor-select"
        value={selected}
        disabled={locked}
        onChange={(event) => bindEngine(event.target.value)}
      >
        <option value="">Station</option>
        {selected && !cliOptions.some(({ id }) => id === selected) && (
          <option value={selected} disabled>
            {boundConnection?.name ?? 'Unavailable engine'}
          </option>
        )}
        {cliOptions.map((connection) => (
          <option
            key={connection.id}
            value={connection.id}
            disabled={!isAgentConnectionSelectable(connection)}
          >
            {connection.name} · {connectionStatusLabel(connection.status)}
          </option>
        ))}
      </Select>
      {selected && !isAgentConnectionSelectable(boundConnection) && (
        <button
          type="button"
          className="agent-editor__capability-banner-action"
          onClick={() =>
            navigationStore.navigate(
              boundConnection
                ? `/customize/engines/${encodeURIComponent(boundConnection.id)}`
                : '/customize/engines',
            )
          }
        >
          Set up engine
        </button>
      )}
    </div>
  );
}
