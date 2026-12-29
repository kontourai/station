import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import type { AgentData } from '../../contexts/AgentsContext';
import type {
  ModelProviderOption,
  SelectableModel,
} from '../../utils/modelCapabilities';
import { connectionMayStart } from '../../utils/readiness-wait';
import {
  AGENT_NOT_SET_UP_LABEL,
  agentUnavailableReason,
} from '../agent-runnability';
import { resolveNewChatAgentEnable } from '../modals/new-chat-agent-enable';

// The picker and the dock need these when they draw their rows. The shared
// selection model runs on Home before either list is open.
/** Spoken when the server refused a row without saying why. */
export const NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK =
  'This agent is currently unavailable.';

/**
 * The short state a "not yet enabled" engine-default row reads as. Two words,
 * and a STATE rather than an instruction: the row's own Enable button already
 * carries the verb, so repeating it here would say the same thing twice.
 * Sibling vocabulary note: `workspacePaneAvailabilityPresentation.ts` labels
 * the analogous pane state "Setup needed"; that phrasing pairs with a
 * "Complete setup" action, whereas this row's action is "Enable".
 */
export const NEW_CHAT_AGENT_NOT_SET_UP_LABEL = AGENT_NOT_SET_UP_LABEL;

/**
 * How an unavailable picker row presents itself.
 *
 * `unavailableReason` is a server string written for API clients, the 400 body
 * on a refused turn, and delegation — the engine-default refusal alone is 249
 * characters, and five engine rows turned the picker into a wall of amber
 * prose that read as an explanation rather than a state. So the row's VISIBLE
 * treatment is chosen here:
 *   - `state`  — the row carries the machine-readable `enable` signal, so its
 *     condition is fully known ("no authored Agent yet"). Render the chip; the
 *     full sentence stays as the row's accessible description.
 *   - `reason` — anything else. The server's text is the only thing that knows
 *     what is wrong, so keep showing it, visually bounded to one line.
 *
 * `description` is always the complete text either way: nothing is truncated
 * in the DOM, only in pixels, so `aria-describedby` is unaffected.
 */
type NewChatAgentUnavailability =
  | { kind: 'state'; stateLabel: string; description: string }
  | { kind: 'reason'; description: string };

export function resolveNewChatAgentUnavailability(
  agent: Pick<
    AgentData,
    | 'available'
    | 'enable'
    | 'unavailableReason'
    | 'unavailableFix'
    | 'engineDisplayName'
  > &
    Partial<Pick<AgentData, 'name'>>,
): NewChatAgentUnavailability | undefined {
  if (agent.available !== false) return undefined;
  const description =
    agent.unavailableFix?.code === MODEL_PROVIDER_AMBIGUOUS_CODE
      ? MODEL_PROVIDER_AMBIGUOUS_SENTENCE
      : (agentUnavailableReason(agent) ?? NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK);
  return resolveNewChatAgentEnable(agent)
    ? {
        kind: 'state',
        stateLabel: NEW_CHAT_AGENT_NOT_SET_UP_LABEL,
        description,
      }
    : { kind: 'reason', description };
}

export function scheduleSelectedAgentVisibility(
  element: HTMLButtonElement | null,
  schedule: (callback: FrameRequestCallback) => number = requestAnimationFrame,
): number | null {
  if (!element) return null;
  return schedule(() => element.scrollIntoView({ block: 'nearest' }));
}

export function splitCwdBreadcrumb(path: string): {
  parent: string;
  separator: string;
  leaf: string;
} {
  const normalized = path === '/' ? path : path.replace(/\/+$/, '');
  const separatorIndex = normalized.lastIndexOf('/');
  if (separatorIndex < 0) {
    return { parent: '', separator: '', leaf: normalized };
  }
  if (normalized === '/') {
    return { parent: '', separator: '', leaf: '/' };
  }
  return {
    parent: normalized.slice(0, separatorIndex),
    separator: '/',
    leaf: normalized.slice(separatorIndex + 1),
  };
}

/**
 * The Model picker's provider rail: one entry per connection the Agent's
 * Models come from. The rail represents a connection, not whichever model
 * entry was last encountered; Station-mode choices are eligibility-filtered
 * in the selection hook, and external catalogs keep their own status.
 */
export function modelPickerProviders(
  models: SelectableModel[],
  modelConnections: ConnectionConfig[],
): ModelProviderOption[] {
  return Array.from(
    new Map(
      models
        .filter((model) => model.providerId)
        .map((model) => {
          const connection = modelConnections.find(
            (candidate) => candidate.id === model.providerId,
          );
          const available = connection
            ? connectionMayStart(connection)
            : model.available !== false;
          return [
            model.providerId!,
            {
              id: model.providerId!,
              name: model.providerName ?? model.providerId!,
              available,
              ...(!available
                ? {
                    detail:
                      model.unavailableReason ??
                      connection?.status ??
                      'Unavailable',
                  }
                : {}),
            },
          ];
        }),
    ).values(),
  );
}
