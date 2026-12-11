import type { Skill } from '@kontourai/station-contracts/catalog';
import { resolveSkillCommandName } from '@kontourai/station-contracts/skill-command';
import { agentQueries } from '@kontourai/station-sdk';
import { runtimeCatalogSourceLabel } from '../utils/execution';
import { agentCommandSkills } from '../utils/skill-command-catalog';
import { describeStationFailure } from '../utils/stationFailure';
import { registerCommand } from './registry';

registerCommand(
  'compact',
  async ({ apiBase, chatState, sessionId, addEphemeralMessage }) => {
    if (!chatState.conversationId) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: 'Start a conversation before compacting its context.',
      });
      return;
    }
    try {
      const { compactConversation } = await import(
        '../hooks/useContextCompaction'
      );
      await compactConversation(apiBase, chatState.conversationId);
      addEphemeralMessage(sessionId, {
        role: 'system',
        content:
          'Compaction was requested. Its retained operation and transcript boundary show the outcome.',
      });
    } catch (error) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: describeStationFailure(error).body,
      });
    }
  },
);

// MCP command
registerCommand(
  'mcp',
  async ({
    chatState,
    queryClient,
    addEphemeralMessage,
    sessionId,
    agent,
    bindingStatus,
  }) => {
    try {
      const support = bindingStatus?.capabilityState;
      const agentSlug = agent?.slug || chatState.agentSlug;

      // No agent id yet: there is no tool list to read, so say we cannot
      // tell rather than fetching tools for an absent id.
      if (!support?.mcp || !agentSlug) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          // Same guard, two facts — see the note in `tools.ts`.
          content:
            support && agentSlug
              ? 'This chat’s agent doesn’t support MCP servers, so there are none to show.'
              : 'Station can’t tell yet what this chat’s agent can do. Try again in a moment.',
        });
        return;
      }

      const tools = await queryClient.fetchQuery(agentQueries.tools(agentSlug));

      const mcpServers = (
        [
          ...new Set(
            tools
              .map((t: any): string | null => {
                if (typeof t !== 'string' && typeof t.server === 'string') {
                  return t.server;
                }
                const name =
                  typeof t === 'string'
                    ? t
                    : t.originalName || t.name || t.id || '';
                return name.includes('_') ? name.split('_')[0] : null;
              })
              .filter((s: any): s is string => s !== null),
          ),
        ] as string[]
      ).sort();

      const content =
        mcpServers.length > 0
          ? `**MCP Servers (${mcpServers.length}):**\n\n${mcpServers.map((s: string) => `- ${s}`).join('\n')}`
          : 'No MCP servers loaded for this agent.';

      addEphemeralMessage(sessionId, { role: 'system', content });
    } catch (error) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `Couldn't load MCP servers. ${describeStationFailure(error).body}`,
      });
    }
  },
);

// The command that lists the commands. `/prompts` stays as an alias in the
// catalog's own row; this is the handler both words reach.
registerCommand(
  'commands',
  async ({ agent, addEphemeralMessage, sessionId, queryClient }) => {
    const sections: string[] = [];

    // Agent custom commands
    if (agent?.commands && Object.keys(agent.commands).length > 0) {
      const commandList = Object.values(agent.commands)
        .map((cmd: any) => {
          const params =
            cmd.params
              ?.map((p: any) => `${p.name}${p.required === false ? '?' : ''}`)
              .join(' ') || '';
          return `• **/${cmd.name}** ${params ? `\`${params}\`` : ''}\n  ${cmd.description || 'No description'}`;
        })
        .join('\n\n');
      sections.push(
        `**Custom Commands (${Object.keys(agent.commands).length})**\n\n${commandList}`,
      );
    }

    // The SAME derivation the composer's catalog uses, so this listing cannot
    // advertise a command the composer does not offer.
    const commandSkills = agentCommandSkills(
      queryClient.getQueryData<Skill[]>(['skills', 'local']),
      agent,
    );
    if (commandSkills.length > 0) {
      const list = commandSkills
        .map(
          (skill) =>
            `• **/${resolveSkillCommandName(skill)}** — ${skill.description || skill.name}`,
        )
        .join('\n');
      sections.push(`**Command Skills (${commandSkills.length})**\n\n${list}`);
    }

    addEphemeralMessage(sessionId, {
      role: 'system',
      content: [
        sections.length > 0
          ? sections.join('\n\n---\n\n')
          : 'No commands defined.',
        '[Manage command skills](/skills?filter=command)',
      ].join('\n\n'),
    });
  },
);

// Model command - override default by setting input and opening model selector
registerCommand(
  'model',
  async ({
    updateChat,
    sessionId,
    autocomplete,
    addEphemeralMessage,
    bindingStatus,
  }) => {
    const support = bindingStatus?.capabilityState;

    if (!support?.model_selection) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `Model selection is unavailable for this binding. Readiness: ${bindingStatus?.bindingReadiness ?? 'needs_configuration'}. Catalog: ${runtimeCatalogSourceLabel(bindingStatus?.catalogSource ?? 'none')}${bindingStatus?.catalogReason ? ` — ${bindingStatus.catalogReason}` : ''}`,
      });
      autocomplete.closeAll();
      updateChat(sessionId, { input: '' });
      return;
    }

    autocomplete.closeCommand();
    updateChat(sessionId, { input: '/model ' });
    autocomplete.openModel();
  },
);

// /new opens New chat, the same action as the dock's New chat button. There
// is no /clear: emptying the list on screen left the agent's memory and the
// stored transcript untouched, so it looked like a reset and was not one.
registerCommand(
  'new',
  async ({ autocomplete, addEphemeralMessage, sessionId }) => {
    autocomplete.closeAll();
    if (autocomplete.openNewChat) {
      autocomplete.openNewChat();
      return;
    }
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: 'Start a new chat from the chat panel.',
    });
  },
);

// Resume/Chat command — opens the "Open chat" modal
registerCommand('resume', async ({ autocomplete }) => {
  autocomplete.closeAll();
  autocomplete.openNewChat?.();
});

registerCommand('chat', async ({ autocomplete }) => {
  autocomplete.closeAll();
  autocomplete.openNewChat?.();
});

// Help command - list all available commands
registerCommand('help', async ({ addEphemeralMessage, sessionId }) => {
  const { getAllCommands } = await import('./registry');
  const names = [...getAllCommands(), 'usage'];
  const list = names
    .sort()
    .map((name) => `• **/${name}**`)
    .join('\n');
  addEphemeralMessage(sessionId, {
    role: 'system',
    content: `**Available Commands:**\n\n${list}\n\n_Use the slash menu for descriptions and runtime-specific commands._`,
  });
});
