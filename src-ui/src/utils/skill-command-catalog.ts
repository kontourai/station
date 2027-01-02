import type { AgentSkillBindings } from '@kontourai/station-contracts/agent';
import type { Skill } from '@kontourai/station-contracts/catalog';
import {
  isSkillCommandOfferedTo,
  resolveSkillCommandName,
  skillCommandSlug,
} from '@kontourai/station-contracts/skill-command';

/** The subset of an agent this derivation reads. */
interface CommandAgent {
  slug: string;
  skills?: readonly string[];
  skillBindings?: AgentSkillBindings;
}

/** What a typed line calls: its word, lowercase and without the slash. */
export function typedCommandWord(line: string): string {
  return (line.slice(1).trim().split(/\s+/)[0] ?? '').toLowerCase();
}

/**
 * `/engine:review` names the engine's own `/review` where a person's command
 * has the same word, as `/<server>:<prompt>` names an MCP server's prompt.
 */
const ENGINE_COMMAND_PREFIX = 'engine:';

export function engineCommandAlias(cmd: string): string {
  return `/${ENGINE_COMMAND_PREFIX}${cmd.slice(1)}`;
}

/** The line the engine gets for `/engine:<name> …`, or `null` for any other. */
export function engineCommandLine(line: string): string | null {
  const text = line.slice(1).trim();
  if (!text.toLowerCase().startsWith(ENGINE_COMMAND_PREFIX)) return null;
  const rest = text.slice(ENGINE_COMMAND_PREFIX.length);
  return /^\S/.test(rest) ? `/${rest}` : null;
}

/**
 * The agent's own command for a typed word. Words are matched in any letter
 * case, so one saved as `Review` in `agent.json` answers to `/review`.
 */
export function findAuthoredCommand<T>(
  commands: Readonly<Record<string, T>> | undefined,
  word: string,
): T | undefined {
  return Object.entries(commands ?? {}).find(
    ([name]) => name.toLowerCase() === word,
  )?.[1];
}

/** Whether a word is the person's: this agent's own command or its skill. */
export function isPersonCommand(
  word: string,
  agent:
    | (CommandAgent & { commands?: Readonly<Record<string, unknown>> })
    | null
    | undefined,
  skills: readonly Skill[] | undefined,
): boolean {
  return (
    findAuthoredCommand(agent?.commands, word) !== undefined ||
    findMatchingSkillCommand(skills, word, agent) !== undefined
  );
}

/** Every command-enabled skill this agent can type, in list order. */
export function agentCommandSkills(
  skills: readonly Skill[] | undefined,
  agent: CommandAgent | null | undefined,
): Skill[] {
  return (skills ?? []).filter((skill) =>
    isSkillCommandOfferedTo(skill, agent),
  );
}

/**
 * The word a skill's command DECLARATION names, whether or not it is in
 * effect. A row explaining why a declaration is not in effect (a clash
 * loser) still prints the word its author meant the user to type — the same
 * declared-name-else-name-slug rule `resolveSkillCommandName` applies, minus
 * the enabled gate.
 */
export function declaredSkillCommandWord(skill: Skill): string | null {
  if (!skill.command) return null;
  const declared = skill.command.name?.trim();
  return declared ? declared : skillCommandSlug(skill.name);
}

/**
 * The command skill a typed word runs.
 *
 * The SERVER decides clashes (`resolveSkillCommands`): exactly one skill per
 * word comes back `command.enabled`, and every loser carries
 * `command.enabled: false` plus the `commandDiagnostic` saying why. The client
 * does not re-arbitrate — attaching the losing skill does not move the word to
 * it, because attachment cannot give a skill a word the server awarded to
 * another skill. So this is just "the one skill that is both enabled against
 * this word and offered to this agent" (`isSkillCommandOfferedTo`), with no
 * second precedence rule of its own.
 */
export function findMatchingSkillCommand(
  skills: readonly Skill[] | undefined,
  cmd: string,
  agent: CommandAgent | null | undefined,
): Skill | undefined {
  return (skills ?? []).find(
    (skill) =>
      resolveSkillCommandName(skill) === cmd &&
      isSkillCommandOfferedTo(skill, agent),
  );
}

export { isSkillCommandOfferedTo };
