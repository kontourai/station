import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import type { OwnNativeSession } from '../adapter-shape.js';
import {
  type ClaudeSessionFiles,
  claudeNativeSessionStays,
  deleteClaudeNativeSession,
} from '../adapters/claude-native-session-delete.js';

const makeTempDir = trackTempDirs();
const GOING = '11111111-1111-4111-8111-111111111111';
const STAYING = '22222222-2222-4222-8222-222222222222';
/** The id Station gave the message it sent, which Claude Code writes down. */
const SENT = '33333333-3333-4333-8333-333333333333';
/** Station’s chat began a moment before Claude Code wrote its first entry. */
const OWN = {
  startedAt: '2026-12-23T09:59:58.000Z',
  sentMessageIds: [SENT],
} satisfies OwnNativeSession;
let home: string;
let project: string;

const transcript = (sessionId: string) =>
  `${JSON.stringify({
    type: 'user',
    uuid: SENT,
    parentUuid: null,
    sessionId,
    cwd: '/work/lighthouse',
    timestamp: '2026-12-23T10:00:00.000Z',
    message: { role: 'user', content: 'Describe the lighthouse' },
  })}\n`;

beforeEach(() => {
  home = makeTempDir('claude-home-');
  project = join(home, 'projects', '-work-lighthouse');
  for (const id of [GOING, STAYING]) {
    mkdirSync(join(project, id, 'subagents'), { recursive: true });
    writeFileSync(join(project, id, 'subagents', 'agent-1.jsonl'), '{}\n');
    writeFileSync(join(project, `${id}.jsonl`), transcript(id));
  }
  // The only folder a test may delete in.
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
});
afterEach(() => vi.unstubAllEnvs());

/** Counts instead of touching anything. */
function counting() {
  const files: ClaudeSessionFiles = {
    listSessions: vi.fn(async () => []),
    deleteSession: vi.fn(async () => {}),
  };
  return files;
}

test('removes the one conversation with its subagents, and nothing beside it', async () => {
  expect(await deleteClaudeNativeSession(sdk, GOING, OWN)).toBe('deleted');
  expect(readdirSync(project).sort()).toEqual([STAYING, `${STAYING}.jsonl`]);
  expect(existsSync(join(project, STAYING, 'subagents', 'agent-1.jsonl'))).toBe(
    true,
  );
});

test('says when there is no copy where the SDK looks, instead of calling it deleted', async () => {
  expect(
    await deleteClaudeNativeSession(
      sdk,
      '44444444-4444-4444-8444-444444444444',
      OWN,
    ),
  ).toBe('not-found');
  expect(readdirSync(project)).toHaveLength(4);
});

test('finds a copy without touching it', async () => {
  expect(await claudeNativeSessionStays(sdk, GOING, OWN)).toBeUndefined();
  expect(
    await claudeNativeSessionStays(
      sdk,
      '44444444-4444-4444-8444-444444444444',
      OWN,
    ),
  ).toBe('not-found');
  expect(readdirSync(project)).toHaveLength(4);
});

test('a conversation that was there before Station’s chat stays, whatever Station recorded', async () => {
  // As after continuing it in Station an hour later.
  const own = { ...OWN, startedAt: '2026-12-23T11:00:00.000Z' };
  expect(await claudeNativeSessionStays(sdk, GOING, own)).toBe('began-outside');
  expect(await deleteClaudeNativeSession(sdk, GOING, own)).toBe('not-ours');
  expect(readdirSync(project)).toHaveLength(4);
});

describe('a person who goes on with it in Claude Code itself', () => {
  const line = (entry: Record<string, unknown>) =>
    `${JSON.stringify({ type: 'user', sessionId: GOING, message: { role: 'user', content: 'And the harbour?' }, ...entry })}\n`;
  const add = (text: string) =>
    appendFileSync(join(project, `${GOING}.jsonl`), text);
  const THEIRS = '55555555-5555-4555-8555-555555555555';
  const NEXT = '66666666-6666-4666-8666-666666666666';
  const queued = (attachment: Record<string, unknown>) =>
    line({
      type: 'attachment',
      uuid: THEIRS,
      attachment: {
        type: 'queued_command',
        prompt: 'And the harbour?',
        ...attachment,
      },
    });
  const waiting = (content: string) =>
    line({ type: 'queue-operation', operation: 'enqueue', content });

  test.each([
    // Also while Station's own turn was still open, as after a crash: the time
    // is one at which Station seems to have worked.
    [
      'a message at a time Station worked',
      line({ uuid: THEIRS, timestamp: '2026-12-23T10:00:30.000Z' }),
    ],
    ['a message without an id', line({})],
    [
      'the same words as Station’s own message',
      line({ uuid: THEIRS, message: { content: 'Describe the lighthouse' } }),
    ],
    ['a message added to a running answer', queued({ commandMode: 'prompt' })],
    ['one added under an id of its own', queued({ source_uuid: THEIRS })],
    ['words typed and never taken', waiting('And the harbour?')],
    [
      'a command',
      line({
        uuid: THEIRS,
        message: { content: '<command-name>/clear</command-name>' },
      }),
    ],
    [
      'a message another session sent there',
      line({ uuid: THEIRS, origin: { kind: 'peer', from: 'x' } }),
    ],
    ['a line that is cut off', '{"type":"user","uuid":"5555'],
  ])('keeps the copy: %s', async (_what, text) => {
    add(text);
    expect(await claudeNativeSessionStays(sdk, GOING, OWN)).toBe(
      'other-messages',
    );
    expect(await deleteClaudeNativeSession(sdk, GOING, OWN)).toBe('not-ours');
    expect(readdirSync(project)).toHaveLength(4);
  });

  const message = (content: unknown) => ({ role: 'user', content });
  test.each([
    ['Station’s own next message', line({ uuid: NEXT })],
    [
      'one Station added to a running answer',
      `${waiting('And the harbour?')}${queued({ source_uuid: NEXT })}`,
    ],
    [
      'two of Station’s that waited and became one',
      `${waiting('And the')}${waiting('harbour?')}${line({ uuid: NEXT, message: message('And the\nharbour?') })}`,
    ],
    [
      'Station’s own command',
      `${waiting('/compact keep the harbour')}${line({
        uuid: NEXT,
        message: message(
          '<command-name>/compact</command-name>\n  <command-message>compact</command-message>\n  <command-args>keep the harbour</command-args>',
        ),
      })}${line({ uuid: THEIRS, message: message('<local-command-stdout>Compacted </local-command-stdout>') })}`,
    ],
    ['an answer', line({ type: 'assistant', uuid: THEIRS })],
    ['a note of Claude Code’s own', line({ isMeta: true, uuid: THEIRS })],
    [
      'the summary of what went before',
      line({ isCompactSummary: true, uuid: THEIRS }),
    ],
    [
      'the mark of a stopped turn',
      line({
        uuid: THEIRS,
        message: message([
          { type: 'text', text: '[Request interrupted by user]' },
        ]),
      }),
    ],
    [
      'word of work that ended in the background',
      `${waiting('<task-notification>\n<task-id>1</task-id>')}${line({
        uuid: THEIRS,
        origin: { kind: 'task-notification' },
        message: message('<task-notification>\n<task-id>1</task-id>'),
      })}`,
    ],
    [
      'the result of a tool',
      line({
        uuid: THEIRS,
        message: message([
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'done' },
        ]),
      }),
    ],
  ])('is not taken for one by %s', async (_what, text) => {
    add(text);
    const own = { ...OWN, sentMessageIds: [SENT, NEXT] };
    expect(await claudeNativeSessionStays(sdk, GOING, own)).toBeUndefined();
    expect(await deleteClaudeNativeSession(sdk, GOING, own)).toBe('deleted');
  });

  test('keeps it when Station does not know what it sent', async () => {
    const own = { ...OWN, sentMessageIds: [] };
    expect(await deleteClaudeNativeSession(sdk, GOING, own)).toBe('not-ours');
  });

  test('looks again right before it deletes, and not while somebody writes', async () => {
    expect(await claudeNativeSessionStays(sdk, GOING, OWN)).toBeUndefined();
    const files: ClaudeSessionFiles = {
      ...counting(),
      listSessions: async (options) => {
        const listed = await sdk.listSessions(options);
        // After the question, before the delete.
        add(line({ uuid: THEIRS }));
        return listed;
      },
    };
    expect(await deleteClaudeNativeSession(files, GOING, OWN)).toBe('not-ours');
    expect(files.deleteSession).not.toHaveBeenCalled();
  });
});

test('one whose age is not known stays', async () => {
  const files = counting();
  files.listSessions = vi.fn(async () => [{ sessionId: GOING }]);
  expect(await deleteClaudeNativeSession(files, GOING, OWN)).toBe('not-ours');
  // Not listed, but its transcript is there.
  files.listSessions = vi.fn(async () => []);
  expect(await deleteClaudeNativeSession(files, GOING, OWN)).toBe('not-ours');
  expect(files.deleteSession).not.toHaveBeenCalled();
});

test('a copy that is still listed after the delete is an error', async () => {
  const files = counting();
  files.listSessions = vi.fn(async () => [
    { sessionId: GOING, createdAt: Date.parse('2026-12-23T10:00:00.000Z') },
  ]);
  await expect(deleteClaudeNativeSession(files, GOING, OWN)).rejects.toThrow(
    'still has its copy',
  );
});

test.each([
  ['no folder named, which means the real one', () => undefined],
  ['the real folder', () => join(homedir(), '.claude')],
  [
    'a link in the temp folder to a folder outside it',
    () => {
      const link = join(makeTempDir('claude-link-'), 'claude');
      symlinkSync(homedir(), link);
      return link;
    },
  ],
])('a test cannot reach a person’s own copies: %s', async (_name, folder) => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', folder());
  const files = counting();
  await expect(deleteClaudeNativeSession(files, GOING, OWN)).rejects.toThrow(
    'A test may not use',
  );
  await expect(claudeNativeSessionStays(files, GOING, OWN)).rejects.toThrow(
    'A test may not use',
  );
  expect(files.listSessions).not.toHaveBeenCalled();
  expect(files.deleteSession).not.toHaveBeenCalled();
});
