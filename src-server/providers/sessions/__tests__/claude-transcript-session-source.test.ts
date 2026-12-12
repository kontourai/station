import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDER_TURN_TRIGGER } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  EventStore,
  MAX_EVENT_STORE_INGRESS_BYTES,
} from '../../../services/orchestration/event-store.js';
import { projectSessionLifecycle } from '../../../services/orchestration/session-lifecycle-service.js';
import { ClaudeTranscriptSessionSource } from '../claude-transcript-session-source.js';

const dirs: string[] = [];

function fixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'station-claude-transcript-'));
  dirs.push(dir);
  return dir;
}

function record(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe('ClaudeTranscriptSessionSource', () => {
  // Delta review item 4: subagent bounds count transcripts, not the
  // `.meta.json` beside each, and refuse past either bound rather than
  // truncating; a scan is reused while the directory is unchanged, briefly.
  describe('subagent write bounds', () => {
    function sessionWithSubagents(root: string) {
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const transcript = join(directory, 'session-a.jsonl');
      writeFileSync(
        transcript,
        record({
          type: 'user',
          uuid: 'user-1',
          sessionId: 'session-a',
          cwd: '/workspace/project',
          timestamp: '2026-07-22T00:00:00.000Z',
          message: { role: 'user', content: 'delegate' },
        }),
      );
      const subagents = join(directory, 'session-a', 'subagents');
      mkdirSync(subagents, { recursive: true });
      return { transcript, subagents };
    }
    function stamp(path: string, at: Date) {
      utimesSync(path, at, at);
    }
    function subagent(subagents: string, name: string, at: Date, meta = true) {
      const file = join(subagents, `${name}.jsonl`);
      writeFileSync(file, '{}\n');
      stamp(file, at);
      if (meta) writeFileSync(join(subagents, `${name}.meta.json`), '{}');
      return file;
    }

    test('metadata siblings do not count toward the transcript bound', async () => {
      const root = fixtureDir();
      const now = Date.now();
      const { transcript, subagents } = sessionWithSubagents(root);
      stamp(transcript, new Date(now - 10 * 60_000));
      // 300 subagents: 600 entries, past the old 512-entry bound.
      for (let index = 0; index < 299; index += 1)
        subagent(subagents, `agent-${index}`, new Date(now - 30 * 60_000));
      const newest = new Date(now - 30_000);
      subagent(subagents, 'agent-newest', newest);
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      expect((await source.read(session!)).sourceWriteAt).toBe(
        newest.toISOString(),
      );
    });

    test('one transcript past its bound refuses the scan; the bound itself is read', async () => {
      const root = fixtureDir();
      const now = Date.now();
      const { transcript, subagents } = sessionWithSubagents(root);
      const main = new Date(now - 10 * 60_000);
      stamp(transcript, main);
      const newest = new Date(now - 30_000);
      subagent(subagents, 'agent-0', new Date(now - 60_000), false);
      subagent(subagents, 'agent-1', newest, false);
      const atBound = new ClaudeTranscriptSessionSource({
        configDir: root,
        maxSubagentTranscripts: 2,
      });
      const [session] = (await atBound.discover()).sessions;
      expect((await atBound.read(session!)).sourceWriteAt).toBe(
        newest.toISOString(),
      );
      subagent(subagents, 'agent-2', new Date(now - 90_000), false);
      const past = new ClaudeTranscriptSessionSource({
        configDir: root,
        maxSubagentTranscripts: 2,
      });
      const [again] = (await past.discover()).sessions;
      expect((await past.read(again!)).sourceWriteAt).toBe(main.toISOString());
    });

    test('one entry past the directory bound refuses the scan', async () => {
      const root = fixtureDir();
      const now = Date.now();
      const { transcript, subagents } = sessionWithSubagents(root);
      const main = new Date(now - 10 * 60_000);
      stamp(transcript, main);
      const newest = new Date(now - 30_000);
      subagent(subagents, 'agent-0', newest); // two entries
      const atBound = new ClaudeTranscriptSessionSource({
        configDir: root,
        maxSubagentEntries: 2,
      });
      const [session] = (await atBound.discover()).sessions;
      expect((await atBound.read(session!)).sourceWriteAt).toBe(
        newest.toISOString(),
      );
      writeFileSync(join(subagents, 'notes.txt'), 'x');
      const past = new ClaudeTranscriptSessionSource({
        configDir: root,
        maxSubagentEntries: 2,
      });
      const [again] = (await past.discover()).sessions;
      expect((await past.read(again!)).sourceWriteAt).toBe(main.toISOString());
    });

    // Review: subagent transcripts are read only inside the projects root.
    // A session folder, or its subagents folder, linked elsewhere is not read.
    test('a session or subagents folder linked outside the projects root is not read', async () => {
      const now = Date.now();
      for (const linked of ['session', 'subagents'] as const) {
        const root = fixtureDir();
        const outside = fixtureDir();
        const directory = join(root, 'projects', 'encoded-project');
        mkdirSync(directory, { recursive: true });
        const transcript = join(directory, 'session-a.jsonl');
        writeFileSync(
          transcript,
          record({
            type: 'user',
            uuid: 'user-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-07-22T00:00:00.000Z',
            message: { role: 'user', content: 'delegate' },
          }),
        );
        const main = new Date(now - 10 * 60_000);
        stamp(transcript, main);
        const outsideSubagents = join(outside, 'subagents');
        mkdirSync(outsideSubagents, { recursive: true });
        subagent(outsideSubagents, 'agent-0', new Date(now - 30_000));
        if (linked === 'session') {
          symlinkSync(outside, join(directory, 'session-a'), 'dir');
        } else {
          mkdirSync(join(directory, 'session-a'), { recursive: true });
          symlinkSync(
            outsideSubagents,
            join(directory, 'session-a', 'subagents'),
            'dir',
          );
        }
        const source = new ClaudeTranscriptSessionSource({ configDir: root });
        const [session] = (await source.discover()).sessions;
        expect(
          (await source.read(session!)).sourceWriteAt,
          `${linked} folder linked outside`,
        ).toBe(main.toISOString());
      }
    });

    test('a scan is reused while the directory is unchanged, for 25 seconds', async () => {
      const root = fixtureDir();
      let clock = Date.now();
      const { transcript, subagents } = sessionWithSubagents(root);
      stamp(transcript, new Date(clock - 10 * 60_000));
      const file = subagent(subagents, 'agent-0', new Date(clock - 60_000));
      const directoryTime = new Date(clock - 120_000);
      stamp(subagents, directoryTime);
      const source = new ClaudeTranscriptSessionSource({
        configDir: root,
        now: () => clock,
      });
      const [session] = (await source.discover()).sessions;
      const first = await source.read(session!);
      expect(first.sourceWriteAt).toBe(new Date(clock - 60_000).toISOString());
      // A subagent appends: its file moves, the directory does not.
      stamp(file, new Date(clock - 1_000));
      stamp(subagents, directoryTime);
      clock += 24_000;
      expect((await source.read(session!, first.cursor)).sourceWriteAt).toBe(
        first.sourceWriteAt,
      );
      clock += 2_000;
      expect((await source.read(session!, first.cursor)).sourceWriteAt).toBe(
        new Date(clock - 27_000).toISOString(),
      );
    });
  });

  // Review item 1: a subagent writes its own transcript beside the session's
  // (`<session>/subagents/*.jsonl`) while the main transcript stays silent,
  // so the source reports the newest of those writes, not just its own.
  test("reports the newest write of the transcript and its subagents' transcripts", async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    writeFileSync(
      transcript,
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'delegate this' },
      }),
    );
    const now = Date.now();
    const mainWrite = new Date(now - 10 * 60_000);
    utimesSync(transcript, mainWrite, mainWrite);
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;
    const alone = await source.read(session!);
    expect(alone.sourceWriteAt).toBe(mainWrite.toISOString());

    const subagents = join(directory, 'session-a', 'subagents');
    mkdirSync(subagents, { recursive: true });
    const sidechain = join(subagents, 'agent-a1.jsonl');
    writeFileSync(sidechain, record({ type: 'assistant', isSidechain: true }));
    const subagentWrite = new Date(now - 60_000);
    utimesSync(sidechain, subagentWrite, subagentWrite);
    // A metadata file beside it is not a transcript write.
    const meta = join(subagents, 'agent-a1.meta.json');
    writeFileSync(meta, '{}');
    const later = new Date(now);
    utimesSync(meta, later, later);

    const withSubagent = await source.read(session!, alone.cursor);
    expect(withSubagent.sourceWriteAt).toBe(subagentWrite.toISOString());

    // A session whose own transcript is hours old is not scanned.
    const old = new Date(now - 3 * 60 * 60_000);
    utimesSync(transcript, old, old);
    const stale = await source.read(session!, withSubagent.cursor);
    expect(stale.sourceWriteAt).toBe(old.toISOString());
  });

  test('an isolated history root does not scan the authenticated CLI home', async () => {
    const authenticatedHome = fixtureDir();
    const isolatedHistory = fixtureDir();
    const directory = join(authenticatedHome, 'projects', 'project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'host-session.jsonl'),
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'host-session',
        cwd: '/workspace',
        timestamp: '2026-09-08T00:00:00Z',
        message: { role: 'user', content: 'Host-only history' },
      }),
    );
    vi.stubEnv('CLAUDE_CONFIG_DIR', authenticatedHome);
    vi.stubEnv('STATION_EXTERNAL_CLAUDE_SOURCE_ROOT', isolatedHistory);
    expect(
      (await new ClaudeTranscriptSessionSource().discover()).sessions,
    ).toHaveLength(0);
    expect(
      (
        await new ClaudeTranscriptSessionSource({
          configDir: authenticatedHome,
        }).discover()
      ).sessions,
    ).toHaveLength(1);
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(authenticatedHome);
  });
  test('exposes its stable source-owned kind', () => {
    const source = new ClaudeTranscriptSessionSource({
      configDir: fixtureDir(),
    });

    expect(source.provider).toBe('claude');
    expect(source.kind).toBe('claude-transcript');
  });

  test('binds descriptors to one opaque Claude config home across restart and rejects home replacement', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-09-06T00:00:00.000Z',
        message: { role: 'user', content: 'authored fixture' },
      }),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    expect(session.affinity).toMatchObject({
      kind: 'claude-config-home',
      ref: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(session.affinity)).not.toContain(root);
    expect(source.resolveSourceHome(session.affinity)).toBe(realpathSync(root));

    const restarted = new ClaudeTranscriptSessionSource({ configDir: root });
    const [rediscovered] = (await restarted.discover()).sessions;
    expect(rediscovered.affinity).toEqual(session.affinity);
    expect(restarted.resolveSourceHome(session.affinity)).toBe(
      realpathSync(root),
    );

    const otherRoot = fixtureDir();
    mkdirSync(join(otherRoot, 'projects'), { recursive: true });
    const other = new ClaudeTranscriptSessionSource({ configDir: otherRoot });
    expect(other.resolveSourceHome(session.affinity)).toBeNull();
    expect(
      source.resolveSourceHome({
        kind: 'codex-config-home',
        ref: session.affinity!.ref,
      }),
    ).toBeNull();
    expect(
      source.resolveSourceHome({
        kind: 'claude-config-home',
        ref: 'not-an-affinity',
      }),
    ).toBeNull();
    expect(
      await source.read({ ...session, affinity: rediscovered.affinity }),
    ).toMatchObject({ outcome: 'ok' });
    expect(
      await source.read({
        ...session,
        affinity: {
          kind: 'claude-config-home',
          ref: '0'.repeat(64),
        },
      }),
    ).toMatchObject({ outcome: 'rejected_candidate', events: [] });

    const movedRoot = `${root}-original`;
    dirs.push(movedRoot);
    renameSync(root, movedRoot);
    mkdirSync(join(root, 'projects'), { recursive: true });
    expect(source.resolveSourceHome(session.affinity)).toBeNull();
    expect(await source.read(session)).toMatchObject({
      outcome: 'rejected_candidate',
      events: [],
    });
  });

  test('emits byte-real Claude per-message usage, cache split, service tier, and request ID', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    // Redacted excerpt from ~/.claude/projects: values and nesting are verbatim;
    // only free text, paths, and opaque IDs are replaced.
    const transcript = join(directory, 'session-a.jsonl');
    writeFileSync(
      transcript,
      record({
        parentUuid: '233c5e72-a261-4ac3-9f4e-2fef3dbe2b0c',
        isSidechain: false,
        type: 'assistant',
        uuid: '119453a0-76b4-410c-9944-baf757dd695a',
        sessionId: 'cb771699-62d0-4f9e-a45c-0fb7d150d1bb',
        session_id: 'cb771699-62d0-4f9e-a45c-0fb7d150d1bb',
        requestId: 'req_011CdNzSXpFPWrt6sxtKNmEX',
        cwd: '[redacted]',
        timestamp: '2026-07-25T15:12:16.410Z',
        effort: 'high',
        userType: 'external',
        entrypoint: 'cli',
        version: '2.1.220',
        gitBranch: 'HEAD',
        message: {
          model: 'claude-opus-5',
          id: 'msg_011CdNzSZtX5vLk9qMo9gVwF',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: '[redacted]' }],
          stop_reason: 'tool_use',
          stop_sequence: null,
          stop_details: null,
          usage: {
            input_tokens: 2,
            cache_creation_input_tokens: 44785,
            cache_read_input_tokens: 0,
            output_tokens: 132,
            server_tool_use: {
              web_search_requests: 0,
              web_fetch_requests: 0,
            },
            service_tier: 'standard',
            cache_creation: {
              ephemeral_1h_input_tokens: 44785,
              ephemeral_5m_input_tokens: 0,
            },
            inference_geo: 'not_available',
            iterations: [
              {
                input_tokens: 2,
                output_tokens: 132,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 44785,
                cache_creation: {
                  ephemeral_5m_input_tokens: 0,
                  ephemeral_1h_input_tokens: 44785,
                },
                type: 'message',
              },
            ],
            speed: 'standard',
          },
          diagnostics: null,
        },
      }),
    );
    writeFileSync(
      transcript,
      record({
        type: 'system',
        subtype: 'turn_duration',
        uuid: 'turn-complete',
        sessionId: 'cb771699-62d0-4f9e-a45c-0fb7d150d1bb',
        timestamp: '2026-07-25T15:12:17.410Z',
      }),
      { flag: 'a' },
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);

    expect(
      result.events.find((event) => event.method === 'token-usage.updated'),
    ).toMatchObject({
      method: 'token-usage.updated',
      turnId: '233c5e72-a261-4ac3-9f4e-2fef3dbe2b0c',
      promptTokens: 2,
      completionTokens: 132,
      totalTokens: 134,
      cacheReadTokens: 0,
      cacheWriteTokens: 44785,
      cacheWriteTokens5m: 0,
      cacheWriteTokens1h: 44785,
      serviceTier: 'standard',
    });
  });

  test('preserves absent assistant usage as no usage event rather than zero-filled usage', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    // Derived from the byte-real excerpt above by removing only `message.usage`:
    // current local transcripts have no assistant records with absent usage.
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'assistant',
          uuid: 'assistant-with-usage',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-12T16:59:19.303Z',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: '[redacted]' }],
            usage: { input_tokens: 2, output_tokens: 154 },
          },
        },
        {
          type: 'assistant',
          uuid: 'assistant-without-usage',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-12T16:59:20.303Z',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: '[redacted]' }],
          },
        },
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'turn-complete',
          sessionId: 'session-a',
          timestamp: '2026-07-12T16:59:21.303Z',
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);

    expect(result.events.map((event) => event.method)).toEqual([
      'content.text-delta',
      'content.text-delta',
      'token-usage.updated',
      'turn.completed',
    ]);
    expect(
      result.events.filter((event) => event.method === 'token-usage.updated'),
    ).toEqual([
      expect.objectContaining({
        promptTokens: 2,
        completionTokens: 154,
        totalTokens: 156,
      }),
    ]);
  });

  test('keeps split and whole reads equivalent when the next user record closes a multi-record turn', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    // Redacted local-transcript shapes and usage values; paths, prose, host,
    // repository, and opaque identifiers are replaced.
    const first = [
      {
        type: 'user',
        uuid: 'turn-1',
        sessionId: 'session-a',
        cwd: '[redacted]',
        timestamp: '2026-07-25T15:12:00.000Z',
        message: { role: 'user', content: '[redacted]' },
      },
      {
        type: 'assistant',
        uuid: 'call-1',
        sessionId: 'session-a',
        timestamp: '2026-07-25T15:12:01.000Z',
        message: {
          content: [{ type: 'text', text: '[redacted]' }],
          usage: {
            input_tokens: 2,
            output_tokens: 132,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 44785,
            cache_creation: {
              ephemeral_5m_input_tokens: 0,
              ephemeral_1h_input_tokens: 44785,
            },
            service_tier: 'standard',
          },
        },
      },
      {
        type: 'assistant',
        uuid: 'call-2',
        sessionId: 'session-a',
        timestamp: '2026-07-25T15:12:02.000Z',
        message: {
          content: [{ type: 'text', text: '[redacted]' }],
          usage: {
            input_tokens: 3,
            output_tokens: 4,
            cache_read_input_tokens: 5,
            cache_creation_input_tokens: 6,
            cache_creation: {
              ephemeral_5m_input_tokens: 7,
              ephemeral_1h_input_tokens: 8,
            },
            service_tier: 'standard',
          },
        },
      },
    ]
      .map(record)
      .join('');
    const second = [
      {
        type: 'user',
        uuid: 'turn-2',
        sessionId: 'session-a',
        cwd: '[redacted]',
        timestamp: '2026-07-25T15:12:03.000Z',
        message: { role: 'user', content: 'next question' },
      },
    ]
      .map(record)
      .join('');
    writeFileSync(transcript, first);
    const incremental = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await incremental.discover()).sessions;
    const beforeClose = await incremental.read(session);
    expect(
      beforeClose.events.some(
        (event) => event.method === 'token-usage.updated',
      ),
    ).toBe(false);
    writeFileSync(transcript, second, { flag: 'a' });
    const afterClose = await incremental.read(session, beforeClose.cursor);
    const wholeSource = new ClaudeTranscriptSessionSource({ configDir: root });
    const [fullSession] = (await wholeSource.discover()).sessions;
    const once = await wholeSource.read(fullSession);
    const usage = [...beforeClose.events, ...afterClose.events].filter(
      (event) => event.method === 'token-usage.updated',
    );
    expect(usage).toEqual([
      expect.objectContaining({
        promptTokens: 5,
        completionTokens: 136,
        totalTokens: 141,
        cacheReadTokens: 5,
        cacheWriteTokens: 44791,
        cacheWriteTokens5m: 7,
        cacheWriteTokens1h: 44793,
        serviceTier: 'standard',
      }),
    ]);
    expect(usage).toEqual(
      once.events.filter((event) => event.method === 'token-usage.updated'),
    );
  });

  test('defers a straddled turn from a pre-aggregation object cursor after upgrade', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const first = [
      {
        type: 'user',
        uuid: 'turn-1',
        sessionId: 'session-a',
        cwd: '[redacted]',
        timestamp: '2026-07-25T15:12:00.000Z',
        message: { role: 'user', content: 'first question' },
      },
      {
        type: 'assistant',
        uuid: 'call-1',
        sessionId: 'session-a',
        timestamp: '2026-07-25T15:12:01.000Z',
        message: {
          content: [{ type: 'text', text: '[redacted]' }],
          usage: { input_tokens: 2, output_tokens: 3 },
        },
      },
      {
        type: 'assistant',
        uuid: 'call-2',
        sessionId: 'session-a',
        timestamp: '2026-07-25T15:12:02.000Z',
        message: {
          content: [{ type: 'text', text: '[redacted]' }],
          usage: { input_tokens: 5, output_tokens: 7 },
        },
      },
    ].map(record);
    const second = record({
      type: 'user',
      uuid: 'turn-2',
      sessionId: 'session-a',
      cwd: '[redacted]',
      timestamp: '2026-07-25T15:12:03.000Z',
      message: { role: 'user', content: 'next question' },
    });
    writeFileSync(transcript, [...first, second].join(''));
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session, {
      offset: first[1].length + first[0].length,
      turnId: 'turn-1',
    });

    expect(
      result.events.filter((event) => event.method === 'token-usage.updated'),
    ).toEqual([]);
  });

  test('flushes a turn with no turn_duration exactly once when the next string user message starts', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'turn-1',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:00.000Z',
          message: { role: 'user', content: 'first question' },
        },
        {
          type: 'assistant',
          uuid: 'call-1',
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:01.000Z',
          message: {
            content: [{ type: 'text', text: '[redacted]' }],
            usage: { input_tokens: 2, output_tokens: 3 },
          },
        },
        {
          type: 'user',
          uuid: 'turn-2',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:02.000Z',
          message: { role: 'user', content: 'second question' },
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);

    expect(
      result.events.filter((event) => event.method === 'token-usage.updated'),
    ).toEqual([
      expect.objectContaining({
        turnId: 'turn-1',
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
      }),
    ]);
  });

  test('drops a token count that is not a safe non-negative integer', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'turn-1',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:00.000Z',
          message: { role: 'user', content: 'first question' },
        },
        {
          type: 'assistant',
          uuid: 'call-1',
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:01.000Z',
          message: {
            content: [{ type: 'text', text: '[redacted]' }],
            usage: {
              input_tokens: 1.5,
              output_tokens: 9_007_199_254_740_992,
              cache_read_input_tokens: 4,
            },
          },
        },
        {
          type: 'user',
          uuid: 'turn-2',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:02.000Z',
          message: { role: 'user', content: 'second question' },
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);

    // The valid dimension is still observed; the fractional and unsafe ones are
    // absent rather than rounded, so the persisted accumulator stays restorable
    // under the durable cursor's validator.
    const [usage] = result.events.filter(
      (event) => event.method === 'token-usage.updated',
    );
    expect(usage).toEqual(
      expect.objectContaining({ turnId: 'turn-1', cacheReadTokens: 4 }),
    );
    expect(usage).not.toHaveProperty('promptTokens');
    expect(usage).not.toHaveProperty('completionTokens');
  });

  test('keeps a turn_duration-flushed turn at one event while later turns use the next-user boundary', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'turn-1',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:00.000Z',
          message: { role: 'user', content: 'first question' },
        },
        {
          type: 'assistant',
          uuid: 'call-1',
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:01.000Z',
          message: {
            content: [{ type: 'text', text: '[redacted]' }],
            usage: { input_tokens: 2, output_tokens: 3 },
          },
        },
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'complete-1',
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:02.000Z',
        },
        {
          type: 'user',
          uuid: 'turn-2',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:03.000Z',
          message: { role: 'user', content: 'second question' },
        },
        {
          type: 'assistant',
          uuid: 'call-2',
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:04.000Z',
          message: {
            content: [{ type: 'text', text: '[redacted]' }],
            usage: { input_tokens: 5, output_tokens: 7 },
          },
        },
        {
          type: 'user',
          uuid: 'turn-3',
          sessionId: 'session-a',
          cwd: '[redacted]',
          timestamp: '2026-07-25T15:12:05.000Z',
          message: { role: 'user', content: 'third question' },
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);
    const usage = result.events.filter(
      (event) => event.method === 'token-usage.updated',
    );

    expect(usage).toEqual([
      expect.objectContaining({
        turnId: 'turn-1',
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
      }),
      expect.objectContaining({
        turnId: 'turn-2',
        promptTokens: 5,
        completionTokens: 7,
        totalTokens: 12,
      }),
    ]);
  });

  test.each(['turn-1', 'call-1', 'unknown-record'])(
    'a late duration for %s cannot split the next turn across persisted reads',
    async (parentUuid) => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const transcript = join(directory, 'session-a.jsonl');
      const user = (uuid: string) => ({
        type: 'user',
        uuid,
        sessionId: 'session-a',
        cwd: '[redacted]',
        timestamp: '2026-07-25T15:12:00.000Z',
        message: { role: 'user', content: 'question' },
      });
      const assistant = (
        uuid: string,
        parent: string,
        input: number,
        output: number,
      ) => ({
        type: 'assistant',
        uuid,
        parentUuid: parent,
        sessionId: 'session-a',
        timestamp: '2026-07-25T15:12:01.000Z',
        message: {
          content: [{ type: 'text', text: 'answer' }],
          usage: { input_tokens: input, output_tokens: output },
        },
      });
      const first = [
        user('turn-1'),
        assistant('call-1', 'turn-1', 2, 3),
        user('turn-2'),
        assistant('call-2a', 'turn-2', 5, 7),
      ];
      const second = [
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'late-complete-1',
          parentUuid,
          sessionId: 'session-a',
          timestamp: '2026-07-25T15:12:02.000Z',
        },
        assistant('call-2b', 'call-2a', 11, 13),
        user('turn-3'),
      ];
      writeFileSync(transcript, first.map(record).join(''));
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const before = await source.read(session);
      writeFileSync(transcript, second.map(record).join(''), { flag: 'a' });
      const restarted = new ClaudeTranscriptSessionSource({ configDir: root });
      const [restoredSession] = (await restarted.discover()).sessions;
      const after = await restarted.read(
        restoredSession,
        JSON.parse(JSON.stringify(before.cursor)),
      );
      const events = [...before.events, ...after.events];
      expect(
        events.filter(
          (event) =>
            event.method === 'token-usage.updated' && event.turnId === 'turn-2',
        ),
      ).toEqual([
        expect.objectContaining({
          promptTokens: 16,
          completionTokens: 20,
          totalTokens: 36,
        }),
      ]);
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual(parentUuid === 'unknown-record' ? [] : ['turn-1']);
      const whole = new ClaudeTranscriptSessionSource({ configDir: root });
      const [wholeSession] = (await whole.discover()).sessions;
      expect(events).toEqual((await whole.read(wholeSession)).events);
    },
  );

  test.each(['full', 'aligned', 'unavailable'])(
    'an older aggregation cursor recovers only an available user boundary (%s)',
    async (window) => {
      const boundaryAvailable = window !== 'unavailable';
      const root = fixtureDir();
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const transcript = join(directory, 'session-a.jsonl');
      const prefix = record({
        type: 'user',
        uuid: 'prior-turn',
        sessionId: 'session-a',
        cwd: '[redacted]',
        message: { role: 'user', content: 'prior question' },
      });
      writeFileSync(
        transcript,
        prefix +
          [
            {
              type: 'user',
              uuid: 'turn-1',
              sessionId: 'session-a',
              cwd: '[redacted]',
              promptSource: 'sdk',
              turnOrigin: 'sdk',
              message: {
                role: 'user',
                content: [
                  { type: 'text', text: 'Context café\n' },
                  { type: 'text', text: 'question'.repeat(500) },
                ],
              },
            },
            {
              type: 'user',
              uuid: 'summary',
              isCompactSummary: true,
              isVisibleInTranscriptOnly: true,
              message: { role: 'user', content: 'Synthetic summary' },
            },
            {
              type: 'assistant',
              uuid: 'call-1',
              parentUuid: 'turn-1',
              message: {
                content: [],
                usage: { input_tokens: 5, output_tokens: 7 },
              },
            },
          ]
            .map(record)
            .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const before = await source.read(session);
      expect(
        before.events.filter((event) => event.method === 'turn.started'),
      ).toMatchObject([
        { turnId: 'prior-turn', prompt: 'prior question' },
        { turnId: 'turn-1', prompt: `Context café\n${'question'.repeat(500)}` },
      ]);
      if (typeof before.cursor === 'number')
        throw new Error('missing aggregation cursor');
      const { sourceState: _ancestry, ...oldCursor } = before.cursor;
      writeFileSync(
        transcript,
        record({
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'ignore-summary-completion',
          parentUuid: 'summary',
        }) +
          record({
            type: 'system',
            subtype: 'turn_duration',
            uuid: 'complete-1',
            timestamp: '2026-07-22T00:00:03.000Z',
            parentUuid: 'call-1',
          }),
        { flag: 'a' },
      );
      const restarted = new ClaudeTranscriptSessionSource({
        configDir: root,
        ...(window === 'full'
          ? {}
          : {
              maxBytes:
                window === 'aligned'
                  ? oldCursor.offset - Buffer.byteLength(prefix, 'utf8')
                  : 512,
            }),
      });
      const [restoredSession] = (await restarted.discover()).sessions;
      const after = await restarted.read(
        restoredSession,
        JSON.parse(JSON.stringify(oldCursor)),
      );
      expect(after.events).toEqual(
        boundaryAvailable
          ? [
              expect.objectContaining({
                method: 'token-usage.updated',
                turnId: 'turn-1',
                promptTokens: 5,
                completionTokens: 7,
                totalTokens: 12,
              }),
              expect.objectContaining({
                method: 'turn.completed',
                turnId: 'turn-1',
                createdAt: '2026-07-22T00:00:03.000Z',
              }),
            ]
          : [],
      );
      expect(
        (await restarted.read(restoredSession, after.cursor)).events,
      ).toEqual([]);
      if (!boundaryAvailable) {
        writeFileSync(
          transcript,
          record({
            type: 'user',
            uuid: 'turn-2',
            sessionId: 'session-a',
            message: { role: 'user', content: 'next question' },
          }),
          { flag: 'a' },
        );
        const next = await restarted.read(restoredSession, after.cursor);
        expect(
          next.events.filter((event) => event.method === 'token-usage.updated'),
        ).toEqual([
          expect.objectContaining({ turnId: 'turn-1', totalTokens: 12 }),
        ]);
      }
    },
  );

  test('a usage flush split by the event cap persists a coherent pre-record cursor', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'turn-1',
          sessionId: 'session-a',
          cwd: '[redacted]',
          message: { role: 'user', content: 'first' },
        },
        {
          type: 'assistant',
          uuid: 'call-1',
          parentUuid: 'turn-1',
          message: {
            content: [],
            usage: { input_tokens: 5, output_tokens: 7 },
          },
        },
        {
          type: 'user',
          uuid: 'turn-2',
          sessionId: 'session-a',
          cwd: '[redacted]',
          message: { role: 'user', content: 'second' },
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxEvents: 1,
    });
    const [session] = (await source.discover()).sessions;
    const first = await source.read(session);
    const atFlush = await source.read(session, first.cursor);
    expect(atFlush.events).toEqual([
      expect.objectContaining({
        method: 'token-usage.updated',
        turnId: 'turn-1',
        totalTokens: 12,
      }),
    ]);
    expect(typeof atFlush.cursor).toBe('object');
    if (typeof atFlush.cursor === 'number')
      throw new Error('missing aggregation cursor');
    expect(atFlush.cursor.turnId).toBe('turn-1');
    expect(atFlush.cursor.usage?.turnId).toBe(atFlush.cursor.turnId);
    const resumed = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxEvents: 1,
    });
    const [restoredSession] = (await resumed.discover()).sessions;
    const afterFlush = await resumed.read(
      restoredSession,
      JSON.parse(JSON.stringify(atFlush.cursor)),
    );
    expect(afterFlush.events).toEqual([
      expect.objectContaining({ method: 'turn.started', turnId: 'turn-2' }),
    ]);
    expect(
      typeof afterFlush.cursor === 'number'
        ? undefined
        : afterFlush.cursor.usage?.turnId,
    ).toBe('turn-2');
  });

  test('long turns keep ancestry cursor state within the follower storage bound', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const rows = [
      record({
        type: 'user',
        uuid: 'turn-1',
        sessionId: 'session-a',
        cwd: '[redacted]',
        message: { role: 'user', content: 'question' },
      }),
    ];
    for (let index = 0; index < 2000; index += 1) {
      rows.push(
        record({
          type: 'assistant',
          uuid: `call-${index}`,
          parentUuid: index === 0 ? 'turn-1' : `call-${index - 1}`,
          message: {
            content: [],
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        }),
      );
    }
    writeFileSync(join(directory, 'session-a.jsonl'), rows.join(''));
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;
    const result = await source.read(session);
    if (typeof result.cursor === 'number')
      throw new Error('missing source cursor state');
    expect(result.cursor.usage?.promptTokens).toBe(2000);
    expect(
      Buffer.byteLength(JSON.stringify(result.cursor.sourceState), 'utf8'),
    ).toBeLessThan(128 * 1024);
    expect(Array.isArray(result.cursor.sourceState?.recordTurns)).toBe(true);
    expect(JSON.stringify(result.cursor.sourceState)).not.toContain(
      'call-1999',
    );
  });

  test('discovers only regular JSONL transcripts below the canonical projects root', async () => {
    const root = fixtureDir();
    const projects = join(root, 'projects');
    const nested = join(projects, 'encoded-project');
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      join(nested, 'session-a.jsonl'),
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
      }),
    );
    writeFileSync(join(nested, 'ignore.txt'), 'not a transcript');
    const outside = join(root, 'outside.jsonl');
    writeFileSync(outside, '{}\n');
    symlinkSync(outside, join(nested, 'escaped.jsonl'));

    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const discovered = await source.discover();

    expect(discovered.outcome).toBe('rejected_candidate');
    expect(discovered.sessions).toHaveLength(1);
    expect(discovered.sessions[0]).toMatchObject({
      provider: 'claude',
      sessionId: 'session-a',
      threadId: expect.stringMatching(/^external:claude:[a-f0-9]+$/),
      cwd: '/workspace/project',
    });
    expect(discovered.sessions[0].threadId).not.toContain('session-a');
    expect(JSON.stringify(discovered)).not.toContain(outside);
  });

  test('defers an incomplete trailing record until its terminating newline arrives', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    writeFileSync(
      transcript,
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'first' },
      }) +
        JSON.stringify({
          type: 'assistant',
          uuid: 'assistant-1',
          sessionId: 'session-a',
          timestamp: '2026-07-22T00:00:01.000Z',
          message: { content: [{ type: 'text', text: 'second' }] },
        }),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const first = await source.read(session);
    expect(first.events.map((event) => event.method)).toEqual(['turn.started']);
    expect(first.outcome).toBe('incomplete_tail');

    writeFileSync(transcript, '\n', { flag: 'a' });
    const second = await source.read(session, first.cursor);
    expect(second.events.map((event) => event.method)).toEqual([
      'content.text-delta',
    ]);
  });

  test('uses absolute file offsets for UUID-less records across incremental reads', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const uuidLess = record({
      type: 'user',
      sessionId: 'session-a',
      cwd: '/workspace/project',
      timestamp: '2026-07-22T00:00:00.000Z',
      message: { role: 'user', content: 'same text' },
    });
    writeFileSync(transcript, uuidLess);
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const first = await source.read(session);
    writeFileSync(transcript, uuidLess, { flag: 'a' });
    const second = await source.read(session, first.cursor);

    expect(first.events).toHaveLength(1);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].eventId).not.toBe(first.events[0].eventId);
  });

  test('maps supported Claude records with deterministic canonical IDs and bounded content', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'user-1',
          sessionId: 'session-a',
          cwd: '/workspace/project',
          timestamp: '2026-07-22T00:00:00.000Z',
          promptSource: 'sdk',
          turnOrigin: 'sdk',
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'Contexte café  \n' },
              { type: 'text', text: '  Résumé Δ\t\n\nsecond.  ' },
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: 'image/png',
                  data: 'YWJj',
                },
              },
            ],
          },
        },
        {
          type: 'user',
          uuid: 'unattributed-reminder',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Reminder' }],
          },
        },
        {
          type: 'user',
          uuid: 'meta-reminder',
          isMeta: true,
          promptSource: 'sdk',
          turnOrigin: 'sdk',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Reminder' }],
          },
        },
        {
          type: 'user',
          uuid: 'synthetic-skill',
          isSynthetic: true,
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Skill body' }],
          },
        },
        {
          type: 'assistant',
          uuid: 'assistant-1',
          sessionId: 'session-a',
          timestamp: '2026-07-22T00:00:01.000Z',
          message: {
            content: [
              { type: 'thinking', thinking: 'reasoning' },
              { type: 'text', text: 'answer' },
              {
                type: 'tool_use',
                id: 'tool-1',
                name: 'Read',
                input: { path: '/private/path' },
              },
            ],
          },
        },
        {
          type: 'user',
          uuid: 'tool-result-1',
          sessionId: 'session-a',
          timestamp: '2026-07-22T00:00:02.000Z',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tool-1', content: 'result' },
            ],
          },
        },
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'complete-1',
          sessionId: 'session-a',
          timestamp: '2026-07-22T00:00:03.000Z',
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    const first = await source.read(session);
    const second = await source.read(session);

    expect(first.events[0]).toMatchObject({
      method: 'turn.started',
      turnId: 'user-1',
      prompt: 'Contexte café  \n  Résumé Δ\t\n\nsecond.  ',
    });
    expect(first.events.map((event) => event.method)).toEqual([
      'turn.started',
      'content.reasoning-delta',
      'content.text-delta',
      'tool.started',
      'tool.completed',
      'turn.completed',
    ]);
    expect(new Set(first.events.map((event) => event.turnId))).toEqual(
      new Set(['user-1']),
    );
    expect(
      projectSessionLifecycle({
        session: {
          provider: 'claude',
          threadId: session.threadId,
          status: 'running',
          createdAt: session.createdAt,
          updatedAt: session.createdAt,
        },
        events: first.events.slice(0, -1),
      }).lifecycleState,
    ).toBe('running');
    expect(first.events.map((event) => event.eventId)).toEqual(
      second.events.map((event) => event.eventId),
    );
    expect(
      first.events.every((event) =>
        event.eventId.startsWith('attached:claude:'),
      ),
    ).toBe(true);
    expect(
      first.events.find((event) => event.method === 'tool.started'),
    ).toMatchObject({
      toolName: 'Read',
      arguments: { path: '/private/path' },
    });
  });

  test.each([
    [
      '<task-notification>\n<status>completed</status>\n</task-notification>',
      undefined,
      'Background task finished',
    ],
    [
      '<task-notification>\n<status>failed</status>\n</task-notification>',
      undefined,
      'Background task failed',
    ],
    [
      '<task-notification>\n<status>killed</status>\n</task-notification>',
      undefined,
      'Background task stopped',
    ],
    [
      '<task-notification>\n<status>stopped</status>\n</task-notification>',
      undefined,
      'Background task stopped',
    ],
    [
      'Monitor reported an update',
      { kind: 'task-notification' },
      'Background task update',
    ],
  ])(
    'projects a trailing notice (%s) without adding a message bubble',
    async (content, origin, label) => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const metadata = {
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
      };
      const prompt = '<task-notification>Sample markup</task-notification>';
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            ...metadata,
            type: 'user',
            uuid: 'user-1',
            origin: { source: 'unrecognized' },
            message: { role: 'user', content: prompt },
          },
          {
            ...metadata,
            type: 'assistant',
            uuid: 'assistant-1',
            parentUuid: 'user-1',
            message: { content: [{ type: 'text', text: 'Checked.' }] },
          },
          {
            ...metadata,
            type: 'system',
            subtype: 'turn_duration',
            uuid: 'done-1',
            parentUuid: 'assistant-1',
          },
          {
            ...metadata,
            type: 'user',
            uuid: 'notice-1',
            parentUuid: 'done-1',
            promptSource: 'system',
            origin,
            message: { role: 'user', content },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const { events } = await source.read(session);

      expect(projectRuntimeEventsToMessages(events)).toMatchObject([
        { role: 'user', parts: [{ text: prompt }] },
        { role: 'assistant', parts: [{ text: 'Checked.' }] },
        { role: 'system', parts: [{ type: 'transcript-marker', text: label }] },
      ]);
    },
  );

  test('reuses an empty provider turn for consecutive notices across a resumed read', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const base = {
      sessionId: 'session-a',
      cwd: '/workspace/project',
      timestamp: '2026-07-22T00:00:00.000Z',
    };
    const notice = {
      ...base,
      type: 'user',
      origin: { kind: 'task-notification' },
      message: { role: 'user', content: 'Background task update' },
    };
    writeFileSync(transcript, record({ ...notice, uuid: 'notice-1' }));
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;
    const first = await source.read(session);
    writeFileSync(
      transcript,
      [
        { ...notice, uuid: 'notice-2', parentUuid: 'notice-1' },
        {
          ...base,
          type: 'assistant',
          uuid: 'reply-1',
          parentUuid: 'notice-2',
          message: { content: [{ type: 'text', text: 'Both jobs finished.' }] },
        },
        {
          ...base,
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'done-1',
          parentUuid: 'reply-1',
        },
      ]
        .map(record)
        .join(''),
      { flag: 'a' },
    );

    const resumed = new ClaudeTranscriptSessionSource({ configDir: root });
    const [resumedSession] = (await resumed.discover()).sessions;
    const second = await resumed.read(
      resumedSession,
      JSON.parse(JSON.stringify(first.cursor)),
    );
    const events = [...first.events, ...second.events];
    expect(events).toMatchObject([
      { method: 'extension.notification', type: 'background-task-update' },
      {
        method: 'turn.started',
        turnId: 'notice-1',
        metadata: { trigger: PROVIDER_TURN_TRIGGER },
      },
      { method: 'extension.notification', type: 'background-task-update' },
      {
        method: 'content.text-delta',
        turnId: 'notice-1',
        delta: 'Both jobs finished.',
      },
      { method: 'turn.completed', turnId: 'notice-1' },
    ]);
    expect(projectRuntimeEventsToMessages(events.slice(0, 3))).toMatchObject([
      { role: 'system', parts: [{ text: 'Background task update' }] },
      { role: 'system', parts: [{ text: 'Background task update' }] },
    ]);
  });

  test('closes a displaced provider turn once across a cursor split and late durations', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const base = {
      sessionId: 'session-a',
      cwd: '/workspace/project',
      timestamp: '2026-07-22T00:00:00.000Z',
    };
    const notice = {
      ...base,
      type: 'user',
      origin: { kind: 'task-notification' },
      message: { role: 'user', content: 'Background task update' },
    };
    const duration = (parentUuid: string) => ({
      ...base,
      type: 'system',
      subtype: 'turn_duration',
      uuid: `done-${parentUuid}`,
      parentUuid,
    });
    writeFileSync(
      transcript,
      [
        { ...notice, uuid: 'notice-1' },
        { ...notice, uuid: 'notice-2', parentUuid: 'notice-1' },
        {
          ...base,
          type: 'user',
          uuid: 'typed',
          parentUuid: 'notice-2',
          message: { role: 'user', content: 'My question' },
        },
        duration('notice-1'),
        duration('notice-2'),
        {
          ...base,
          type: 'assistant',
          uuid: 'reply',
          parentUuid: 'typed',
          message: { content: [{ type: 'text', text: 'My answer' }] },
        },
        duration('reply'),
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxEvents: 4,
    });
    const [session] = (await source.discover()).sessions;
    const first = await source.read(session);
    expect(first.hasMore).toBe(true);
    expect(first.events.at(-1)).toMatchObject({
      method: 'turn.completed',
      turnId: 'notice-1',
      metadata: { claudeProviderDisplaced: true },
    });
    const second = await source.read(
      session,
      JSON.parse(JSON.stringify(first.cursor)),
    );
    const events = [...first.events, ...second.events];
    expect(
      events
        .filter(({ method }) => method === 'turn.completed')
        .map(({ turnId }) => turnId),
    ).toEqual(['notice-1', 'typed']);
    const fresh = new ClaudeTranscriptSessionSource({ configDir: root });
    const [freshSession] = (await fresh.discover()).sessions;
    expect(events).toEqual((await fresh.read(freshSession)).events);
    expect(
      projectRuntimeEventsToMessages(events, { markEndedTurns: true }),
    ).toMatchObject([
      { role: 'system', parts: [{ text: 'Background task update' }] },
      { role: 'system', parts: [{ text: 'Background task update' }] },
      { role: 'user', parts: [{ text: 'My question' }] },
      {
        role: 'assistant',
        parts: [{ text: 'My answer' }],
        metadata: { turnId: 'typed', turnEnded: 'completed' },
      },
    ]);
  });

  test.each([
    { direction: undefined, followingReply: false },
    { direction: undefined, followingReply: true },
    { direction: 'newest' as const, followingReply: false },
    { direction: 'newest' as const, followingReply: true },
  ])(
    'replays a late Claude terminal with direction $direction and following reply $followingReply',
    async ({ direction, followingReply }) => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const records = [
        {
          type: 'user',
          uuid: 'person-1',
          sessionId: 'session-a',
          cwd: '/workspace/project',
          message: { role: 'user', content: 'Check links.' },
        },
        {
          type: 'assistant',
          uuid: 'reply-1',
          parentUuid: 'person-1',
          message: { content: [{ type: 'text', text: 'Checking.' }] },
        },
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'done-1',
          parentUuid: 'reply-1',
        },
        {
          type: 'user',
          uuid: 'notice',
          parentUuid: 'done-1',
          promptSource: 'system',
          origin: { kind: 'task-notification' },
          message: {
            role: 'user',
            content:
              '<task-notification>\n<status>completed</status>\n</task-notification>',
          },
        },
        {
          type: 'assistant',
          uuid: 'background-reply',
          parentUuid: 'notice',
          message: { content: [{ type: 'text', text: 'Links checked.' }] },
        },
        {
          type: 'user',
          uuid: 'person-2',
          parentUuid: 'background-reply',
          promptSource: 'typed',
          message: { role: 'user', content: 'What changed?' },
        },
        ...(followingReply
          ? [
              {
                type: 'assistant',
                uuid: 'reply-2',
                parentUuid: 'person-2',
                message: { content: [{ type: 'text', text: 'The links.' }] },
              },
            ]
          : []),
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'background-done',
          parentUuid: 'background-reply',
        },
        {
          type: 'system',
          subtype: 'turn_duration',
          uuid: 'done-2',
          parentUuid: followingReply ? 'reply-2' : 'person-2',
        },
      ];
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        records
          .map((entry, index) =>
            record({
              ...entry,
              timestamp: new Date(
                Date.UTC(2026, 11, 12, 0, 0, index),
              ).toISOString(),
            }),
          )
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const { events: completeEvents } = await source.read(session);
      const events = completeEvents.slice(0, -1);
      const followingTerminal = completeEvents.at(-1)!;
      expect(followingTerminal).toMatchObject({
        method: 'turn.completed',
        turnId: 'person-2',
      });
      expect(events.map(({ method, turnId }) => [method, turnId])).toEqual([
        ['turn.started', 'person-1'],
        ['content.text-delta', 'person-1'],
        ['turn.completed', 'person-1'],
        ['extension.notification', 'person-1'],
        ['turn.started', 'notice'],
        ['content.text-delta', 'notice'],
        ['turn.started', 'person-2'],
        ...(followingReply ? [['content.text-delta', 'person-2']] : []),
        ['turn.completed', 'notice'],
      ]);

      const store = new EventStore(join(root, 'events.sqlite'));
      try {
        for (const event of events) store.appendEvent(event);
        const latest = store.listEventWindowByTurn(session.threadId, {
          direction,
          turnLimit: 2,
        });
        expect(latest.nextCursor).toEqual(expect.any(String));
        const older = store.listEventWindowByTurn(session.threadId, {
          direction,
          turnLimit: 2,
          cursor: latest.nextCursor,
        });
        const full = store.listEventWindowByTurn(session.threadId, {
          direction,
          turnLimit: 3,
        });
        expect(latest.events.map(({ payload }) => payload)).toEqual(
          events.slice(3),
        );
        expect(older.events.map(({ payload }) => payload)).toEqual(
          events.slice(0, 3),
        );
        expect(older.hasMore).toBe(false);
        expect(full.events).toEqual([...older.events, ...latest.events]);
        const notice = [
          'system',
          'Background task finished',
          undefined,
          undefined,
          undefined,
        ];
        const followingPrompt = [
          'user',
          'What changed?',
          'person-2',
          undefined,
          undefined,
        ];
        const summarize = (page: typeof events, markEndedTurns: boolean) =>
          projectRuntimeEventsToMessages(
            page,
            markEndedTurns ? { markEndedTurns } : undefined,
          ).map(({ role, parts, metadata }) => [
            role,
            parts.map(({ text }) => text).join(''),
            role === 'system' ? undefined : metadata?.turnId,
            metadata?.turnEnded,
            metadata?.answerEligible,
          ]);
        for (const markEnded of [false, true]) {
          const ended = markEnded ? 'completed' : undefined;
          const earlier = [
            ['user', 'Check links.', 'person-1', undefined, undefined],
            ['assistant', 'Checking.', 'person-1', ended, true],
          ];
          const following = followingReply
            ? [['assistant', 'The links.', 'person-2', undefined, undefined]]
            : [];
          const later = [
            notice,
            ['assistant', 'Links checked.', 'notice', ended, true],
            followingPrompt,
            ...following,
          ];
          expect(
            summarize(
              older.events.map(({ payload }) => payload),
              markEnded,
            ),
          ).toEqual(earlier);
          expect(
            summarize(
              latest.events.map(({ payload }) => payload),
              markEnded,
            ),
          ).toEqual(later);
          expect(
            summarize(
              full.events.map(({ payload }) => payload),
              markEnded,
            ),
          ).toEqual([...earlier, ...later]);

          // The terminal can be present in a window with its owner's reply missing.
          const followingOnly = latest.events
            .map(({ payload }) => payload)
            .filter(
              ({ turnId, method }) =>
                turnId === 'person-2' ||
                (turnId === 'notice' && method === 'turn.completed'),
            );
          expect(summarize(followingOnly, markEnded)).toEqual([
            followingPrompt,
            ...following,
          ]);
          expect(summarize(followingOnly.slice(-1), markEnded)).toEqual([]);
        }

        store.appendEvent(followingTerminal);
        const closed = store.listEventWindowByTurn(session.threadId, {
          direction,
          turnLimit: 2,
        });
        for (const markEnded of [false, true]) {
          const ended = markEnded ? 'completed' : undefined;
          expect(
            summarize(
              closed.events.map(({ payload }) => payload),
              markEnded,
            ),
          ).toEqual([
            notice,
            ['assistant', 'Links checked.', 'notice', ended, true],
            followingPrompt,
            ...(followingReply || markEnded
              ? [
                  [
                    'assistant',
                    followingReply ? 'The links.' : '',
                    'person-2',
                    ended,
                    true,
                  ],
                ]
              : []),
          ]);
        }
      } finally {
        store.close();
      }
    },
  );

  test.each(['turn_duration', 'stop_hook_summary'])(
    'keeps the reply to a task notice in its own provider turn after %s',
    async (subtype) => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'encoded-project');
      mkdirSync(directory, { recursive: true });
      const transcript = join(directory, 'session-a.jsonl');
      writeFileSync(
        transcript,
        [
          {
            type: 'user',
            uuid: 'user-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            promptSource: 'typed',
            message: {
              role: 'user',
              content: 'Check the links in the background.',
            },
          },
          {
            type: 'assistant',
            uuid: 'assistant-1',
            parentUuid: 'user-1',
            message: {
              content: [{ type: 'text', text: 'The link checker is running.' }],
              usage: { input_tokens: 10, output_tokens: 2 },
            },
          },
          {
            type: 'system',
            subtype,
            uuid: 'done-1',
            parentUuid: 'assistant-1',
          },
          {
            type: 'user',
            uuid: 'notice-1',
            parentUuid: 'done-1',
            promptSource: 'system',
            origin: { kind: 'task-notification' },
            message: {
              role: 'user',
              content:
                '<task-notification>\n<status>completed</status>\n</task-notification>',
            },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const beforeReply = await source.read(session);

      writeFileSync(
        transcript,
        [
          {
            type: 'assistant',
            uuid: 'tool-use',
            parentUuid: 'notice-1',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'read-links',
                  name: 'Read',
                  input: { file_path: 'links.txt' },
                },
              ],
              usage: { input_tokens: 20, output_tokens: 3 },
            },
          },
          {
            type: 'user',
            uuid: 'tool-result',
            parentUuid: 'tool-use',
            message: {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'read-links',
                  content: 'All links passed.',
                },
              ],
            },
          },
          {
            type: 'assistant',
            uuid: 'assistant-2',
            parentUuid: 'tool-result',
            message: {
              content: [{ type: 'text', text: 'All links passed.' }],
              usage: { input_tokens: 30, output_tokens: 4 },
            },
          },
          {
            type: 'system',
            subtype: 'turn_duration',
            uuid: 'done-2',
            parentUuid: 'assistant-2',
          },
        ]
          .map(record)
          .join(''),
        { flag: 'a' },
      );
      const resumed = new ClaudeTranscriptSessionSource({ configDir: root });
      const [resumedSession] = (await resumed.discover()).sessions;
      const afterReply = await resumed.read(
        resumedSession,
        JSON.parse(JSON.stringify(beforeReply.cursor)),
      );
      const events = [...beforeReply.events, ...afterReply.events];

      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toMatchObject([
        ...(subtype === 'turn_duration' ? [{ turnId: 'user-1' }] : []),
        { turnId: 'notice-1', metadata: { trigger: PROVIDER_TURN_TRIGGER } },
      ]);
      expect(
        events.filter((event) => event.method === 'token-usage.updated'),
      ).toMatchObject([
        { turnId: 'user-1', totalTokens: 12 },
        { turnId: 'notice-1', totalTokens: 57 },
      ]);
      expect(
        events.slice(
          events.findIndex(
            (event) => event.method === 'extension.notification',
          ),
          -2,
        ),
      ).toMatchObject([
        { method: 'extension.notification', type: 'background-task-finished' },
        {
          method: 'turn.started',
          turnId: 'notice-1',
          metadata: { trigger: PROVIDER_TURN_TRIGGER },
        },
        { method: 'tool.started', turnId: 'notice-1', toolName: 'Read' },
        { method: 'tool.completed', turnId: 'notice-1' },
        { method: 'content.text-delta', turnId: 'notice-1' },
      ]);
      expect(projectRuntimeEventsToMessages(events)).toMatchObject([
        {
          role: 'user',
          parts: [{ text: 'Check the links in the background.' }],
        },
        {
          role: 'assistant',
          parts: [{ text: 'The link checker is running.' }],
        },
        {
          role: 'system',
          parts: [
            { type: 'transcript-marker', text: 'Background task finished' },
          ],
        },
        {
          role: 'assistant',
          metadata: { turnId: 'notice-1', sender: { kind: 'provider' } },
          parts: [
            {
              type: 'tool-invocation',
              toolName: 'Read',
              args: { file_path: 'links.txt' },
            },
            { type: 'text', text: 'All links passed.' },
          ],
        },
      ]);
    },
  );

  test('continues a multi-event JSONL line without dropping events at the cap', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'session-a.jsonl'),
      [
        {
          type: 'user',
          uuid: 'user-1',
          sessionId: 'session-a',
          cwd: '/workspace/project',
          timestamp: '2026-07-22T00:00:00.000Z',
          message: { role: 'user', content: 'question' },
        },
        {
          type: 'assistant',
          uuid: 'assistant-1',
          sessionId: 'session-a',
          timestamp: '2026-07-22T00:00:01.000Z',
          message: {
            content: [
              { type: 'thinking', thinking: 'reasoning' },
              { type: 'text', text: 'answer' },
              { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
            ],
          },
        },
      ]
        .map(record)
        .join(''),
    );
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxEvents: 2,
    });
    const [session] = (await source.discover()).sessions;

    const first = await source.read(session);
    const second = await source.read(session, first.cursor);

    expect(
      [...first.events, ...second.events].map((event) => event.method),
    ).toEqual([
      'turn.started',
      'content.reasoning-delta',
      'content.text-delta',
      'tool.started',
    ]);
    expect(
      new Set([...first.events, ...second.events].map((event) => event.eventId))
        .size,
    ).toBe(4);
  });

  test('preserves the initial anchor when a discovered file is replaced by a symlink', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const original = record({
      type: 'user',
      uuid: 'first',
      sessionId: 'session-a',
      cwd: '/workspace/project',
      timestamp: '2026-10-15T00:00:00.000Z',
      message: { role: 'user', content: 'retained first prompt' },
    });
    writeFileSync(transcript, original);
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxBytes: 512,
    });
    const [session] = (await source.discover()).sessions;
    const anchor = await source.initialCursor(session);
    expect(anchor).toMatchObject({ offset: 0 });
    const moved = join(directory, 'original.jsonl');
    renameSync(transcript, moved);
    symlinkSync(moved, transcript);
    const rejected = await source.read(session, anchor);
    expect(rejected).toEqual({
      outcome: 'rejected_candidate',
      events: [],
      cursor: anchor,
    });
    rmSync(transcript);
    renameSync(moved, transcript);
    writeFileSync(
      transcript,
      record({ type: 'unknown', padding: 'x'.repeat(1024) }),
      { flag: 'a' },
    );
    const resumed = await source.read(session, rejected.cursor);
    expect(resumed.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'turn.started',
          prompt: 'retained first prompt',
        }),
      ]),
    );
  });

  test('uses a bounded recent window for a large transcript instead of rejecting it', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const leading = record({
      type: 'user',
      uuid: 'user-1',
      sessionId: 'session-a',
      cwd: '/workspace/project',
      timestamp: '2026-07-22T00:00:00.000Z',
      message: { role: 'user', content: 'initial' },
    });
    const ignored = Array.from({ length: 20 }, (_, index) =>
      record({ type: 'unknown', uuid: `unknown-${index}` }),
    ).join('');
    const recent = record({
      type: 'assistant',
      uuid: 'assistant-recent',
      sessionId: 'session-a',
      timestamp: '2026-07-22T00:00:01.000Z',
      message: { content: [{ type: 'text', text: 'recent answer' }] },
    });
    writeFileSync(transcript, leading + ignored + recent);
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      maxBytes: recent.length + 16,
      maxLineBytes: 512,
    });
    const [session] = (await source.discover()).sessions;

    const result = await source.read(session);

    expect(result.outcome).toBe('byte_limit');
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'content.text-delta',
          delta: 'recent answer',
        }),
      ]),
    );
  });

  test('keeps the newest bounded candidates when more transcripts exist than the cap', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    for (let index = 1; index <= 3; index += 1) {
      const transcript = join(directory, `session-${index}.jsonl`);
      writeFileSync(
        transcript,
        record({
          type: 'user',
          uuid: `user-${index}`,
          sessionId: `session-${index}`,
          cwd: '/workspace/project',
          timestamp: '2026-07-22T00:00:00.000Z',
          message: { role: 'user', content: 'hello' },
        }),
      );
      utimesSync(transcript, index, index);
    }

    const discovered = await new ClaudeTranscriptSessionSource({
      configDir: root,
      maxCandidates: 2,
    }).discover();

    expect(discovered.outcome).toBe('candidate_limit');
    expect(discovered.sessions.map((item) => item.sessionId)).toEqual([
      'session-3',
      'session-2',
    ]);
  });

  test('bounds traversal even when a large tree contains no JSONL candidates', async () => {
    const root = fixtureDir();
    const projects = join(root, 'projects');
    mkdirSync(projects, { recursive: true });
    for (let directory = 0; directory < 5; directory += 1) {
      const nested = join(projects, `directory-${directory}`);
      mkdirSync(nested);
      for (let file = 0; file < 10; file += 1) {
        writeFileSync(join(nested, `file-${file}.txt`), 'ignored');
      }
    }

    const discovered = await new ClaudeTranscriptSessionSource({
      configDir: root,
      maxCandidates: 2,
      maxTraversalEntries: 12,
    }).discover();

    expect(discovered).toEqual({ outcome: 'candidate_limit', sessions: [] });
  });

  test('expires source handles that are absent from the next discovery snapshot', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    writeFileSync(
      transcript,
      record({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
      }),
    );
    const source = new ClaudeTranscriptSessionSource({ configDir: root });
    const [session] = (await source.discover()).sessions;

    rmSync(transcript);
    await source.discover();

    await expect(source.read(session)).resolves.toEqual({
      outcome: 'unknown_source',
      events: [],
      cursor: 0,
    });
  });

  // archive#1997: a fresh cursor over a large window must not parse the whole
  // slab as one synchronous run — the interior yield is what keeps identity
  // probes answering during boot backfill of big transcripts.
  test('read() yields to the event loop while parsing a large window', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    const lines: string[] = [];
    lines.push(
      record({
        type: 'user',
        uuid: 'user-0',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'start' },
      }),
    );
    for (let i = 1; i <= 20; i += 1) {
      lines.push(
        record({
          type: 'assistant',
          uuid: `assistant-${i}`,
          sessionId: 'session-a',
          timestamp: `2026-07-22T00:00:${String(i).padStart(2, '0')}.000Z`,
          message: { content: [{ type: 'text', text: `chunk ${i}` }] },
        }),
      );
    }
    writeFileSync(transcript, lines.join(''));
    let yields = 0;
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      readYieldEveryLines: 4,
      yieldFn: async () => {
        yields += 1;
      },
    });
    const [session] = (await source.discover()).sessions;
    const result = await source.read(session);
    // 21 lines at a cadence of 4 → five interior yields, and the parse still
    // returns the full event set (yielding must not drop or reorder lines).
    expect(yields).toBe(5);
    expect(result.events.length).toBe(21);
  });

  test('read() does not yield for a small under-cadence read', async () => {
    const root = fixtureDir();
    const directory = join(root, 'projects', 'encoded-project');
    mkdirSync(directory, { recursive: true });
    const transcript = join(directory, 'session-a.jsonl');
    writeFileSync(
      transcript,
      record({
        type: 'user',
        uuid: 'user-0',
        sessionId: 'session-a',
        cwd: '/workspace/project',
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
      }),
    );
    let yields = 0;
    const source = new ClaudeTranscriptSessionSource({
      configDir: root,
      yieldFn: async () => {
        yields += 1;
      },
    });
    const [session] = (await source.discover()).sessions;
    await source.read(session);
    expect(yields).toBe(0);
  });

  // station#2210: transcript records carry engine-written data of unbounded
  // size, and every mapped event must survive EventStore's 64 KiB ingress
  // ceiling. One oversized `tool.completed` output used to fail ingestion on
  // every 2s poll — ~42k unhandled rejections a day — while its cursor sat
  // wedged before the event forever. Each test below feeds a fixture that
  // crosses the ceiling and asserts the mapped events BOTH stay honest about
  // what was bounded AND serialize under the ceiling.
  describe('oversized transcript content maps to ingestable events (station#2210)', () => {
    const OVERSIZED = 'x'.repeat(70_000);

    function expectUnderIngressCeiling(
      events: ReturnType<ClaudeTranscriptSessionSource['read']> extends Promise<
        infer R
      >
        ? R extends { events: infer E }
          ? E
          : never
        : never,
    ): void {
      for (const event of events) {
        const serialized = JSON.stringify(event).length;
        expect(serialized).toBeLessThan(MAX_EVENT_STORE_INGRESS_BYTES);
      }
    }

    test('bounds an oversized tool_result output with an explicit receipt', async () => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'project');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            type: 'user',
            uuid: 'tool-result-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-09-17T00:00:00.000Z',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tool-1',
                  content: OVERSIZED,
                },
              ],
            },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;

      const result = await source.read(session);
      expectUnderIngressCeiling(result.events);

      const completed = result.events.find(
        (event) => event.method === 'tool.completed',
      );
      expect(completed).toBeTruthy();
      expect((completed as { output?: string }).output).toHaveLength(2000);
      const receipt = (completed as { outputReceipt?: { truncated: boolean } })
        .outputReceipt;
      expect(receipt?.truncated).toBe(true);
    });

    test('redacts an inline data URL in tool_result text before the head slice', async () => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'project');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            type: 'user',
            uuid: 'tool-result-img',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-09-17T00:00:00.000Z',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tool-1',
                  content: [
                    {
                      type: 'text',
                      text: `Screenshot: data:image/png;base64,${'QUJD'.repeat(5_000)}WFla==`,
                    },
                  ],
                },
              ],
            },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;
      const result = await source.read(session);
      const completed = result.events.find(
        (event) => event.method === 'tool.completed',
      ) as { output?: string } | undefined;
      expect(completed?.output).toBe('Screenshot: [inline image data omitted]');
      expect(JSON.stringify(result.events)).not.toContain('QUJD');
    });

    test('bounds oversized tool_use arguments and announces the bound as a warning', async () => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'project');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            type: 'assistant',
            uuid: 'assistant-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-09-17T00:00:00.000Z',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'tool-1',
                  name: 'Write',
                  input: { content: OVERSIZED },
                },
              ],
            },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;

      const result = await source.read(session);
      expectUnderIngressCeiling(result.events);

      const started = result.events.find(
        (event) => event.method === 'tool.started',
      ) as { arguments?: { content?: string } } | undefined;
      expect(started).toBeTruthy();
      expect((started?.arguments?.content ?? '').length).toBeLessThan(
        OVERSIZED.length,
      );
      const warning = result.events.find(
        (event) =>
          event.method === 'runtime.warning' &&
          (event as { code?: string }).code ===
            'external_tool_arguments_bounded',
      ) as { details?: { receipt?: { truncated?: boolean } } } | undefined;
      expect(warning?.details?.receipt?.truncated).toBe(true);
    });

    test('chunks an oversized assistant message instead of truncating it', async () => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'project');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            type: 'assistant',
            uuid: 'assistant-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-09-17T00:00:00.000Z',
            message: { content: [{ type: 'text', text: OVERSIZED }] },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;

      const result = await source.read(session);
      expectUnderIngressCeiling(result.events);

      const deltas = result.events.filter(
        (event) => event.method === 'content.text-delta',
      ) as Array<{ delta: string }>;
      expect(deltas.length).toBeGreaterThan(1);
      expect(deltas.map((delta) => delta.delta).join('')).toBe(OVERSIZED);
    });

    test('bounds an oversized pasted prompt with a truncation marker', async () => {
      const root = fixtureDir();
      const directory = join(root, 'projects', 'project');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'session-a.jsonl'),
        [
          {
            type: 'user',
            uuid: 'user-1',
            sessionId: 'session-a',
            cwd: '/workspace/project',
            timestamp: '2026-09-17T00:00:00.000Z',
            message: { content: OVERSIZED },
          },
        ]
          .map(record)
          .join(''),
      );
      const source = new ClaudeTranscriptSessionSource({ configDir: root });
      const [session] = (await source.discover()).sessions;

      const result = await source.read(session);
      expectUnderIngressCeiling(result.events);

      const started = result.events.find(
        (event) => event.method === 'turn.started',
      ) as { prompt?: string; metadata?: Record<string, unknown> } | undefined;
      expect(started).toBeTruthy();
      expect((started?.prompt ?? '').length).toBeLessThan(OVERSIZED.length);
      expect(started?.metadata?.sourceTextTruncated).toBe(true);
      expect(started?.metadata?.omittedUtf8Bytes).toBeGreaterThan(0);
    });
  });
});
