import type { Skill } from '@kontourai/station-contracts/catalog';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { AgentMcpPrompt } from '@kontourai/station-contracts/mcp-prompts';
import { readProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import { resolveSkillCommandName } from '@kontourai/station-contracts/skill-command';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import {
  type ProviderCommandDescriptor,
  useAgentMcpPromptsQuery,
  useFeaturePreviewsQuery,
  useProviderCommandsQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo } from 'react';
import { useAgents } from '../contexts/AgentsContext';
import type { ChatUIState } from '../contexts/active-chats-state';
import { isUsageCommand, usageSlashCommand } from '../slashCommands/usage';
import type { BindingStatus } from '../utils/execution';
import {
  modelIdentityLabel,
  type SelectableModel,
} from '../utils/modelCapabilities';
import {
  agentCommandSkills,
  declaredSkillCommandWord,
  engineCommandAlias,
} from '../utils/skill-command-catalog';

export interface SlashCommand {
  cmd: string;
  description: string;
  aliases?: string[];
  hideAliases?: boolean;
  isCustom?: boolean;
  /** A `skill` row is a skill that declared itself runnable as a command. */
  source?: 'builtin' | 'custom' | 'acp' | 'skill' | 'mcp-prompt';
  handler?: (args: string[]) => void | Promise<void>;
  currentModel?: string;
}

export type SlashCommandAvailability =
  | { available: true }
  | { available: false; reason: string };

export interface CatalogSlashCommand extends SlashCommand {
  availability: SlashCommandAvailability;
}

type CommandSourceGroup = {
  source: NonNullable<SlashCommand['source']>;
  commands: SlashCommand[];
  gate?: { available: boolean; reason: string };
};

const NO_COMMANDS: ProviderCommandDescriptor[] = [];

const CAPABILITY_LABELS = {
  mcp: 'MCP capability',
  tool_execution: 'tool execution capability',
  model_selection: 'model selection capability',
} as const;

export function mergeSlashCommandSources(
  groups: CommandSourceGroup[],
  includeUnavailable = false,
): CatalogSlashCommand[] {
  return groups.flatMap((group) => {
    const availability: SlashCommandAvailability =
      group.gate?.available === false
        ? { available: false, reason: group.gate.reason }
        : { available: true };
    if (!availability.available && !includeUnavailable) return [];
    return group.commands.map((command) => ({
      ...command,
      source: group.source,
      availability,
    }));
  });
}

/** `Summarize a topic · <topic> [tone]` — what it does, then what it takes. */
export function mcpPromptCommandDescription(prompt: AgentMcpPrompt): string {
  const summary = prompt.description || prompt.title || prompt.name;
  const usage = prompt.arguments
    .map((argument) =>
      argument.required ? `<${argument.name}>` : `[${argument.name}]`,
    )
    .join(' ');
  return usage ? `${summary} · ${usage}` : summary;
}

export function useSlashCommands(
  agentSlug: string | null,
  chatState?: Pick<ChatUIState, 'model' | 'executionMode'> | null,
  bindingStatus?: BindingStatus,
  /**
   * The model catalog this chat can select from (#1536 review M5). Without it
   * the `/model` row named an unresolved engine default "Default" while the
   * composer pill and the dock header, reading the same rule WITH the catalog,
   * named the concrete model it resolves to — one rule, two answers, because
   * one caller withheld an input.
   */
  availableModels: readonly SelectableModel[] = [],
  /** The person is choosing a command right now. */
  menuOpen = false,
  chatDetailsCommands?: { canStartFresh: boolean },
) {
  const agents = useAgents();
  const { data: skills } = useSkillsQuery();
  const { data: previews } = useFeaturePreviewsQuery();
  const compactionPreview =
    previews?.some(
      (preview) => preview.id === 'context-compaction' && preview.enabled,
    ) === true;

  const currentAgent = agentSlug
    ? agents.find((a) => a.slug === agentSlug)
    : null;
  const isAcp = currentAgent?.engineConnectionType === 'acp';
  const engineCommands = useProviderCommandsQuery('acp', { enabled: isAcp });
  const { data: acpCommandData = NO_COMMANDS, refetch } = engineCommands;
  // An engine lists its commands only once it runs, so what was read when the
  // chat opened can be empty.
  useEffect(() => {
    if (menuOpen && isAcp) void refetch();
  }, [menuOpen, isAcp, refetch]);
  const engineConnectionId = currentAgent?.execution?.agentConnectionId;

  // #3284: prompts from the MCP servers in this agent's tool view. A Station
  // agent only — an ACP engine owns its own commands (above).
  //
  // #4405 (A34): and only an Agent the Station runtime actually runs. An
  // engine's default identity (`codex`, `claude`: `engineDefault`) and an
  // Agent bound to an engine connection are not in the runtime's agent set,
  // so the route answers 404 on every chat load for them — routine console
  // noise for a list that cannot exist.
  const runsOnStationRuntime =
    !!currentAgent &&
    !isAcp &&
    currentAgent.engineDefault !== true &&
    !currentAgent.execution?.agentConnectionId;
  const { data: mcpPromptListing } = useAgentMcpPromptsQuery(
    runsOnStationRuntime ? agentSlug : null,
    { staleTime: 60_000 },
  );

  const acpCommands = useMemo(
    () =>
      // Station lists the commands of every engine that runs.
      acpCommandData
        .filter(
          ({ connectionIds }) =>
            !engineConnectionId ||
            !connectionIds ||
            connectionIds.includes(engineConnectionId),
        )
        .map((command) => ({
          cmd: command.name.startsWith('/') ? command.name : `/${command.name}`,
          description:
            command.description || command.argumentHint || 'Engine command',
          isCustom: true,
          source: 'acp' as const,
        })),
    [acpCommandData, engineConnectionId],
  );

  const canStartFresh = chatDetailsCommands?.canStartFresh;
  const catalog = useMemo(() => {
    const currentModelId = chatState?.model || currentAgent?.model || '';
    // #1536 B5: the shared identity rule, not a fourth private table — this
    // one hardcoded five Claude 3 ids and handed back the raw id for
    // everything else.
    const modelDisplayName = modelIdentityLabel(
      currentModelId,
      availableModels,
    );
    const modelSource = chatState?.model
      ? chatState.model !== currentAgent?.model
        ? 'session override'
        : 'agent default'
      : currentAgent?.model
        ? 'agent default'
        : 'runtime not reported';
    const support = bindingStatus?.capabilityState ?? {
      system_prompt: true,
      mcp: false,
      tool_execution: false,
      model_catalog: false,
      model_selection: false,
    };

    const builtinCore: SlashCommand[] = [
      ...(compactionPreview &&
      currentAgent &&
      readProviderDurabilityProfile(
        resolveEngineCapabilityMatrix(
          currentAgent.execution?.agentConnectionId ??
            (currentAgent.engineConnectionType ? 'external' : undefined),
          {
            engineId: currentAgent.engineId,
            type: currentAgent.engineConnectionType,
          },
        ),
      )?.compaction.owner === 'station'
        ? [
            {
              cmd: '/compact',
              description: 'Retain a bounded model-generated context summary',
            },
          ]
        : []),
      {
        cmd: '/commands',
        aliases: ['/prompts'],
        description: 'List the commands available in this chat',
      },
      { cmd: '/new', description: 'Start a new chat' },
      usageSlashCommand,
      {
        cmd: '/help',
        description: 'List available commands in the transcript',
      },
      {
        cmd: '/resume',
        aliases: ['/chat'],
        description: 'Open a new or existing conversation',
      },
    ];

    const builtinMcp: SlashCommand[] = [
      {
        cmd: '/mcp',
        description: 'List MCP servers for this agent',
      },
    ];
    const builtinTools: SlashCommand[] = [
      {
        cmd: '/tools',
        description: 'Show available tools and auto-approved list',
      },
    ];
    const builtinModel: SlashCommand[] = [
      {
        cmd: '/model',
        // `modelIdentityLabel` never returns empty — it answers "Model not
        // reported" for an absent id itself — so the old `|| 'Model not
        // reported'` fallbacks were unreachable.
        description: `Select session model (${modelDisplayName} · ${modelSource})`,
        currentModel: modelDisplayName,
      },
    ];

    // A command is a SKILL that declared itself runnable, and an agent is
    // offered it either because the skill is global or because the agent
    // attached it (`agent.skills`) — the binding the editor writes. The
    // derivation this replaces read the authored record's own fields and never
    // the agent's, so attaching one to an agent changed nothing (CAT-R08).
    const skillCommands: SlashCommand[] = agentCommandSkills(
      skills,
      currentAgent,
    ).map((skill) => ({
      cmd: `/${resolveSkillCommandName(skill)}`,
      description: skill.description || skill.name,
      source: 'skill' as const,
    }));

    // A declaration that is not in EFFECT — a clash loser the server
    // disabled, a word nobody can type — stays visible in the catalog with
    // the server's own diagnostic as its reason, so Commands can say why
    // `/ship` is not this workspace's to type instead of the row silently
    // disappearing. Each is its own group: the diagnostic is per skill, and
    // a group's gate is the one availability story its rows share.
    const allSkills: Skill[] = skills ?? [];
    const disabledSkillGroups: CommandSourceGroup[] = allSkills
      .filter(
        (skill) =>
          skill.command &&
          !skill.command.enabled &&
          skill.commandDiagnostic &&
          declaredSkillCommandWord(skill),
      )
      .map((skill) => ({
        source: 'skill' as const,
        commands: [
          {
            cmd: `/${declaredSkillCommandWord(skill)}`,
            description: skill.description || skill.name,
            source: 'skill' as const,
          },
        ],
        gate: {
          available: false,
          reason: skill.commandDiagnostic as string,
        },
      }));

    const promptCommands: SlashCommand[] = (
      mcpPromptListing?.prompts ?? []
    ).map((prompt) => ({
      cmd: `/${prompt.command}`,
      description: mcpPromptCommandDescription(prompt),
      source: 'mcp-prompt' as const,
    }));

    const customCommands = currentAgent?.commands
      ? Object.values(currentAgent.commands).map((cmd: any) => ({
          cmd: `/${cmd.name}`,
          description: cmd.description || 'Custom command',
          isCustom: true,
          source: 'custom' as const,
        }))
      : [];

    if (canStartFresh !== undefined) {
      const modelCommand: SlashCommand = {
        cmd: '/model',
        description: 'Choose the model for your next message',
        hideAliases: true,
      };
      const commands: SlashCommand[] = [
        {
          cmd: '/usage',
          aliases: ['/stats'],
          description: 'Open this chat’s usage',
        },
        {
          cmd: '/tools',
          aliases: ['/mcp'],
          description: 'Open this chat’s tool servers',
        },
        ...(canStartFresh
          ? [{ cmd: '/fresh', description: 'Start fresh context' }]
          : []),
        {
          cmd: '/new',
          aliases: ['/resume', '/chat'],
          description: 'Start a new chat',
        },
        ...builtinCore.filter(({ cmd }) => cmd === '/compact'),
        {
          cmd: '/commands',
          aliases: ['/prompts', '/help'],
          description: 'List this chat’s commands',
        },
      ];
      const known = new Set(
        [modelCommand, ...commands].flatMap(({ cmd, aliases }) => [
          cmd,
          ...(aliases ?? []),
        ]),
      );
      const unknown = ({ cmd }: SlashCommand) => !known.has(cmd);
      // The chat's own commands keep the sources and gates the classic menu
      // has: the Agent's custom commands, admitted MCP prompts, and /model
      // only where the engine can select a model.
      return mergeSlashCommandSources(
        [
          {
            source: 'builtin',
            commands: commands.map((command) => ({
              ...command,
              hideAliases: true,
            })),
          },
          {
            source: 'builtin',
            commands: [modelCommand],
            gate: {
              available: support.model_selection,
              reason: `Requires ${CAPABILITY_LABELS.model_selection}`,
            },
          },
          {
            source: 'acp',
            commands: acpCommands.filter(unknown),
          },
          {
            source: 'custom',
            commands:
              agentSlug && currentAgent ? customCommands.filter(unknown) : [],
          },
          {
            source: 'skill',
            commands: skillCommands.filter(unknown),
          },
          ...disabledSkillGroups,
          {
            source: 'mcp-prompt',
            commands: promptCommands.filter(unknown),
            gate: {
              available:
                support.mcp ||
                chatState?.executionMode === EXECUTION_MODE.STATION,
              reason: `Requires ${CAPABILITY_LABELS.mcp}`,
            },
          },
        ],
        true,
      );
    }

    if (isAcp) {
      const own = new Set(
        [...customCommands, ...skillCommands].map(({ cmd }) =>
          cmd.toLowerCase(),
        ),
      );
      return mergeSlashCommandSources(
        [
          { source: 'builtin', commands: [usageSlashCommand] },
          { source: 'custom', commands: customCommands },
          { source: 'skill', commands: skillCommands },
          ...disabledSkillGroups,
          {
            source: 'acp',
            // The person's command keeps the word; the engine's own stays in
            // the menu under a name that always reaches the engine.
            commands: acpCommands
              .filter(({ cmd }) => !isUsageCommand(cmd))
              .map((command) =>
                own.has(command.cmd.toLowerCase())
                  ? { ...command, cmd: engineCommandAlias(command.cmd) }
                  : command,
              ),
          },
        ],
        true,
      );
    }

    const groups: CommandSourceGroup[] = [
      {
        source: 'builtin',
        commands: builtinMcp,
        gate: {
          available: support.mcp,
          reason: `Requires ${CAPABILITY_LABELS.mcp}`,
        },
      },
      {
        source: 'builtin',
        commands: builtinTools,
        gate: {
          available: support.tool_execution,
          reason: `Requires ${CAPABILITY_LABELS.tool_execution}`,
        },
      },
      {
        source: 'builtin',
        commands: builtinModel,
        gate: {
          available: support.model_selection,
          reason: `Requires ${CAPABILITY_LABELS.model_selection}`,
        },
      },
      { source: 'builtin', commands: builtinCore },
      {
        source: 'custom',
        commands: agentSlug && currentAgent ? customCommands : [],
      },
      { source: 'skill', commands: skillCommands },
      ...disabledSkillGroups,
      {
        source: 'mcp-prompt',
        commands: promptCommands,
        gate: {
          // Station expands an admitted prompt to text before sending a turn.
          available:
            support.mcp || chatState?.executionMode === EXECUTION_MODE.STATION,
          reason: `Requires ${CAPABILITY_LABELS.mcp}`,
        },
      },
    ];
    return mergeSlashCommandSources(groups, true);
  }, [
    agentSlug,
    compactionPreview,
    canStartFresh,
    acpCommands,
    availableModels,
    currentAgent,
    isAcp,
    mcpPromptListing,
    skills,
    bindingStatus,
    chatState?.executionMode,
    chatState?.model,
  ]);

  const commands = useMemo(
    () => catalog.filter((command) => command.availability.available),
    [catalog],
  );

  // Per-keystroke ACP argument autocomplete has no equivalent on
  // ProviderAdapterShape (no getCommandOptions-style method) after the
  // archive#149 orchestration-path cutover — accepted gap, filed as a follow-up
  // (see docs/guides/acp.md "Slash Commands"). The static command list
  // (acpCommands, above) is the only ACP command surface.
  return { commands, catalog };
}
