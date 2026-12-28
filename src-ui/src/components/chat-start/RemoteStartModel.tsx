import { useLayoutEffect } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useStationModelCatalog } from '../../hooks/useStationModelCatalog';
import type { SelectableModel } from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { ErrorState } from '../state';

/** A Station change clears the previous engine. Only a verified row can replace it. */
export default function RemoteStartModel({
  agent,
  environmentId,
  onChoose,
  onChoiceNeeded,
  onOpenAgents,
}: {
  agent: AgentData;
  environmentId: string;
  onChoose: (agent: AgentData, model: SelectableModel) => void;
  onChoiceNeeded: (needed: boolean) => void;
  onOpenAgents: (trigger: HTMLElement) => void;
}) {
  const catalog = useStationModelCatalog(agent, environmentId, false, true);
  const { models, stationName } = catalog;
  const available = models.filter((model) => model.available);
  const only = available.length === 1 ? available[0] : undefined;
  const needsChoice = available.length > 1;
  useLayoutEffect(() => {
    if (only) onChoose(agent, only);
  }, [agent, only, onChoose]);
  useLayoutEffect(() => {
    if (!needsChoice) return;
    onChoiceNeeded(true);
    return () => onChoiceNeeded(false);
  }, [needsChoice, onChoiceNeeded]);

  if (needsChoice || only) return null;
  if (catalog.error && !catalog.loading)
    return (
      <ErrorState
        variant="compact"
        title={`Couldn't load models from ${stationName}.`}
        action={
          <Button
            type="button"
            variant="ghost"
            tone="link"
            onClick={() => void catalog.retry()}
          >
            Try again
          </Button>
        }
      />
    );
  if (!catalog.unmatched && !catalog.profileExecutionAgentId)
    return (
      <span role="status" className="start-composer__start-reason">
        Checking models on {stationName}…
      </span>
    );

  const engine = catalog.engineName ?? agent.engineDisplayName ?? agent.name;
  const reason = catalog.unmatched
    ? `${agent.name} isn’t available on ${stationName}.`
    : models.length
      ? `No models are ready on ${stationName}.`
      : `${engine} on ${stationName} has no models. Set one up there.`;
  return (
    <p role="status" className="start-composer__alert">
      {reason}
      <Button
        type="button"
        variant="ghost"
        tone="link"
        aria-haspopup="dialog"
        onClick={(event) => onOpenAgents(event.currentTarget)}
      >
        Choose another agent
      </Button>
    </p>
  );
}
