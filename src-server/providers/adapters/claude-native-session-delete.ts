import {
  createReadStream,
  existsSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { EngineCopyStays } from '@kontourai/station-contracts/orchestration';
import type { OwnNativeSession } from '../adapter-shape.js';

/** What deleting needs of the Agent SDK. */
export interface ClaudeSessionFiles {
  listSessions(options: {
    dir?: string;
  }): Promise<{ sessionId: string; createdAt?: number }[]>;
  deleteSession(sessionId: string, options: { dir?: string }): Promise<void>;
}

/** The folder the SDK works in: this process's, whatever a session ran with. */
export function claudeSdkConfigHome(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? resolve(configured) : join(homedir(), '.claude');
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * A test may delete only in a throwaway folder it named itself. Refuses under
 * a test runner unless `CLAUDE_CONFIG_DIR` lies inside the run's temp folder,
 * links resolved, so no test can reach a person's own `~/.claude`.
 */
function assertThrowawayHomeInTests(): void {
  if (process.env.VITEST === undefined && process.env.NODE_ENV !== 'test')
    return;
  const home = real(claudeSdkConfigHome());
  if (!home.startsWith(real(tmpdir()) + sep))
    throw new Error(
      `A test may not use the Claude Code sessions in ${home}. Set CLAUDE_CONFIG_DIR to a temp folder.`,
    );
}

/** Claude Code writes its first entry after Station began the chat. */
const CLOCK_TOLERANCE_MS = 5_000;

/**
 * A conversation that began before Station's chat did is the person's own,
 * whatever Station recorded about it. One without a time might be.
 */
const isStations = (createdAt: number | undefined, startedAt: string) =>
  createdAt !== undefined &&
  createdAt >= Date.parse(startedAt) - CLOCK_TOLERANCE_MS;

async function listed(
  sdk: Pick<ClaudeSessionFiles, 'listSessions'>,
  nativeSessionId: string,
  cwd: string | undefined,
) {
  assertThrowawayHomeInTests();
  return (await sdk.listSessions(cwd ? { dir: cwd } : {})).find(
    ({ sessionId }) => sessionId === nativeSessionId,
  );
}

function transcripts(nativeSessionId: string): string[] {
  const projects = join(claudeSdkConfigHome(), 'projects');
  return existsSync(projects)
    ? readdirSync(projects)
        .map((project) => join(projects, project, `${nativeSessionId}.jsonl`))
        .filter((path) => existsSync(path))
    : [];
}

const sizes = (nativeSessionId: string) =>
  transcripts(nativeSessionId)
    .map((path) => `${path}:${statSync(path, { throwIfNoEntry: false })?.size}`)
    .join();

/** What Claude Code writes in a person's place when a turn is stopped. */
const STOPPED = /^\[Request interrupted by user(?: for tool use)?\]$/;

/** What a command answered. The command itself is a message of its own. */
const COMMAND_OUTPUT = /^<local-command-std(?:out|err)>/;

const NOTIFICATION = /^<task-notification>/;

interface TranscriptEntry {
  type?: string;
  uuid?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { content?: unknown };
  attachment?: {
    type?: string;
    source_uuid?: string;
    commandMode?: string;
    prompt?: unknown;
  };
  operation?: string;
  content?: unknown;
}

/** How a command is written down: its name and what followed it, apart. */
const COMMAND =
  /^<command-name>(\/\S+)<\/command-name>[\s\S]*<command-args>([\s\S]*)<\/command-args>/;

/** The words of a message as they were typed, whatever else is in it. */
function wordsOf(content: unknown): string {
  if (typeof content === 'string')
    return content.replace(COMMAND, (_all, name, args) => `${name} ${args}`);
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block) => (typeof block?.text === 'string' ? block.text : []))
    .join('\n');
}

/**
 * Whether Station sent every message in one file, by the ids it gave them. A
 * person can go on with the chat in Claude Code itself; then the copy is
 * theirs. Everything that is not certainly Station's, or Claude Code's own
 * note, speaks for a person: an id Station does not know, words that were
 * typed and never taken, a line that cannot be read.
 *
 * Times prove nothing here. Station may have stopped for hours in the middle
 * of a turn, and a person may write while it works.
 */
async function stationSentAll(
  file: string,
  sent: ReadonlySet<string>,
): Promise<boolean> {
  const words: string[] = [];
  const typed: string[] = [];
  const input = createReadStream(file, 'utf8');
  try {
    for await (const line of createInterface({
      input,
      crlfDelay: Number.POSITIVE_INFINITY,
    })) {
      // Most lines are answers and tool results. This saves reading them.
      if (
        !/"(?:user|attachment|queue-operation)"|^(?!\s*\{.*\}\s*$)./.test(line)
      )
        continue;
      let entry: TranscriptEntry;
      try {
        entry = JSON.parse(line);
      } catch {
        return false;
      }
      if (entry?.type === 'queue-operation') {
        if (entry.operation === 'enqueue' && typeof entry.content === 'string')
          typed.push(entry.content);
        continue;
      }
      if (entry?.type === 'attachment') {
        const { attachment } = entry;
        if (
          attachment?.type !== 'queued_command' ||
          attachment.commandMode === 'task-notification'
        )
          continue;
        if (!attachment.source_uuid || !sent.has(attachment.source_uuid))
          return false;
        words.push(wordsOf(attachment.prompt));
        continue;
      }
      if (
        entry?.type !== 'user' ||
        entry.isMeta ||
        entry.isSidechain ||
        entry.isCompactSummary ||
        entry.origin?.kind === 'task-notification'
      )
        continue;
      const content = entry.message?.content;
      if (
        Array.isArray(content) &&
        content.length > 0 &&
        content.every((block) => block?.type === 'tool_result')
      )
        continue;
      const said = wordsOf(content);
      if (entry.uuid && sent.has(entry.uuid)) words.push(said);
      else if (!STOPPED.test(said) && !COMMAND_OUTPUT.test(said)) return false;
    }
  } finally {
    input.destroy();
  }
  // Typed while Claude Code was busy, and perhaps never taken. Several that
  // waited are written down as one message.
  return typed.every(
    (text) =>
      NOTIFICATION.test(text) || words.some((said) => said.includes(text)),
  );
}

async function onlyStationWrote(
  nativeSessionId: string,
  sentMessageIds: readonly string[],
): Promise<boolean> {
  const sent = new Set(sentMessageIds);
  const files = transcripts(nativeSessionId);
  for (const file of files)
    if (!(await stationSentAll(file, sent))) return false;
  return files.length > 0;
}

/** Why `deleteClaudeNativeSession` would leave Claude Code's copy, or nothing. */
export async function claudeNativeSessionStays(
  sdk: Pick<ClaudeSessionFiles, 'listSessions'>,
  nativeSessionId: string,
  { cwd, startedAt, sentMessageIds }: OwnNativeSession,
): Promise<EngineCopyStays | undefined> {
  const found = await listed(sdk, nativeSessionId, cwd);
  if (!found)
    // There, but not listed: nobody can tell whose it is.
    return transcripts(nativeSessionId).length ? 'unreadable' : 'not-found';
  if (!isStations(found.createdAt, startedAt)) return 'began-outside';
  return (await onlyStationWrote(nativeSessionId, sentMessageIds))
    ? undefined
    : 'other-messages';
}

/**
 * Deletes Claude Code's own copy of a conversation: its transcript and its
 * subagents' folder. `not-found` is not "deleted": the session may have run
 * with a config folder of its own, which the SDK does not look into.
 * `not-ours`: it is older than Station's chat, its age is not known, or a
 * person went on with it in Claude Code. It is theirs then and stays.
 */
export async function deleteClaudeNativeSession(
  sdk: ClaudeSessionFiles,
  sessionId: string,
  { cwd, startedAt, sentMessageIds }: OwnNativeSession,
): Promise<'deleted' | 'not-found' | 'not-ours'> {
  const found = await listed(sdk, sessionId, cwd);
  const asRead = sizes(sessionId);
  if (
    found
      ? !isStations(found.createdAt, startedAt) ||
        !(await onlyStationWrote(sessionId, sentMessageIds))
      : // Not listed, but there: nobody can tell whose it is.
        transcripts(sessionId).length > 0
  )
    return 'not-ours';
  // Somebody writes in it at this moment: it is read again before it goes.
  if (sizes(sessionId) !== asRead)
    throw new Error('Claude Code is still writing in its copy of a chat.');
  try {
    // Asked for also when it is not listed: a call that removed the transcript
    // but not the subagents' folder finishes the folder the second time.
    await sdk.deleteSession(sessionId, cwd ? { dir: cwd } : {});
  } catch (error) {
    if (!found && /not found/i.test(String(error))) return 'not-found';
    throw error;
  }
  if (await listed(sdk, sessionId, cwd))
    throw new Error('Claude Code still has its copy of a deleted chat.');
  return 'deleted';
}
