import type { Skill } from '@kontourai/station-contracts/catalog';
import type { AgentMcpPromptListing } from '@kontourai/station-contracts/mcp-prompts';
import type { useRunSkill, useSkillDetailReader } from '@kontourai/station-sdk';
import { agentMcpPromptsQueryKey } from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import type { useActiveChatActions } from '../contexts/ActiveChatsContext';
import type { useAgents } from '../contexts/AgentsContext';
import type { ChatUIState } from '../contexts/active-chats-state';
import type { BindingStatus } from '../utils/execution';
import {
  engineCommandLine,
  findMatchingSkillCommand,
  isPersonCommand,
  typedCommandWord,
} from '../utils/skill-command-catalog';
import {
  assignSkillVariableArgs,
  expandCommandTemplate,
  parseShellWords,
  substituteSkillVariables,
} from '../utils/skill-commands';
import { describeStationFailure } from '../utils/stationFailure';
import { loadSlashCommands } from './load';
import {
  type SlashCommandContext as CommandContext,
  getAllCommands,
  getCommand,
} from './registry';

export type SlashCommandContext = {
  onInputCleared?: () => void;
  availableModels?: Array<{
    id: string;
    name: string;
    originalId?: string;
  }>;
  bindingStatus?: BindingStatus;
  autocomplete: {
    openModel: () => void;
    /** The surface's New chat action; absent where there is none. */
    openNewChat?: () => void;
    closeCommand: () => void;
    closeAll: () => void;
  };
};

interface DispatchDependencies {
  apiBase: string;
  chatState: ChatUIState;
  agents: ReturnType<typeof useAgents>;
  updateChat: ReturnType<typeof useActiveChatActions>['updateChat'];
  /** Takes the command's line out of the composer, and nothing typed since. */
  takeLine: () => void;
  addEphemeralMessage: ReturnType<
    typeof useActiveChatActions
  >['addEphemeralMessage'];
  queryClient: QueryClient;
  runSkillMutation: ReturnType<typeof useRunSkill>;
  readSkillDetail: ReturnType<typeof useSkillDetailReader>;
}

export async function dispatchSlashCommand(
  sessionId: string,
  command: string,
  context: SlashCommandContext,
  dependencies: DispatchDependencies,
) {
  const {
    apiBase,
    chatState,
    agents,
    takeLine,
    updateChat,
    addEphemeralMessage: addNotice,
    queryClient,
    runSkillMutation,
    readSkillDetail,
  } = dependencies;
  // Everything a command prints answers what the person just typed, so it
  // goes when they send again (`EphemeralEnd` 'next-send').
  const addEphemeralMessage: CommandContext['addEphemeralMessage'] = (
    id,
    message,
  ) => addNotice(id, { ...message, endsWhen: 'next-send' });
  // A command that runs takes its line out of the composer. One that does
  // not run leaves the line where it is, so the person can correct it.
  const cleanup = () => {
    takeLine();
    context.autocomplete.closeAll();
  };
  const keepLine = () => context.autocomplete.closeAll();
  const agent = agents.find((a) => a.slug === chatState.agentSlug);
  // An Agent on a saved ACP connection takes a slash command as engine text,
  // whichever provider runs its chat (`acp`, or `opencode` behind its Feature
  // Preview): the connection's type stays `acp`. The person's own command
  // comes first, there as everywhere; `/engine:<name>` still reaches the
  // engine's. Without such an Agent, step 4 decides; it forwards only for
  // Claude and Codex.
  const engineLine = engineCommandLine(command);
  const skills = queryClient.getQueryData<Skill[]>(['skills', 'local']);
  if (
    agent?.engineConnectionType === 'acp' &&
    !isPersonCommand(typedCommandWord(command), agent, skills)
  ) {
    cleanup();
    return engineLine ?? command;
  }
  if (
    engineLine &&
    (chatState.provider === 'claude' || chatState.provider === 'codex') &&
    // Never `/clear`: see below.
    typedCommandWord(engineLine) !== 'clear'
  ) {
    cleanup();
    return engineLine;
  }

  // ONE shell-style parse of the whole line (a whitespace
  // split broke quoted values). The command word is readable even when a
  // later quote never closes, so the ACP passthrough and the parse-error
  // bail can both name the command the user typed.
  const parsed = parseShellWords(command.slice(1).trim());
  const words = parsed.ok ? parsed.words : [];
  const cmd = (
    words[0] ??
    command.slice(1).trim().split(/\s+/)[0] ??
    ''
  ).toLowerCase();
  const args = words.slice(1);

  // A line the parser cannot read is never dispatched anywhere — not to
  // a skill, a builtin, or the model — the user reads why instead.
  if (!parsed.ok) {
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: `Could not read ${command}: ${parsed.error}`,
    });
    keepLine();
    return true;
  }

  const authored =
    agent?.commands && Object.hasOwn(agent.commands, cmd)
      ? agent.commands[cmd]
      : undefined;
  if (authored) {
    const params = authored.params ?? [];
    const refuse = (reason: string) => {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `/${cmd} didn’t run. ${reason}`,
      });
      keepLine();
      return true;
    };
    if (args.length > params.length) {
      return refuse(
        params.length === 0
          ? 'This command takes no arguments'
          : `Use at most ${params.length} argument${params.length === 1 ? '' : 's'}. Quote a value that contains spaces`,
      );
    }

    const values = new Map<string, string>();
    const missing: string[] = [];
    params.forEach((param, index) => {
      const value = args[index] || param.default || '';
      if (param.required && !value.trim()) missing.push(param.name);
      if (!values.has(param.name)) values.set(param.name, value);
    });
    if (missing.length)
      return refuse(`Enter a value for ${missing.join(', ')}`);

    cleanup();
    return expandCommandTemplate(authored.prompt, values);
  }

  // 2. Check command skills
  const match = findMatchingSkillCommand(skills, cmd, agent);
  if (match) {
    // The listing carries no bodies, so the text is read here — through
    // the same cache entry the editor fills, so a second `/command` in
    // the session costs nothing. A failed read must not send the raw
    // `/command` to the model as if it were a message.
    let skill: Skill;
    try {
      skill = await readSkillDetail(match.name);
    } catch (error) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `Could not read /${cmd}: ${describeStationFailure(error).body}`,
      });
      keepLine();
      return true;
    }
    // Variable substitution is the SAME derivation the Test modal runs
    // (`substituteSkillVariables`), fed by the ONE arg parser
    // (`assignSkillVariableArgs`): `name=value` words assign
    // by name — so an earlier variable can keep its default while a later
    // required one is supplied — and the remaining words fill the
    // unnamed variables in declaration order. A variable left with
    // neither a value nor a usable default is REJECTED — named in an
    // error the user reads, never silently substituted with an empty
    // string.
    const argAssignment = assignSkillVariableArgs(skill.variables ?? [], args);
    if (!argAssignment.ok) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `/${cmd}: ${argAssignment.error} — nothing was sent`,
      });
      keepLine();
      return true;
    }
    const substitution = substituteSkillVariables(
      skill.body ?? '',
      skill.variables ?? [],
      argAssignment.provided,
    );
    if (!substitution.ok) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: `/${cmd} needs a value for ${substitution.missing.map((name) => `{{${name}}}`).join(', ')} — nothing was sent`,
      });
      keepLine();
      return true;
    }
    void runSkillMutation.mutateAsync(match.name).catch(() => undefined);
    cleanup();
    return substitution.content;
  }

  // 2b. #3284: an MCP server prompt (`/<server>:<prompt>`). Arguments
  // use the same `name=value` / positional parser as skill variables,
  // the server reads the prompt, and its text is sent as this turn. A
  // missing required argument or a refused read sends nothing.
  const promptListing = chatState.agentSlug
    ? queryClient.getQueryData<AgentMcpPromptListing>(
        agentMcpPromptsQueryKey(chatState.agentSlug),
      )
    : undefined;
  const prompt = promptListing?.prompts.find(
    (candidate) => candidate.command.toLowerCase() === cmd,
  );
  if (prompt && chatState.agentSlug) {
    const { runMcpPromptCommand } = await import('../slashCommands/mcpPrompt');
    const outcome = await runMcpPromptCommand(
      chatState.agentSlug,
      prompt,
      args,
    );
    if ('refusal' in outcome) {
      addEphemeralMessage(sessionId, {
        role: 'system',
        content: outcome.refusal,
      });
      keepLine();
      return true;
    }
    cleanup();
    return outcome;
  }

  // 3. Check registered commands
  try {
    await loadSlashCommands();
  } catch (error) {
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: `Could not load Station's built-in commands, so ${command} was not sent. Try again. (${describeStationFailure(error).body})`,
    });
    keepLine();
    return true;
  }
  // /new opens an empty New chat. Text typed after it would be lost with the
  // cleared composer, so the line stays as typed and nothing runs.
  if (cmd === 'new' && args.length > 0) {
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: '/new takes no text.',
    });
    context.autocomplete.closeAll();
    return true;
  }
  const handler = getCommand(cmd);
  if (handler) {
    cleanup();

    await handler({
      sessionId,
      chatState,
      agent,
      args,
      apiBase,
      availableModels: context.availableModels,
      bindingStatus: context.bindingStatus,
      updateChat,
      addEphemeralMessage,
      queryClient,
      sendMessage: async () => {},
      autocomplete: context.autocomplete,
    });

    return true;
  }

  // /clear was a Station command that only emptied the list on screen. It is
  // gone, and must not reach an engine either: Claude Code would clear its
  // own context while the transcript still shows everything, and Codex would
  // take it as an ordinary message.
  if (typedCommandWord(engineLine ?? command) === 'clear') {
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: '/clear isn’t a Station command. Use /new for a new chat.',
    });
    keepLine();
    return true;
  }

  // 4. CLI runtime passthrough — forward unrecognized commands to the SDK
  if (chatState.provider === 'claude' || chatState.provider === 'codex') {
    cleanup();
    return command; // Raw text forwarded to sendOrchestrationTurn
  }

  // 5. Unknown command
  const availableCommands = getAllCommands();
  addEphemeralMessage(sessionId, {
    role: 'system',
    content: `Unknown command: ${command}\n\nAvailable:\n${availableCommands.map((c) => `• /${c}`).join('\n')}`,
  });
  keepLine();
  return true;
}
