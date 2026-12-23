import { DEFAULT_GUARDRAILS } from '@kontourai/station-contracts/agent';
import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import { stationRuntimeAppliesStepLimit } from '@kontourai/station-contracts/config';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { useModelConnectionsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import { navigationStore } from '../../contexts/navigation-store';
import {
  connectionStatusLabel,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import {
  DefaultModelField,
  ProviderRegionField,
} from '../provider-settings/ProviderConnectionForm';
import { resolveStationModelBinding } from './agentsViewUtils';
import type { AgentEditorFormProps } from './types';

/**
 * Clearing every guardrail must clear the OBJECT, not leave `{}` behind: an
 * empty object is a saved value, and `buildAgentPayload` would ship it. This
 * is what the retired "Remove Guardrails" button did explicitly, done by
 * emptying the inputs instead.
 */
function normalizeGuardrails(
  next: NonNullable<AgentEditorFormProps['form']['guardrails']>,
) {
  return Object.values(next).some((value) => value !== undefined) ? next : null;
}

/**
 * DESIGN.md §3.3 — Station's controls inside the editor's one Model section.
 *
 * Its controls reuse the connection form's field implementations (P3/X6):
 * `DefaultModelField` and `ProviderRegionField` are the components the
 * they are imported rather than reimplemented. Their implementation names do
 * not add a Provider noun to the editor's user-facing copy.
 *
 * The three remaining controls are Station-engine run limits with no provider
 * form to belong to, so §3.3's rule applies — plainly named, proof recorded:
 *   • Temperature / Max tokens — `AgentSpec.guardrails`, read by the VoltAgent
 *     adapter when it builds the generation call (`voltagent-adapter.ts`
 *     `guardrails.temperature`/`maxTokens`).
 *   • Max steps — `AgentSpec.maxSteps`, the adapter's `maxSteps` bound on one
 *     turn's tool loop.
 * All three round-trip through `buildAgentPayload`. The heading they used to
 * sit under ("Advanced", then "Provider options") is gone: it described where
 * the developer put them, not what they do.
 */
export function AgentEditorModelSection({
  form,
  setForm,
  appConfig,
  locked,
  isPlugin,
  isLocked,
  modelChoices,
  maxStepsError,
  part = 'all',
}: Pick<
  AgentEditorFormProps,
  'form' | 'setForm' | 'appConfig' | 'locked' | 'isPlugin' | 'isLocked'
> & {
  modelChoices: Array<{ id: string; name: string }>;
  maxStepsError?: string;
  part?: 'route' | 'advanced' | 'all';
}) {
  const { data: modelConnections = [] } = useModelConnectionsQuery() as {
    data?: ConnectionConfig[];
  };
  const disabled = locked || !!(isPlugin && isLocked);
  const builtin = isStationAgentIdentity(form.slug);
  // archive#3747: the inventory route is LLM-capable by contract; enabled is
  // the only question left for this list to ask.
  const modelConnectionOptions = modelConnections.filter(
    (connection) => connection.enabled,
  );
  /**
   * The SAME answer Create is gated on (archive#3743). When this section says
   * a connection will serve the agent, Create is pressable; when it says why
   * one will not, that sentence is the reason Create is disabled. There is no
   * second opinion to drift from.
   */
  const binding = resolveStationModelBinding({
    modelConnectionId: form.execution.modelConnectionId,
    modelConnections,
    appConfig,
  });
  /**
   * The models to offer come from the MODEL connection that will serve them
   * when one is chosen — the engine connection's catalogue is only the
   * fallback for "use the app default". Reading the engine's catalogue in
   * both cases is how a Bedrock-only list appeared under a chosen OpenAI
   * connection.
   */
  const modelOptions =
    binding.kind === 'resolved' && binding.explicit
      ? runtimeCatalogVisibleModels(binding.connection)
      : modelChoices;

  return (
    <>
      {part !== 'advanced' && (
        <>
          <div className="editor-field">
            <label className="editor-label" htmlFor="ae-model-connection">
              Provider
            </label>
            <Select
              id="ae-model-connection"
              aria-describedby="ae-model-connection-hint"
              className="editor-select"
              value={form.execution.modelConnectionId}
              disabled={disabled}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  execution: {
                    ...current.execution,
                    modelConnectionId: event.target.value,
                  },
                }))
              }
            >
              <option value="">
                {binding.kind === 'resolved' && !binding.explicit
                  ? `Use the app default (${binding.connection.name})`
                  : 'Use the app default'}
              </option>
              {form.execution.modelConnectionId &&
                !modelConnectionOptions.some(
                  (connection) =>
                    connection.id === form.execution.modelConnectionId,
                ) && (
                  <option value={form.execution.modelConnectionId} disabled>
                    {form.execution.modelConnectionId} — unavailable
                  </option>
                )}
              {modelConnectionOptions.map((connection) => (
                <option
                  key={connection.id}
                  value={connection.id}
                  disabled={connection.status !== 'ready'}
                >
                  {connection.name} — {connectionStatusLabel(connection.status)}
                </option>
              ))}
            </Select>
            <span className="editor-hint" id="ae-model-connection-hint">
              The provider Station&apos;s engine uses for this agent.
            </span>
          </div>

          {modelConnectionOptions
            .filter((connection) => connection.status !== 'ready')
            .map((connection) => (
              <div
                className="agent-editor__capability-banner"
                role="status"
                key={connection.id}
              >
                {connection.readinessEvidence?.summary ??
                  `${connection.name} is ${connectionStatusLabel(connection.status)}.`}{' '}
                <button
                  type="button"
                  className="agent-editor__capability-banner-action"
                  onClick={() =>
                    navigationStore.navigate('/customize/providers')
                  }
                >
                  Fix {connection.name}
                </button>
              </div>
            ))}

          {binding.kind === 'unresolved' && (
            <div className="agent-editor__capability-banner" role="status">
              {binding.reason}{' '}
              <button
                type="button"
                className="agent-editor__capability-banner-action"
                onClick={() => navigationStore.navigate('/customize/providers')}
              >
                {modelConnectionOptions.length === 0
                  ? // archive#4521 LOW-1: matches CONNECTION_SECTIONS' own
                    // `addLabel` for the models section (connection-sections.ts)
                    // — the canonical copy for this action, not a second wording
                    // this file invented.
                    'Add provider'
                  : 'Open providers'}
              </button>
            </div>
          )}

          <DefaultModelField
            disabled={disabled}
            id="ae-model-id"
            label="Model"
            value={form.modelId}
            options={modelOptions}
            placeholder="Model id"
            hint="Leave blank to use the provider's own default."
            hintPlacement="tooltip"
            onChange={(modelId) =>
              setForm((current) => ({ ...current, modelId }))
            }
          />
        </>
      )}
      {part !== 'route' && (
        <>
          <ProviderRegionField
            id="ae-region"
            hintPlacement="tooltip"
            value={form.region}
            hint={
              appConfig?.region
                ? `Leave blank to use ${appConfig.region}.`
                : 'Leave blank to use the connection’s region.'
            }
            disabled={disabled}
            onChange={(region) =>
              setForm((current) => ({ ...current, region }))
            }
          />

          <div className="editor-field">
            <div className="editor-label-row">
              <label className="editor-label" htmlFor="ae-temperature">
                Temperature
              </label>
              <InfoTip label="Temperature">
                How varied the replies are. Higher is more varied.
              </InfoTip>
            </div>
            <input
              id="ae-temperature"
              type="number"
              className="editor-input"
              min="0"
              max="1"
              step="0.1"
              value={form.guardrails?.temperature ?? ''}
              placeholder={String(DEFAULT_GUARDRAILS.temperature ?? 0.7)}
              disabled={disabled}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  guardrails: normalizeGuardrails({
                    ...(current.guardrails ?? {}),
                    temperature: event.target.value
                      ? parseFloat(event.target.value)
                      : undefined,
                  }),
                }))
              }
            />
          </div>

          <div className="editor-field">
            <div className="editor-label-row">
              <label className="editor-label" htmlFor="ae-max-tokens">
                Longest reply
              </label>
              <InfoTip label="Longest reply">
                The most tokens one reply may use.
              </InfoTip>
            </div>
            <input
              id="ae-max-tokens"
              type="number"
              className="editor-input"
              min="1"
              value={form.guardrails?.maxTokens ?? ''}
              placeholder={String(DEFAULT_GUARDRAILS.maxTokens)}
              disabled={disabled}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  guardrails: normalizeGuardrails({
                    ...(current.guardrails ?? {}),
                    maxTokens: event.target.value
                      ? parseInt(event.target.value, 10)
                      : undefined,
                  }),
                }))
              }
            />
          </div>

          <div className="editor-field">
            <div className="editor-label-row">
              <label className="editor-label" htmlFor="ae-maxsteps">
                Steps per turn
              </label>
              <InfoTip label="Steps per turn">
                Limits model steps per VoltAgent turn. Strands and external
                engines use their own limits.
              </InfoTip>
            </div>
            <input
              id="ae-maxsteps"
              type="number"
              aria-invalid={!!maxStepsError}
              aria-describedby={maxStepsError ? 'ae-maxsteps-error' : undefined}
              min="1"
              max="100"
              step="1"
              className="editor-input"
              name="maxSteps"
              value={form.maxSteps}
              placeholder={
                !stationRuntimeAppliesStepLimit(appConfig?.runtime)
                  ? 'Unavailable on Strands'
                  : builtin
                    ? 'Set in Agent runs settings'
                    : 'Use fallback'
              }
              disabled={
                disabled ||
                builtin ||
                !stationRuntimeAppliesStepLimit(appConfig?.runtime)
              }
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  maxSteps: event.target.value,
                }))
              }
            />
            {maxStepsError && (
              <span id="ae-maxsteps-error" className="editor-error">
                {maxStepsError}
              </span>
            )}
          </div>
        </>
      )}
    </>
  );
}
