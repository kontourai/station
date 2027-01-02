import { useState } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import {
  effortLabel,
  modelOptionLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import {
  type ApprovalSources,
  startApprovalControl,
} from '../chat-start/StartApprovalSummary';
import {
  MAX_START_MODELS,
  startModelEfforts,
} from '../chat-start/startChatSelection';

export function startModelKey(
  model: Pick<SelectableModel, 'id' | 'providerId' | 'executionAgentId'>,
  effort?: string,
): string {
  return JSON.stringify([
    model.executionAgentId,
    model.providerId,
    model.id,
    effort,
  ]);
}

export function startModelLabel(
  model: Pick<SelectableModel, 'executionAgentId' | 'engineName'> &
    (
      | { label: string }
      | Pick<SelectableModel, 'id' | 'originalId' | 'name' | 'catalogRoute'>
    ),
  effort?: string,
): string {
  const label = 'label' in model ? model.label : modelOptionLabel(model);
  return [
    label,
    model.executionAgentId ? model.engineName : undefined,
    effort ? effortLabel(effort) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

type AddedStartModel = SelectableModel & { effort?: string };

export const addedModelKey = (model: AddedStartModel) =>
  startModelKey(model, model.effort);

export function useSeveralModelChoices({
  agent,
  agents,
  offered,
  mainModel,
  mainEffort,
  approvalSources,
}: {
  agent: AgentData | undefined;
  agents: readonly AgentData[];
  offered: boolean;
  mainModel: Parameters<typeof startModelKey>[0];
  mainEffort?: string;
  approvalSources: ApprovalSources;
}) {
  const [extraModels, setExtraModels] = useState<AddedStartModel[]>([]);
  const [extraModelAgent, setExtraModelAgent] = useState(agent?.slug);
  if (extraModelAgent !== agent?.slug) {
    setExtraModelAgent(agent?.slug);
    setExtraModels([]);
  }

  const isBlocked = (model: SelectableModel, owner: AgentData) =>
    Boolean(
      approvalSources.pick &&
        !startApprovalControl(
          model.executionAgentId
            ? agents.find(({ slug }) => slug === model.executionAgentId)
            : owner,
          approvalSources.acpConnections,
        ).supported,
    );
  const mainModelKey = startModelKey(mainModel, mainEffort);
  const addedModels =
    offered && agent && extraModelAgent === agent.slug
      ? extraModels.filter((model) => addedModelKey(model) !== mainModelKey)
      : [];
  const addedModelBlocked = Boolean(
    agent && addedModels.some((model) => isBlocked(model, agent)),
  );

  return {
    addedModels,
    addedModelBlocked,
    addModel: {
      unavailableReason(model: SelectableModel, effort?: string) {
        const key = startModelKey(model, effort);
        if (
          key === mainModelKey ||
          addedModels.some((entry) => addedModelKey(entry) === key)
        )
          return 'Already chosen';
        if (agent && isBlocked(model, agent))
          return 'Cannot use these permissions';
      },
      onChoose(model: SelectableModel, effort?: string) {
        if (!agent || isBlocked(model, agent)) return;
        const key = startModelKey(model, effort);
        setExtraModels((models) => {
          const current = models.filter(
            (entry) => addedModelKey(entry) !== mainModelKey,
          );
          if (
            current.length + 1 >= MAX_START_MODELS ||
            current.some((entry) => addedModelKey(entry) === key)
          )
            return models;
          return [...current, { ...model, effort }];
        });
      },
    },
    removeModel(model: AddedStartModel) {
      const key = addedModelKey(model);
      setExtraModels((models) =>
        models.filter((entry) => addedModelKey(entry) !== key),
      );
    },
    validateAddedModels(
      requested: readonly AddedStartModel[],
      catalog: readonly SelectableModel[],
      owner: AgentData,
    ): { models: AddedStartModel[] } | { reason: string } {
      const models: AddedStartModel[] = [];
      for (const model of requested) {
        const current = catalog.find(
          (candidate) =>
            startModelKey(candidate) === startModelKey(model) &&
            candidate.available !== false,
        );
        if (
          !current ||
          (model.effort && !startModelEfforts(current).includes(model.effort))
        )
          return {
            reason: `${startModelLabel(model, model.effort)} is unavailable. Remove it to start.`,
          };
        if (isBlocked(current, owner))
          return { reason: 'Remove models that cannot use these permissions.' };
        models.push({ ...current, effort: model.effort });
      }
      return { models };
    },
  };
}
