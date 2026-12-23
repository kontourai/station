import {
  externalToolPhrase,
  toolNamePhrase,
} from '@kontourai/station-contracts/engine-tool-phrases';
import { stationToolPhrase } from '@kontourai/station-contracts/station-tool-phrases';
import type { UnallowedCall } from '../../runtime/agents/unattended-principal-context.js';

/** "“Create issue” from github", in the words the chat uses for the tool. */
function toolWords({ toolName, serverId }: UnallowedCall): string {
  const station =
    serverId === 'station-control' && stationToolPhrase(toolName, 'pending');
  if (station) return `“${station}”`;
  if (!serverId)
    return `“${toolNamePhrase(toolName, 'pending') ?? toolName.replace(/[_-]+/g, ' ')}”`;
  // A name with no verb the phrases know is introduced as "Use …".
  const words = externalToolPhrase(
    { server: serverId, tool: toolName },
    'pending',
  ).replace(/^Use /, '');
  return `“${words}” from ${serverId}`;
}

/** Why the run stopped, for the person whose automation it is. */
export function unallowedToolMessage(call: UnallowedCall): string {
  return `Stopped: it wanted to ${
    call.command ? 'run a command' : `use ${toolWords(call)}`
  }, and nobody was there to allow it.`;
}
