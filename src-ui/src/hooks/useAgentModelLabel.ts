import { catalogModelCapabilities } from '../settings/modelPickerSelection';
import {
  MODEL_NOT_REPORTED,
  modelIdentityLabel,
  modelOptionLabel,
  requestedEffortLabel,
  resolvedModelLabel,
  type SelectableModel,
} from '../utils/modelCapabilities';

export const AGENT_MODEL_LABEL = 'Agent & model';

export function selectAgentModelLabel({
  agent,
  engine,
  provider,
  modelId,
  models = [],
  providerId,
  runtimeOptions,
  model: reportedModel,
  effort: reportedEffort,
  fallback = AGENT_MODEL_LABEL,
}: {
  agent?: string;
  engine?: string;
  provider?: string;
  modelId?: string;
  models?: readonly SelectableModel[];
  providerId?: string;
  runtimeOptions?: Record<string, unknown>;
  model?: string;
  effort?: string;
  fallback?: string;
}) {
  const catalog = providerId
    ? models.filter(
        (option) => !option.providerId || option.providerId === providerId,
      )
    : models;
  const option = modelId
    ? catalog.find(
        (model) => model.id === modelId || model.originalId === modelId,
      )
    : undefined;
  const model = modelId ? modelIdentityLabel(modelId, catalog) : reportedModel;
  const knownModel = model === MODEL_NOT_REPORTED ? undefined : model;
  const effort = knownModel
    ? (reportedEffort ??
      requestedEffortLabel(
        catalogModelCapabilities(option, modelId, catalog),
        runtimeOptions,
      ))
    : undefined;
  const alias = resolvedModelLabel(option, catalog);
  const modelIdentity = alias
    ? `${option && modelOptionLabel(option)} → ${alias}`
    : ((option && modelOptionLabel(option)) ?? knownModel);
  const label =
    [agent, engine, knownModel].filter(Boolean).join(' · ') || fallback;
  const selection = [
    ...new Set([agent ?? engine, provider, knownModel]),
  ].filter(Boolean);
  if (effort) selection.push(`${effort.toLowerCase()} effort`);
  const accessibleName = selection.length
    ? `${AGENT_MODEL_LABEL}: ${selection.join(', ')}`
    : AGENT_MODEL_LABEL;
  const modelAndEffort = [model, effort].filter(Boolean).join(' · ');
  return {
    label,
    accessibleName,
    model,
    effort,
    option,
    modelIdentity,
    modelAndEffort,
  };
}

export const useAgentModelLabel = selectAgentModelLabel;
