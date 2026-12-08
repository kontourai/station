import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { PluginComponent } from '@kontourai/station-contracts/plugin';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { externalEngineOptions } from '../agent-editor/AgentEditorEngineSelection';

/** `''` is Station's own engine; anything else an engine connection id. */
export type AgentEngineChoices = Record<string, string>;

/**
 * #5995: the engine each contributed Agent that names none starts on: the
 * one the server offered (`component.engine.defaultConnectionId`), unless the
 * person picked another in the preview.
 */
export function initialAgentEngineChoices(
  components: readonly PluginComponent[],
): AgentEngineChoices {
  return Object.fromEntries(
    components.flatMap((component) =>
      component.type === 'agent' && component.engine
        ? [[component.id, component.engine.defaultConnectionId ?? '']]
        : [],
    ),
  );
}

/**
 * What the install request carries in `agentEngines`. An Agent left on a
 * Station's-engine default is omitted, so no choice is pinned for it and it
 * picks up an engine the person sets up later; skipped Agents are omitted.
 */
export function agentEnginesForInstall(
  components: readonly PluginComponent[],
  choices: AgentEngineChoices,
  skipped: ReadonlySet<string>,
): Record<string, string | null> {
  const chosen: Record<string, string | null> = {};
  for (const component of components) {
    if (component.type !== 'agent' || !component.engine) continue;
    if (skipped.has(`agent:${component.id}`)) continue;
    const value = choices[component.id] ?? '';
    if (value === '' && component.engine.defaultConnectionId === null) continue;
    chosen[component.id] = value === '' ? null : value;
  }
  return chosen;
}

/** The Engine picker under one Agent row of the install preview. */
export function InstallPreviewAgentEngine({
  agentId,
  value,
  disabled,
  onChange,
}: {
  agentId: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { data: connections = [] } = useEngineConnectionsQuery();
  const options = externalEngineOptions(
    connections as unknown as ConnectionConfig[],
  );
  const id = `install-preview-engine-${agentId}`;
  return (
    <div className="plugins__preview-agent-engine">
      <Field label="Engine" htmlFor={id}>
        <Select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">Station</option>
          {value && !options.some((connection) => connection.id === value) && (
            // The offered engine before the connection list has loaded.
            <option value={value}>{value}</option>
          )}
          {options.map((connection) => {
            const engineId = resolveEngineCapabilityMatrix(
              connection.id,
              connection,
            ).engineId;
            return (
              <option key={connection.id} value={connection.id}>
                {engineId === 'acp'
                  ? connection.name
                  : (engineDisplayLabel(engineId) ?? connection.name)}
              </option>
            );
          })}
        </Select>
      </Field>
    </div>
  );
}
