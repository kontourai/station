import type { Skill } from '@kontourai/station-contracts/catalog';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { resolveSkillCommandName } from '@kontourai/station-contracts/skill-command';
import { agentQueries } from '@kontourai/station-sdk';
import {
  getContextBreakdownEntries,
  perTurnCostUsd,
} from '../components/conversation-stats/utils';
import { escapeHtml } from '../highlight/shared';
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

// Stats command
registerCommand(
  'stats',
  async ({ sessionId, chatState, queryClient, addEphemeralMessage }) => {
    try {
      // Usage is recorded per agent conversation; without both ids there is
      // nothing to read yet.
      if (!chatState.conversationId || !chatState.agentSlug) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          content: `Messages: ${chatState.messages?.length ?? 0}. No usage recorded yet.`,
        });
        return;
      }

      const stats = await queryClient.fetchQuery(
        agentQueries.stats(chatState.agentSlug, chatState.conversationId),
      );

      // Cache honesty (archive#4196): this section renders the SAME wire
      // payload ConversationStatsModal renders, so it goes through the same
      // shared derivations — a summed or "(uncached)" figure appears only
      // when the provider's declared inclusivity backs it, cache rows render
      // only when reported, and an absent figure reads "Not reported", never
      // an invented zero (archive#3201). The shared usage modules are
      // dynamically imported to keep them out of the eager entry bundle;
      // `engineDisplayLabel` is imported statically because the entry already
      // ships it, and a dynamic import of an entry module only adds a
      // namespace object to the entry.
      const [
        {
          cacheInclusivePromptTokens,
          cacheInclusiveTotalTokens,
          providerPromptCacheInclusivity,
        },
        {
          conversationStatsMeasurementView,
          describeUnreportedMeasurements,
          enginesReportingTokensSeparately,
          formatMeasuredCostUsd,
          formatMeasuredTokens,
        },
      ] = await Promise.all([
        import('@kontourai/station-shared/usage-fold'),
        import('@kontourai/station-shared/usage-measurement'),
      ]);
      const usageProvider =
        stats.measurement?.source === 'engine-events'
          ? stats.measurement.provider
          : undefined;
      const tokenRows = (
        provider: string | undefined,
        figures: Parameters<typeof cacheInclusiveTotalTokens>[1],
      ) => {
        const promptSideTotal = cacheInclusivePromptTokens(provider, figures);
        const cacheInclusiveTotal = cacheInclusiveTotalTokens(
          provider,
          figures,
        );
        const inLabel =
          providerPromptCacheInclusivity(provider) === 'disjoint'
            ? 'In (uncached)'
            : 'In';
        return [
          `${inLabel}: <strong>${formatMeasuredTokens(figures.inputTokens)}</strong>`,
          ...(figures.cacheReadTokens !== undefined
            ? [
                `Cache read: <strong>${formatMeasuredTokens(figures.cacheReadTokens)}</strong>`,
              ]
            : []),
          ...(figures.cacheWriteTokens !== undefined
            ? [
                `Cache write: <strong>${formatMeasuredTokens(figures.cacheWriteTokens)}</strong>`,
              ]
            : []),
          ...(promptSideTotal !== undefined
            ? [
                `Prompt total: <strong>${promptSideTotal.toLocaleString()}</strong>`,
              ]
            : []),
          `Out: <strong>${formatMeasuredTokens(figures.outputTokens)}</strong>`,
          `Total: <strong>${formatMeasuredTokens(cacheInclusiveTotal ?? figures.totalTokens)}</strong>`,
        ].join('<br/>\n              ');
      };
      // #5389: several engines reported tokens, each on its own scale, so the
      // chat-wide token fields are absent and each engine gets its own rows.
      const perEngineTokens = enginesReportingTokensSeparately(stats);
      const consumptionNote = perEngineTokens
        ? 'Each engine counts tokens its own way, so there is no total across engines'
        : 'Tokens sent/received across all API calls';
      const consumptionRows = perEngineTokens
        ? perEngineTokens
            .map(
              (engine) =>
                `<div style="margin-bottom: 8px;"><strong>${escapeHtml(engineDisplayLabel(engine.provider) ?? engine.provider)}</strong><br/>
              ${tokenRows(engine.provider, engine)}</div>`,
            )
            .join('\n              ')
        : tokenRows(usageProvider, stats);
      // The modal's rules, so the two surfaces agree: the token section is
      // left out when no token figure was reported, the breakdown lists only
      // Station's own estimates that exist, and one sentence names what was
      // not reported.
      const tokensReported =
        perEngineTokens !== undefined ||
        [
          stats.inputTokens,
          stats.outputTokens,
          stats.totalTokens,
          stats.cacheReadTokens,
          stats.cacheWriteTokens,
        ].some((value) => value !== undefined);
      const breakdown = getContextBreakdownEntries(stats);
      const unreportedNote = describeUnreportedMeasurements(
        conversationStatsMeasurementView(stats),
        (provider) => engineDisplayLabel(provider),
      );

      const html = `
      <div style="font-family: var(--font-sans); font-size: var(--st-prose);">
        <strong style="font-size: var(--st-heading);">Conversation Statistics</strong><br/><br/>
        
        ${
          stats.contextWindowPercentage !== undefined
            ? `
        <details open style="margin-bottom: 12px;">
          <summary style="cursor: pointer; font-weight: 600; padding: 8px; background: var(--bg-secondary); border-radius: 4px; user-select: none;">
            Context Window Usage
          </summary>
          <div style="padding: 12px 8px;">
            <span style="color: var(--text-muted);">${stats.contextTokens !== undefined ? `${stats.contextTokens.toLocaleString()} tokens (all messages + system prompt + tools)` : 'As the engine reported it'}</span><br/>
            <div style="background: var(--bg-tertiary); height: 8px; border-radius: 4px; margin-top: 8px; overflow: hidden;">
              <div style="background: var(--meter-low); height: 100%; width: ${stats.contextWindowPercentage}%;"></div>
            </div>
            <span style="font-weight: 600; margin-top: 4px; display: inline-block;">${stats.contextWindowPercentage.toFixed(1)}%</span>
          </div>
        </details>
        `
            : ''
        }
        
        ${
          breakdown.length > 0
            ? `
        <details open style="margin-bottom: 12px;">
          <summary style="cursor: pointer; font-weight: 600; padding: 8px; background: var(--bg-secondary); border-radius: 4px; user-select: none;">
            Context Breakdown
          </summary>
          <div style="padding: 12px 8px;">
            <table style="width: 100%;">
              ${breakdown
                .map(
                  (entry) =>
                    `<tr><td>${entry.label}:</td><td style="text-align: right;">${entry.value.toLocaleString()}</td></tr>`,
                )
                .join('\n              ')}
            </table>
          </div>
        </details>
        `
            : ''
        }
        ${
          tokensReported
            ? `
        <details open style="margin-bottom: 12px;">
          <summary style="cursor: pointer; font-weight: 600; padding: 8px; background: var(--bg-secondary); border-radius: 4px; user-select: none;">
            Total LLM Consumption
          </summary>
          <div style="padding: 12px 8px;">
            <span style="color: var(--text-muted); font-size: var(--st-meta);">${consumptionNote}</span><br/>
            <div style="margin-top: 8px;">
              ${consumptionRows}
            </div>
          </div>
        </details>
        `
            : ''
        }
        
        <details style="margin-bottom: 12px;">
          <summary style="cursor: pointer; font-weight: 600; padding: 8px; background: var(--bg-secondary); border-radius: 4px; user-select: none;">
            Activity & Cost
          </summary>
          <div style="padding: 12px 8px;">
            <div style="margin-bottom: 12px;">
              <strong>Activity</strong><br/>
              Turns: <strong>${stats.turns || 0}</strong><br/>
              Tool Calls: <strong>${stats.toolCalls || 0}</strong>
            </div>
            <div>
              <strong>Cost</strong><br/>
              Total: <strong>${formatMeasuredCostUsd(stats.estimatedCost)}</strong><br/>
              Per Turn: <strong>${formatMeasuredCostUsd(perTurnCostUsd(stats))}</strong>
            </div>
          </div>
        </details>
        
        ${
          stats.modelStats && Object.keys(stats.modelStats).length > 0
            ? `
          <details style="margin-bottom: 12px;">
            <summary style="cursor: pointer; font-weight: 600; padding: 8px; background: var(--bg-secondary); border-radius: 4px; user-select: none;">
              Per-Model Breakdown
            </summary>
            <div style="padding: 12px 8px;">
              ${Object.entries(stats.modelStats)
                .map(
                  ([modelId, modelData]: [string, any]) => `
                <div style="margin-bottom: 12px; padding: 8px; background: var(--bg-tertiary); border-radius: 4px;">
                  <div style="font-family: var(--font-mono); font-size: var(--st-meta); margin-bottom: 8px;">${escapeHtml(modelId)}</div>
                  <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: var(--st-body);">
                    <div>
                      <strong>Consumed</strong><br/>
                      In: ${formatMeasuredTokens(modelData.inputTokens)}<br/>
                      Out: ${formatMeasuredTokens(modelData.outputTokens)}<br/>
                      Total: ${formatMeasuredTokens(modelData.totalTokens)}
                    </div>
                    <div>
                      <strong>Stats</strong><br/>
                      Turns: ${modelData.turns || 0}<br/>
                      Tool Calls: ${modelData.toolCalls || 0}<br/>
                      Cost: ${formatMeasuredCostUsd(modelData.estimatedCost)}
                    </div>
                  </div>
                </div>
              `,
                )
                .join('')}
            </div>
          </details>
        `
            : ''
        }
        ${
          unreportedNote
            ? `<div style="color: var(--text-muted); font-size: var(--st-meta); margin-bottom: 12px;">${escapeHtml(unreportedNote)}</div>`
            : ''
        }
      </div>
    `;

      addEphemeralMessage(sessionId, {
        role: 'system',
        content: html,
        contentType: 'html',
      });
    } catch (error) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `Error fetching stats: ${error}`,
      });
    }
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
  const names = getAllCommands();
  const list = names
    .sort()
    .map((name) => `• **/${name}**`)
    .join('\n');
  addEphemeralMessage(sessionId, {
    role: 'system',
    content: `**Available Commands:**\n\n${list}\n\n_Use the slash menu for descriptions and runtime-specific commands._`,
  });
});
