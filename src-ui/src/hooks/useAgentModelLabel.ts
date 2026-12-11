import { catalogModelCapabilities } from '../settings/modelPickerSelection';
import {
  MODEL_NOT_REPORTED,
  modelIdentityLabel,
  requestedEffortLabel,
  resolvedModelLabel,
  type SelectableModel,
} from '../utils/modelCapabilities';

export const AGENT_MODEL_LABEL = 'Agent & model';
export const ENGINE_MODEL_LABEL = 'Engine & model';
export const CURRENT_AGENT_LABEL = 'Current Agent';

export function selectAgentModelLabel({
  agent,
  modelId,
  models = [],
  providerId,
  runtimeOptions,
  model: reportedModel,
  effort: reportedEffort,
  fallback = AGENT_MODEL_LABEL,
}: {
  agent?: string;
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
    ? `${option?.name} → ${alias}`
    : (option?.name ?? knownModel);
  const label = [agent, knownModel].filter(Boolean).join(' · ') || fallback;
  const modelAndEffort = [model, effort].filter(Boolean).join(' · ');
  return { label, model, effort, option, modelIdentity, modelAndEffort };
}

export const useAgentModelLabel = selectAgentModelLabel;
