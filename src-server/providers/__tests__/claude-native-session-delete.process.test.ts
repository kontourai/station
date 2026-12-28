/**
 * Whose a conversation is, told from files the real Claude Code writes: the
 * binary bundled with the SDK, pointed at a loopback stand-in for the Messages
 * API, in a throwaway folder. What Station relies on is Claude Code's own
 * habit of writing a message down under the id it was sent with.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { startStubAnthropic } from '../../../scripts/bench/station-weight-stub.mjs';
import { claudeForTest } from '../../__test-utils__/bundled-claude.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  claudeNativeSessionStays,
  deleteClaudeNativeSession,
} from '../adapters/claude-native-session-delete.js';

const makeTempDir = trackTempDirs();
const engine = claudeForTest();
const PICTURE = {
  type: 'image' as const,
  source: {
    type: 'base64' as const,
    media_type: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  },
};

describe.skipIf(!engine)('a conversation the real Claude Code wrote', () => {
  let stub: Awaited<ReturnType<typeof startStubAnthropic>>;
  let options: sdk.Options;
  let startedAt: string;

  beforeEach(async () => {
    stub = await startStubAnthropic();
    const root = makeTempDir('claude-native-');
    const cwd = join(root, 'work');
    mkdirSync(cwd);
    const home = join(root, 'claude');
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    startedAt = new Date().toISOString();
    options = {
      cwd,
      pathToClaudeCodeExecutable: engine!,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        TMPDIR: root,
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_BASE_URL: stub.url,
        ANTHROPIC_API_KEY: 'station-test-key',
        DISABLE_TELEMETRY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
    };
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await stub.close();
  });

  /** Sends as the adapter does: each message under an id Station gave it. */
  async function station(
    batches: sdk.SDKUserMessage['message']['content'][][],
    resume?: string,
  ) {
    const ids: string[] = [];
    let sessionId = '';
    let answered: () => void = () => {};
    const run = sdk.query({
      options: { ...options, ...(resume ? { resume } : {}) },
      prompt: (async function* () {
        for (const batch of batches) {
          const answer = new Promise<void>((resolve) => {
            answered = resolve;
          });
          for (const content of batch) {
            const uuid = randomUUID();
            ids.push(uuid);
            yield {
              type: 'user' as const,
              uuid,
              session_id: '',
              parent_tool_use_id: null,
              message: { role: 'user' as const, content },
            };
          }
          await answer;
        }
      })(),
    });
    for await (const message of run) {
      if ('session_id' in message && message.session_id)
        sessionId = message.session_id;
      if (message.type === 'result') answered();
    }
    return { sessionId, ids };
  }

  const own = (sentMessageIds: string[]) => ({
    startedAt,
    cwd: options.cwd,
    sentMessageIds,
  });

  test('is Station’s when Station sent all of it, whatever it sent', async () => {
    const { sessionId, ids } = await station([
      [[{ type: 'text', text: 'What is this?' }, PICTURE]],
      ['The first of two', 'and the second'],
      ['/compact keep the harbour'],
      ['And now?'],
    ]);
    expect(
      await claudeNativeSessionStays(sdk, sessionId, own(ids)),
    ).toBeUndefined();
    expect(await deleteClaudeNativeSession(sdk, sessionId, own(ids))).toBe(
      'deleted',
    );
  }, 120_000);

  test('stays as soon as a person wrote one message in it, also when Station went on after that', async () => {
    const first = await station([['Describe the lighthouse']]);
    const { sessionId } = first;
    expect(
      await claudeNativeSessionStays(sdk, sessionId, own(first.ids)),
    ).toBeUndefined();
    // As from a terminal: nobody gives the message an id.
    for await (const message of sdk.query({
      prompt: 'And the harbour?',
      options: { ...options, resume: sessionId },
    }))
      if (message.type === 'result') break;
    const again = await station([['Thank you']], sessionId);
    const all = own([...first.ids, ...again.ids]);
    expect(await claudeNativeSessionStays(sdk, sessionId, all)).toBe(
      'other-messages',
    );
    expect(await deleteClaudeNativeSession(sdk, sessionId, all)).toBe(
      'not-ours',
    );
  }, 120_000);
});
