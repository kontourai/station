/**
 * A Codex child thread's transcript, read from a rollout laid out as Codex
 * writes it (`codex-subagent-rollout-fixture.ts`).
 */
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { CHILD_WORK_TRANSCRIPT_TEXT_MAX_CHARS } from '@kontourai/station-contracts/child-work';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  codexThreadIdTime,
  readCodexSubagentTranscriptPage,
} from '../adapters/codex-subagent-transcript.js';
import {
  CODEX_ROLLOUT_THREAD_ID,
  codexRolloutDay,
  installCodexSubagentRollout,
} from './codex-subagent-rollout-fixture.js';

const makeTempDir = trackTempDirs();

const ref = (home: string, threadId = CODEX_ROLLOUT_THREAD_ID) => ({
  kind: 'codex-thread' as const,
  threadId,
  configHome: home,
});

async function readAll(home: string, threadId?: string) {
  const outcome = await readCodexSubagentTranscriptPage(ref(home, threadId), {
    offset: 0,
    limit: 50,
  });
  if (outcome.status !== 'found') throw new Error(outcome.status);
  return outcome.page;
}

describe('Codex subagent transcript (rollout file)', () => {
  test('#6854 reads the same once Codex has compressed the rollout, also when it was read before', async () => {
    const { home, file } = installCodexSubagentRollout(makeTempDir);
    const plain = await readAll(home);
    expect(plain.entries.length).toBeGreaterThan(0);
    writeFileSync(`${file}.zst`, zstdCompressSync(readFileSync(file)));
    // Both forms exist while Codex compresses; then the plain one goes.
    expect(await readAll(home)).toEqual(plain);
    rmSync(file);
    expect(await readAll(home)).toEqual(plain);
    // Resumed: the plain file is written again beside the compressed one.
    installCodexSubagentRollout(makeTempDir, {
      home,
      extraRecords: [
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'One more thing.' }],
          },
        },
      ],
    });
    expect((await readAll(home)).entries.at(-1)).toMatchObject({
      text: 'One more thing.',
    });
    rmSync(file);
    const tail = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 0,
      limit: 1,
      tail: true,
    });
    expect(tail).toMatchObject({
      status: 'found',
      page: { entries: [{ text: 'Findings: the fixture is clean.' }] },
    });
  });

  test('#6854 a damaged compressed rollout is unavailable', async () => {
    const { home, file } = installCodexSubagentRollout(makeTempDir);
    const bytes = zstdCompressSync(readFileSync(file));
    writeFileSync(`${file}.zst`, bytes.subarray(0, bytes.length - 40));
    rmSync(file);
    await expect(
      readCodexSubagentTranscriptPage(ref(home), { offset: 0, limit: 50 }),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  test('reads the child conversation in order; injected context, developer text and reasoning left out', async () => {
    const { home } = installCodexSubagentRollout(makeTempDir);
    const page = await readAll(home);
    expect(page.nextOffset).toBeUndefined();
    expect(
      page.entries.map((entry) =>
        entry.kind === 'text'
          ? `${entry.role}: ${entry.text}`
          : entry.kind === 'tool-call'
            ? `call ${entry.name}`
            : entry.kind === 'tool-result'
              ? `result ${entry.text ?? '(none)'}`
              : entry.kind,
      ),
    ).toEqual([
      'user: Message Type: NEW_TASK\nTask name: /root/fixture_review\nReview the fixture.',
      'assistant: I will look at the repository first.',
      'call exec',
      'result Script completed\nOutput:\n\n## main...origin/main',
      'call collaboration.send_message',
      'result (none)',
      'assistant: Findings: the fixture is clean.',
    ]);
    expect(page.entries[3]).toMatchObject({ toolCallId: 'call_0015' });
    expect(page.entries[2]).toMatchObject({
      toolCallId: 'call_0015',
      input: 'text(await tools.exec_command({cmd:"git status -sb"}))',
    });
    const all = JSON.stringify(page);
    // The AGENTS.md / environment context Codex injects as a user message.
    expect(all).not.toContain('AGENTS.md instructions');
    expect(all).not.toContain('environment_context');
    const texts = page.entries.flatMap((entry) =>
      'text' in entry && entry.text ? [entry.text] : [],
    );
    // The task's encrypted block and the reasoning's are never shown...
    expect(texts).not.toContain('gAAAAA-scrubbed');
    // ...nor developer instructions or reasoning summaries (both scrubbed).
    expect(texts).not.toContain('scrubbed');
  });

  test('pages by message: the next offset continues where the bounded page stopped', async () => {
    const { home } = installCodexSubagentRollout(makeTempDir);
    const first = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 0,
      limit: 2,
    });
    if (first.status !== 'found') throw new Error(first.status);
    expect(first.page.nextOffset).toBe(2);
    expect(first.page.entries.map((entry) => entry.message)).toEqual([0, 1]);
    const rest = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 2,
      limit: 50,
    });
    if (rest.status !== 'found') throw new Error(rest.status);
    expect(rest.page.nextOffset).toBeUndefined();
    expect(rest.page.entries.map((entry) => entry.message)).toEqual([
      2, 3, 4, 5, 6,
    ]);
    expect([...first.page.entries, ...rest.page.entries]).toEqual(
      (await readAll(home)).entries,
    );
  });

  test('a tail read returns the last messages with where they start and end; a cursor read returns only what follows', async () => {
    const { home, file } = installCodexSubagentRollout(makeTempDir);
    const tail = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 0,
      limit: 2,
      tail: true,
    });
    if (tail.status !== 'found') throw new Error(tail.status);
    expect(tail.page.entries.map((entry) => entry.message)).toEqual([5, 6]);
    expect(tail.page).toMatchObject({ offset: 5, endOffset: 7 });
    expect(tail.page.nextOffset).toBeUndefined();
    const { appendFileSync } = await import('node:fs');
    appendFileSync(
      file,
      `${JSON.stringify({
        timestamp: '2026-10-21T03:42:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'One more thing.' }],
        },
      })}\n`,
    );
    const since = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 7,
      limit: 50,
    });
    if (since.status !== 'found') throw new Error(since.status);
    expect(since.page.entries).toEqual([
      expect.objectContaining({ message: 7, text: 'One more thing.' }),
    ]);
    expect(since.page).toMatchObject({ offset: 7, endOffset: 8 });
    // A cursor past the end reads the end, so a reader can tell it shrank.
    const past = await readCodexSubagentTranscriptPage(ref(home), {
      offset: 12,
      limit: 50,
    });
    if (past.status !== 'found') throw new Error(past.status);
    expect(past.page).toEqual({ entries: [], offset: 8, endOffset: 8 });
  });

  test('a running child reads what Codex has appended since the last read', async () => {
    const { home, file } = installCodexSubagentRollout(makeTempDir);
    expect((await readAll(home)).entries).toHaveLength(7);
    const { appendFileSync } = await import('node:fs');
    appendFileSync(
      file,
      `${JSON.stringify({
        timestamp: '2026-10-21T03:42:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'One more thing.' }],
        },
      })}\n`,
    );
    expect((await readAll(home)).entries.at(-1)).toMatchObject({
      kind: 'text',
      role: 'assistant',
      text: 'One more thing.',
    });
  });

  test('a rollout whose session_meta names another thread is not this child’s', async () => {
    const { home } = installCodexSubagentRollout(makeTempDir, {
      metaThreadId: '01a15c8b-0000-7000-8000-000000000099',
    });
    await expect(
      readCodexSubagentTranscriptPage(ref(home), { offset: 0, limit: 50 }),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  test('a symlinked day directory is refused, though the file behind it is real', async () => {
    const { home } = installCodexSubagentRollout(makeTempDir);
    const [year, month, day] = codexRolloutDay(CODEX_ROLLOUT_THREAD_ID);
    const real = join(home, 'elsewhere');
    renameSync(join(home, 'sessions', year, month, day), real);
    symlinkSync(real, join(home, 'sessions', year, month, day));
    await expect(
      readCodexSubagentTranscriptPage(ref(home), { offset: 0, limit: 50 }),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  test('a symlinked rollout file is refused', async () => {
    const elsewhere = installCodexSubagentRollout(makeTempDir);
    const home = makeTempDir('station-codex-home-');
    const [year, month, day] = codexRolloutDay(CODEX_ROLLOUT_THREAD_ID);
    const directory = join(home, 'sessions', year, month, day);
    mkdirSync(directory, { recursive: true });
    symlinkSync(
      elsewhere.file,
      join(directory, `rollout-x-${CODEX_ROLLOUT_THREAD_ID}.jsonl`),
    );
    await expect(
      readCodexSubagentTranscriptPage(ref(home), { offset: 0, limit: 50 }),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  test('the ref’s home is the one read; another home’s rollout is not found', async () => {
    installCodexSubagentRollout(makeTempDir);
    const empty = makeTempDir('station-codex-home-');
    mkdirSync(join(empty, 'sessions'));
    await expect(
      readCodexSubagentTranscriptPage(ref(empty), { offset: 0, limit: 50 }),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  test('a rollout filed under another day is found by the bounded recent-days search', async () => {
    const { home } = installCodexSubagentRollout(makeTempDir, {
      day: ['2026', '01', '15'],
    });
    expect(codexRolloutDay(CODEX_ROLLOUT_THREAD_ID).join('/')).not.toBe(
      '2026/01/15',
    );
    expect((await readAll(home)).entries).toHaveLength(7);
  });

  test('a long output is cut at the contract bound and flagged', async () => {
    const long = 'x'.repeat(CHILD_WORK_TRANSCRIPT_TEXT_MAX_CHARS + 10);
    const { home } = installCodexSubagentRollout(makeTempDir, {
      extraRecords: [
        {
          timestamp: '2026-10-21T03:42:00.000Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'call_9999',
            output: long,
          },
        },
      ],
    });
    expect((await readAll(home)).entries.at(-1)).toMatchObject({
      kind: 'tool-result',
      text: 'x'.repeat(CHILD_WORK_TRANSCRIPT_TEXT_MAX_CHARS),
      truncated: true,
    });
  });

  describe('a forked child (codex 0.164)', () => {
    const lines = (page: Awaited<ReturnType<typeof readAll>>) =>
      page.entries.map((entry) =>
        entry.kind === 'text'
          ? `${entry.role}: ${entry.text}`
          : entry.kind === 'tool-call'
            ? `call ${entry.name} ${entry.input ?? ''}`
            : entry.kind === 'tool-result'
              ? `result ${entry.text ?? '(none)'}`
              : entry.kind,
      );
    const CHILD_OWN = [
      // The task's payload is encrypted: its header, no empty "Payload:".
      'user: Message Type: NEW_TASK\nTask name: /root/list_files\nSender: /root',
      'call exec text(await tools.exec_command({cmd:"ls -A"}))',
      'result Script completed\nOutput:\n\nREADME.md',
      'assistant: Found 1 files in this folder:\n- `README.md`',
    ];

    test('renders only the child’s own part, from the meta’s start ordinal', async () => {
      const { home } = installCodexSubagentRollout(makeTempDir, {
        forked: true,
      });
      const page = await readAll(home);
      expect(lines(page)).toEqual(CHILD_OWN);
      const all = JSON.stringify(page);
      expect(all).not.toContain('Parent prompt');
      expect(all).not.toContain('Parent commentary');
      expect(all).not.toContain('parent command');
      expect(all).not.toContain('spawn_agent');
      expect(all).not.toContain('Payload:');
    });

    test('without a start ordinal, starts after the inherited-context message', async () => {
      const { home } = installCodexSubagentRollout(makeTempDir, {
        forked: true,
        mapRecord: (record) => {
          if (record.type !== 'session_meta') return record;
          const payload = {
            ...(record.payload as Record<string, unknown>),
          };
          delete payload.subagent_history_start_ordinal;
          return { ...record, payload };
        },
      });
      expect(lines(await readAll(home))).toEqual(CHILD_OWN);
    });

    test('a forked rollout with neither boundary shows none of the parent’s history', async () => {
      const { home } = installCodexSubagentRollout(makeTempDir, {
        forked: true,
        mapRecord: (record) => {
          const payload = {
            ...(record.payload as Record<string, unknown>),
          };
          if (record.type === 'session_meta')
            delete payload.subagent_history_start_ordinal;
          if (payload.type === 'message' && payload.role === 'developer')
            payload.content = [{ type: 'input_text', text: 'scrubbed' }];
          return { ...record, payload };
        },
      });
      expect((await readAll(home)).entries).toEqual([]);
    });

    test('a readable task payload is shown', async () => {
      const { home } = installCodexSubagentRollout(makeTempDir, {
        forked: true,
        mapRecord: (record) => {
          const payload = record.payload as Record<string, unknown>;
          if (payload.type !== 'agent_message') return record;
          return {
            ...record,
            payload: {
              ...payload,
              content: [
                {
                  type: 'input_text',
                  text: 'Message Type: NEW_TASK\nTask name: /root/list_files\nSender: /root\nPayload:\nList the files.',
                },
              ],
            },
          };
        },
      });
      expect(lines(await readAll(home))[0]).toBe(
        'user: Message Type: NEW_TASK\nTask name: /root/list_files\nSender: /root\nPayload:\nList the files.',
      );
    });
  });

  test('the thread id’s own UUIDv7 time names its day; other versions name none', () => {
    expect(codexThreadIdTime(CODEX_ROLLOUT_THREAD_ID)).toBe(0x01a15c8b0000);
    expect(
      codexThreadIdTime('00000000-0000-4000-8000-000000000003'),
    ).toBeUndefined();
  });
});
