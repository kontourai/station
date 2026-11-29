import {
  useEngineConnectionsQuery,
  useRecordNewChatDefaultMutation,
} from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import {
  selectChatReadyAgents,
  selectGlobalContextAgents,
} from '../../components/agent-selection-policy';
import { Button } from '../../components/Button';
import {
  aliasFoldedAway,
  newChatDefaultRow,
} from '../../components/modals/new-chat-modal-utils';
import { useAgents, useAgentsLoaded } from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useCatalogModelLabel } from '../../hooks/useCatalogModelLabel';
import { resolveAgentExecution } from '../../utils/execution';
import { log } from '../../utils/logger';

/**
 * "New chats start on …": the Agent Station has recorded as the default for
 * new chats, and why, with a way to change it. It reads what is stored. A
 * remembered or recent Agent in the composer can still outrank it for one
 * chat, so the line names the Station's default, not what every composer
 * shows. Nothing is shown until Station has recorded one.
 */
export function NewChatDefaultLine() {
  const id = useId();
  const config = useConfig();
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  const { data: agentConnections = [] } = useEngineConnectionsQuery();
  const { resolveModelLabel } = useCatalogModelLabel();
  const [choosing, setChoosing] = useState(false);
  const record = useRecordNewChatDefaultMutation({
    onSuccess: () => setChoosing(false),
    onError: (error) =>
      log.api('Failed to change the default for new chats:', error),
  });
  const stored = config?.newChatDefault;
  if (!stored || !agentsLoaded) return null;

  const global = selectGlobalContextAgents(agents);
  const folded = aliasFoldedAway(global);
  const choices = selectChatReadyAgents({
    agents: global,
    agentConnections,
  }).filter((agent) => !folded(agent));
  const rowSlug = newChatDefaultRow(global, stored.agent);
  const current = global.find((agent) => agent.slug === rowSlug);
  const canStart = choices.some((agent) => agent.slug === current?.slug);
  // The model, named as the composer chip names it, only when the Agent
  // records one; the engine's own default is not a model worth naming.
  // The composer chip's own fallback: the Agent's execution model, else the
  // model it records on itself.
  const modelId = current ? resolveAgentExecution(current).model : undefined;
  const modelLabel = modelId ? resolveModelLabel(modelId) : null;
  const named =
    current && modelLabel && modelLabel !== 'Default'
      ? `${current.name} · ${modelLabel}`
      : current?.name;

  return (
    <div className="customize-default">
      <p className="customize-default__line">
        {current ? (
          <>
            New chats start on <strong>{named}</strong>
            {!canStart
              ? ", which can't start right now."
              : stored.reason === 'first-signed-in'
                ? ' because it was signed in first.'
                : '.'}
          </>
        ) : (
          'The Agent new chats start on is no longer here.'
        )}
        {/* A no-break space keeps Change with the words before it, so a phone
            never leaves it alone on a line. */}
        &nbsp;
        {choices.length > 0 && !choosing ? (
          <button
            type="button"
            className="customize-default__change"
            onClick={() => setChoosing(true)}
          >
            Change
          </button>
        ) : null}
      </p>
      {choosing ? (
        <div className="customize-default__choose">
          <Field label="New chats start on" htmlFor={`${id}-agent`}>
            <Select
              id={`${id}-agent`}
              value={canStart ? current?.slug : ''}
              disabled={record.isPending}
              onChange={(event) => {
                const picked = choices.find(
                  (agent) => agent.slug === event.target.value,
                );
                if (picked)
                  record.mutate({ agent: picked.slug, reason: 'chosen' });
              }}
            >
              {canStart ? null : <option value="">Choose an Agent</option>}
              {choices.map((agent) => (
                <option key={agent.slug} value={agent.slug}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            size="sm"
            disabled={record.isPending}
            onClick={() => setChoosing(false)}
          >
            Cancel
          </Button>
          {record.isError ? (
            <p className="customize-default__error">
              Couldn't change it. Try again.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
