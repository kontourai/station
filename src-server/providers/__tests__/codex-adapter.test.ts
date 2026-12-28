import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  builtinStationControlServerPath,
  builtinStationKnowledgeServerPath,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import {
  mintCodexStationMcpHeaderAuth,
  mintStationControlMcpHeaderAuth,
  revokeStationControlMcpToken,
  verifyStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { stationChatWorkspaceRoot } from '../../services/infra/managed-engine-workspace.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { prepareNoProjectChatScratch } from '../../services/orchestration/no-project-chat-folder.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { buildOrchestrationSessionSummary } from '../../services/orchestration/orchestration-session-state.js';
import {
  projectDelegatedTaskEvent,
  snapshotFor,
} from '../../tools/station-control-delegation.js';
import {
  CodexAdapter,
  projectCodexQuotaSnapshot,
  projectCodexQuotaUpdate,
} from '../adapters/codex-adapter.js';
import {
  CodexAdapterTransport,
  createCodexSessionRecord,
} from '../adapters/codex-adapter-transport.js';
import { markCodexTurnTerminal } from '../adapters/codex-adapter-types.js';
import {
  CredentialProfileEnvironmentError,
  usageCredentialAccountKey,
} from '../app-home/app-home-profiles.js';
import { createCredentialProfileAppHomeEnvResolver } from '../app-home/credential-profile-env.js';
import { credentialProfileAppHomeDir } from '../app-home/credential-profile-registry.js';
import { expectCanonicalSessionLifecycle } from './adapter-contract-test-utils.js';
import {
  CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
  CODEX_COLLAB_V1_PARENT_STOP_CASCADES_CHILDREN,
  CODEX_COLLAB_V2_CLIENT_TURN_INTERRUPT,
  codexCaptureServerMessagesBeforeClientInterrupt,
} from './codex-collab-fixtures.js';

const {
  mockProviderOpsAdd,
  mockAppHomeSessionsAdd,
  mockAgentCapabilityUndeliveredAdd,
  mockCodexToolServersDeliveredAdd,
  mockConnectionQuotaReadsAdd,
  mockOrchestrationCommandsDispatchedAdd,
  mockChatStartGateAdd,
  mockAdapterSessionStartDurationRecord,
} = vi.hoisted(() => ({
  mockProviderOpsAdd: vi.fn(),
  mockAppHomeSessionsAdd: vi.fn(),
  mockAgentCapabilityUndeliveredAdd: vi.fn(),
  mockCodexToolServersDeliveredAdd: vi.fn(),
  mockConnectionQuotaReadsAdd: vi.fn(),
  mockOrchestrationCommandsDispatchedAdd: vi.fn(),
  mockChatStartGateAdd: vi.fn(),
  mockAdapterSessionStartDurationRecord: vi.fn(),
}));

vi.mock('../../telemetry/metrics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../telemetry/metrics.js')>()),
  appHomeSessions: { add: mockAppHomeSessionsAdd },
  providerOps: { add: mockProviderOpsAdd },
  agentCapabilityUndelivered: { add: mockAgentCapabilityUndeliveredAdd },
  codexToolServersDelivered: { add: mockCodexToolServersDeliveredAdd },
  connectionQuotaReads: { add: mockConnectionQuotaReadsAdd },
  orchestrationCommandsDispatched: {
    add: mockOrchestrationCommandsDispatchedAdd,
  },
  chatStartGate: { add: mockChatStartGateAdd },
  adapterSessionStartDuration: {
    record: mockAdapterSessionStartDurationRecord,
  },
}));

vi.mock('../adapters/codex-project-config-provenance.js', () => ({
  findUnaccountedCodexConfig: vi.fn().mockResolvedValue(undefined),
}));

class FakeWritable extends Writable {
  readonly lines: string[] = [];

  _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    const text = chunk.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) {
        this.lines.push(line);
      }
    }
    callback();
  }
}

class FakeCodexProcess extends EventEmitter {
  readonly stdin = new FakeWritable();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  constructor() {
    super();
    this.stdout.setEncoding('utf8');
    this.stderr.setEncoding('utf8');
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed = true;
    this.signalCode = signal;
    this.emit('exit', 0);
    return true;
  }
}

class DeferredExitCodexProcess extends FakeCodexProcess {
  readonly killSignals: NodeJS.Signals[] = [];

  override kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    return false;
  }

  confirmExit(): void {
    this.signalCode = 'SIGKILL';
    this.emit('exit', null, 'SIGKILL');
  }
}

/** The next event, or null if none arrives within 200ms. */
async function nextEventOrNull(
  iterator: AsyncIterator<any>,
): Promise<any | null> {
  return Promise.race([
    iterator.next().then((result) => result.value ?? null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
  ]);
}

function parseLine(line: string): any {
  return JSON.parse(line);
}

/**
 * #774 fixture child: a codex app-server stand-in that answers `initialize`
 * and the first `model/list` page, then closes its stdin reader (fd 0 —
 * `process.stdin.destroy()` alone does NOT close the underlying pipe fd)
 * BEFORE delivering the page-1 result (which carries a `nextCursor`,
 * guaranteeing the parent writes a page-2 request). That page-2 write
 * hits the closed pipe on Unix — the EPIPE a dead/broken codex binary
 * produces in production. The Windows test also closes the parent writer
 * because closing fd 0 leaves an inherited pipe handle open there.
 * The child stays alive so only the stdin
 * door can settle the in-flight catalog read.
 */
const EPIPE_AFTER_FIRST_PAGE_CHILD = [
  "const fs=require('node:fs');let b='';let n=0;",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data',c=>{",
  'b+=c;let i;',
  "while((i=b.indexOf('\\n'))>=0){",
  'const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;',
  'const m=JSON.parse(l);n++;',
  "if(n===1){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}})+'\\n');}",
  'if(n===3){process.stdin.on("error",()=>{});process.stdin.destroy();fs.closeSync(0);',
  "setTimeout(()=>{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{data:[{model:'gpt-a',displayName:'GPT A'}],nextCursor:'more'}})+'\\n');},100);}",
  '}',
  '});',
  'setInterval(()=>{},1000);',
].join('');

async function flushIo(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function writeServerMessage(
  adapter: CodexAdapter,
  threadId: string,
  message: unknown,
): void {
  const transport = (adapter as any).transport;
  const record = transport.requireSession(threadId);
  transport.handleStdoutLine(record, JSON.stringify(message));
}

function completeServerTurn(
  adapter: CodexAdapter,
  threadId: string,
  codexThreadId: string,
  turnId: string,
): void {
  writeServerMessage(adapter, threadId, {
    method: 'turn/completed',
    params: {
      threadId: codexThreadId,
      turn: { id: turnId, status: 'completed' },
    },
  });
}

async function respondToQuotaRead(
  process: FakeCodexProcess,
  payload: unknown,
): Promise<void> {
  await flushIo();
  process.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
  await flushIo();
  process.stdout.write(`${JSON.stringify({ id: '2', result: payload })}\n`);
}

const makeSessionWorkspace = trackTempDirs();

async function startQuotaSession(options: {
  adapter: CodexAdapter;
  connectionId: string;
  process: FakeCodexProcess;
  threadId: string;
  credentialProfileRef?: string;
}): Promise<void> {
  const session = options.adapter.startSession({
    provider: 'codex',
    threadId: options.threadId,
    cwd: makeSessionWorkspace('codex-quota-workspace-'),
    modelId: 'gpt-5-codex',
    metadata: { connectionId: options.connectionId },
    ...(options.credentialProfileRef
      ? { credentialProfileRef: options.credentialProfileRef }
      : {}),
  });
  await flushIo();
  options.process.stdout.write(
    `${JSON.stringify({ id: '1', result: { userAgent: 'test' } })}\n`,
  );
  await flushIo();
  options.process.stdout.write(
    `${JSON.stringify({
      id: '2',
      result: { thread: { id: `codex-${options.threadId}` } },
    })}\n`,
  );
  await session;
}

async function nextEvent(
  iterator: AsyncIterator<any>,
  label: string,
): Promise<any> {
  const result = await Promise.race([
    iterator.next(),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Timed out waiting for ${label}`)),
        750,
      ),
    ),
  ]);
  return result.value;
}

/**
 * Drains every currently-queued event without asserting on order or count —
 * used where several unrelated events (session lifecycle, tool activity)
 * precede the ones under test. Resolves once 100ms passes with nothing new
 * (the queue's `next()` resolves immediately for a buffered item, so a real
 * quiescence window only elapses when nothing is left).
 */
async function drainEvents(iterator: AsyncIterator<any>): Promise<any[]> {
  const results: any[] = [];
  for (;;) {
    const result = await Promise.race([
      iterator.next(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 100),
      ),
    ]);
    if (result.done) break;
    results.push(result.value);
  }
  return results;
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Timed out waiting for ${label}`)),
        750,
      ),
    ),
  ]);
}

/**
 * #2486: drives a real `CodexAdapter` through `startSession` + `sendTurn`,
 * replaying a real codex-cli 0.155.1 capture's server->client messages (up
 * to, not including, the point where the ORIGINAL capture driver sent its
 * own interrupts — see `codexCaptureServerMessagesBeforeClientInterrupt`) as
 * the responses/notifications. The two request-response pairs
 * (`initialize`, `thread/start`, `turn/start`) get their own await point so
 * `writeServerMessage` always finds a pending request id to answer; every
 * other message in the capture is a pure notification (no `id`) and needs
 * none. Leaves the adapter exactly where the interrupted child (and its own
 * `turn/started`) is registered as running, ready for the test to drive its
 * OWN stop/interrupt call.
 */
async function replayCodexCollabPrefix(
  adapter: CodexAdapter,
  threadId: string,
  capture: readonly string[],
): Promise<void> {
  const messages = codexCaptureServerMessagesBeforeClientInterrupt(capture);
  let index = 0;
  // The capture's client numbered its requests 1, 2, 3; Station sends string
  // ids and Codex echoes an id with its type (#562). Replay each captured
  // result as the reply to the request Station actually has in flight.
  const replyToPending = (message: Record<string, unknown>) => {
    const record = (adapter as any).transport.requireSession(threadId);
    const pendingIds = [
      ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
    ];
    expect(pendingIds).toHaveLength(1);
    writeServerMessage(adapter, threadId, { ...message, id: pendingIds[0] });
  };
  const replayNotificationsUntilNextResult = () => {
    while (
      index < messages.length &&
      (messages[index] as { id?: unknown }).id === undefined
    ) {
      writeServerMessage(adapter, threadId, messages[index]);
      index++;
    }
  };

  const startSessionPromise = adapter.startSession({
    provider: 'codex',
    threadId,
    cwd: '/workspace/repo',
    modelId: 'gpt-5.5',
  });
  await flushIo();
  replayNotificationsUntilNextResult();
  replyToPending(messages[index++]); // initialize result
  await flushIo();
  replayNotificationsUntilNextResult();
  replyToPending(messages[index++]); // thread/start result
  await withTimeout(startSessionPromise, 'startSession (replay)');
  await flushIo();

  const sendTurnPromise = adapter.sendTurn({ threadId, input: 'go' });
  await flushIo();
  replayNotificationsUntilNextResult();
  replyToPending(messages[index++]); // turn/start result
  await withTimeout(sendTurnPromise, 'sendTurn (replay)');
  await flushIo();

  for (; index < messages.length; index++) {
    writeServerMessage(adapter, threadId, messages[index]);
  }
  await flushIo();
}

/**
 * Responds to the request `sendRequest` most recently registered as pending
 * on `record` — the harness pattern every existing `interruptTurn` test uses
 * (`pendingRpcRequests` keys are the adapter's OWN ids, never the ids a
 * replayed capture happened to use).
 */
async function respondToLatestPendingRequest(
  adapter: CodexAdapter,
  threadId: string,
  result: unknown,
): Promise<void> {
  await flushIo();
  const record = (adapter as any).transport.requireSession(threadId);
  const pendingIds = [
    ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
  ];
  expect(pendingIds.length).toBeGreaterThan(0);
  writeServerMessage(adapter, threadId, {
    id: pendingIds.at(-1),
    result,
  });
  await flushIo();
}

describe('CodexAdapter', () => {
  test('samples the exact completed native turn once, only while opted in', async () => {
    const process = new FakeCodexProcess();
    let enabled = true;
    const adapter = new CodexAdapter({
      processFactory: () => process,
      promptSuggestionsEnabled: () => enabled,
    });
    const threadId = 'suggest';
    try {
      await startQuotaSession({
        adapter,
        process,
        threadId,
        connectionId: 'suggestions',
      });
      expect(
        JSON.parse(process.stdin.lines[0]).params.capabilities.experimentalApi,
      ).toBe(true);
      const turn = adapter.sendTurn({ threadId, input: 'Check the build' });
      await respondToLatestPendingRequest(adapter, threadId, {
        turn: { id: 'turn-1' },
      });
      await turn;
      completeServerTurn(adapter, threadId, 'codex-suggest', 'turn-1');
      enabled = false;
      expect(
        await adapter.sampleNextPrompt(threadId, 'turn-1'),
      ).toBeUndefined();
      enabled = true;
      const sample = adapter.sampleNextPrompt(threadId, 'turn-1');
      expect(JSON.parse(process.stdin.lines.at(-1)!)).toMatchObject({
        method: 'thread/sample',
        params: {
          threadId: 'codex-suggest',
          expectedTurnId: 'turn-1',
          disableMcp: true,
          effort: 'low',
        },
      });
      await respondToLatestPendingRequest(adapter, threadId, {
        sourceTurnId: 'turn-1',
        responseId: 'sample-1',
        text: 'Fix the failing test.',
      });
      expect(await sample).toBe('Fix the failing test.');
      expect(
        await adapter.sampleNextPrompt(threadId, 'turn-1'),
      ).toBeUndefined();
      expect(
        process.stdin.lines.filter((line) => line.includes('thread/sample')),
      ).toHaveLength(1);
      const next = adapter.sendTurn({ threadId, input: 'Check the fix' });
      await respondToLatestPendingRequest(adapter, threadId, {
        turn: { id: 'turn-2' },
      });
      await next;
      completeServerTurn(adapter, threadId, 'codex-suggest', 'turn-2');
      const mismatched = adapter.sampleNextPrompt(threadId, 'turn-2');
      await respondToLatestPendingRequest(adapter, threadId, {
        sourceTurnId: 'turn-1',
        responseId: 'sample-2',
        text: 'Stale suggestion.',
      });
      expect(await mismatched).toBeUndefined();
    } finally {
      await adapter.stopAll();
    }
  });

  test('declares provider-response recovery settlement', () => {
    expect(new CodexAdapter().metadata.recovery).toMatchObject({
      dispatchSettlement: 'provider-response',
    });
  });

  let processHandle: FakeCodexProcess | undefined;
  const originalPath = process.env.PATH;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;

  afterEach(() => {
    mockProviderOpsAdd.mockClear();
    mockAppHomeSessionsAdd.mockClear();
    processHandle?.stdout.end();
    processHandle?.stderr.end();
    processHandle = undefined;
    process.env.PATH = originalPath;
    delete process.env.STATION_DISABLE_LOGIN_PATH_RESOLVE;
    if (originalOpenAiKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = originalOpenAiKey;
    }
  });

  test('projects provider-reported quota without fabricating a missing secondary window', () => {
    const snapshot = projectCodexQuotaSnapshot(
      {
        rateLimits: {
          primary: {
            usedPercent: 42,
            windowDurationMins: 300,
            resetsAt: 1_786_300_800,
            limitName: '5h',
          },
          planType: 'pro',
        },
      },
      'codex',
      '2026-08-09T19:00:00.000Z',
    );

    expect(snapshot).toMatchObject({
      connectionId: 'codex',
      baselineAt: '2026-08-09T19:00:00.000Z',
      plan: { value: { type: 'pro' } },
      windows: [
        {
          id: 'primary',
          usedPercent: 42,
          windowDurationMins: 300,
          observedAt: '2026-08-09T19:00:00.000Z',
        },
      ],
    });
    expect(snapshot?.windows).toHaveLength(1);
    expect(snapshot?.credits).toBeUndefined();
  });

  test.each([
    {
      id: 'primary',
      primary: {
        usedPercent: 94,
        windowDurationMins: 10080,
        resetsAt: 1791948529,
      },
      secondary: null,
    },
    {
      id: 'secondary',
      primary: null,
      secondary: {
        usedPercent: 94,
        windowDurationMins: 10080,
        resetsAt: 1791948529,
      },
    },
    {
      id: 'primary',
      primary: { usedPercent: 94, windowDurationMins: null, resetsAt: null },
      secondary: null,
    },
  ])(
    'reads nullable native quota windows without inventing allowance ($id)',
    async ({ id, primary, secondary }) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
      await flushIo();
      processHandle.stdout.write(
        `${JSON.stringify({ id: '1', result: {} })}\n`,
      );
      await flushIo();
      processHandle.stdout.write(
        `${JSON.stringify({ id: '2', result: { rateLimits: { primary, secondary, credits: { hasCredits: false, unlimited: false, balance: null } } } })}\n`,
      );
      const result = await read;
      expect(result.kind).toBe('snapshot');
      if (result.kind !== 'snapshot')
        throw new Error('Expected native quota snapshot');
      expect(result.snapshot.windows).toHaveLength(1);
      expect(result.snapshot.windows[0]).toMatchObject({ id, usedPercent: 94 });
      expect(result.snapshot.credits?.value).toEqual({
        hasCredits: false,
        unlimited: false,
      });
      const window = primary ?? secondary;
      if (window?.resetsAt === null) {
        expect(result.snapshot.windows[0]).not.toHaveProperty('resetsAt');
        expect(result.snapshot.windows[0]?.resetDeadlineAt).toBeUndefined();
        expect(result.snapshot.windows[0]).not.toHaveProperty(
          'windowDurationMins',
        );
      }
      await adapter.stopAll();
    },
  );

  test('returns provider-error when the quota transport fails', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({ processFactory: () => processHandle! });
    const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await flushIo();
    processHandle.emit('error', new Error('transport broken'));
    await expect(read).resolves.toMatchObject({
      kind: 'unavailable',
      reason: 'provider-error',
    });
  });

  test('returns timeout when the quota transport does not respond', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
      quotaTimeoutMs: 1,
    });
    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex' }),
    ).resolves.toMatchObject({
      kind: 'unavailable',
      reason: 'timeout',
    });
  });

  test('rejects a present malformed quota subgroup instead of projecting a partial snapshot', () => {
    expect(() =>
      projectCodexQuotaSnapshot(
        {
          rateLimits: {
            primary: { usedPercent: 42 },
            credits: { hasCredits: 'yes', unlimited: false },
          },
        },
        'codex',
        '2026-08-09T19:00:00.000Z',
      ),
    ).toThrow('malformed credits');
    expect(() =>
      projectCodexQuotaUpdate(
        { rateLimits: { primary: { usedPercent: 100.5 } } },
        'codex',
        '2026-08-09T19:00:00.000Z',
      ),
    ).toThrow('malformed primary');
    for (const payload of [
      null,
      42,
      { rateLimits: null },
      { rateLimits: { primary: [] } },
      { rateLimits: { secondary: 42 } },
    ]) {
      expect(() =>
        projectCodexQuotaSnapshot(payload, 'codex', '2026-08-09T19:00:00.000Z'),
      ).toThrow(/malformed (rate-limit envelope|primary|secondary)/);
    }
  });

  test('returns provider-error rather than a partial snapshot for a malformed present envelope or group', async () => {
    const first = new FakeCodexProcess();
    const second = new FakeCodexProcess();
    const processes = [first, second];
    const adapter = new CodexAdapter({
      processFactory: () => processes.shift()!,
    });
    for (const [process, payload] of [
      [first, { rateLimits: null }],
      [second, { rateLimits: { primary: [] } }],
    ] as const) {
      const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
      await flushIo();
      process.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
      await flushIo();
      process.stdout.write(`${JSON.stringify({ id: '2', result: payload })}\n`);
      await expect(read).resolves.toEqual({
        kind: 'unavailable',
        reason: 'provider-error',
      });
    }
  });

  test('isolates cached pulls by global and profile account identity', async () => {
    const profileA = new FakeCodexProcess();
    const global = new FakeCodexProcess();
    const profileB = new FakeCodexProcess();
    const processes = [profileA, global, profileB];
    const processFactory = vi.fn(() => processes.shift()!);
    const adapter = new CodexAdapter({
      processFactory,
      getAppHomeEnv: vi.fn(async (ref: string | null = 'profile-a') =>
        ref
          ? { env: { CODEX_HOME: `/profiles/${ref}` }, profileRef: ref }
          : { profileRef: null },
      ),
    });
    const respond = async (process: FakeCodexProcess, usedPercent: number) => {
      await flushIo();
      process.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
      await flushIo();
      process.stdout.write(
        `${JSON.stringify({ id: '2', result: { rateLimits: { primary: { usedPercent } } } })}\n`,
      );
    };
    const first = adapter.readQuotaSnapshot({
      connectionId: 'codex',
    });
    await respond(profileA, 10);
    await expect(first).resolves.toMatchObject({
      snapshot: { accountScope: 'profile', windows: [{ usedPercent: 10 }] },
    });
    const globalRead = adapter.readQuotaSnapshot({
      connectionId: 'codex',
      credentialProfileRef: null,
    });
    await respond(global, 20);
    await expect(globalRead).resolves.toMatchObject({
      snapshot: { accountScope: 'global', windows: [{ usedPercent: 20 }] },
    });
    const profileBRead = adapter.readQuotaSnapshot({
      connectionId: 'codex',
      credentialProfileRef: 'profile-b',
    });
    await respond(profileB, 30);
    await expect(profileBRead).resolves.toMatchObject({
      snapshot: { accountScope: 'profile', windows: [{ usedPercent: 30 }] },
    });
    await expect(
      adapter.readQuotaSnapshot({
        connectionId: 'codex',
        credentialProfileRef: 'profile-a',
      }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 10 }] } });
    expect(processFactory).toHaveBeenCalledTimes(3);
  });

  test('does not repopulate a cache entry when invalidated during its pull', async () => {
    const first = new FakeCodexProcess();
    const second = new FakeCodexProcess();
    const processes = [first, second];
    const processFactory = vi.fn(() => processes.shift()!);
    const adapter = new CodexAdapter({ processFactory });
    const pending = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await flushIo();
    adapter.invalidateQuotaSnapshot({ connectionId: 'codex' });
    first.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    first.stdout.write(
      `${JSON.stringify({ id: '2', result: { rateLimits: { primary: { usedPercent: 10 } } } })}\n`,
    );
    await expect(pending).resolves.toMatchObject({ kind: 'snapshot' });
    const refreshed = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await flushIo();
    second.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    second.stdout.write(
      `${JSON.stringify({ id: '2', result: { rateLimits: { primary: { usedPercent: 20 } } } })}\n`,
    );
    await expect(refreshed).resolves.toMatchObject({
      snapshot: { windows: [{ usedPercent: 20 }] },
    });
    expect(processFactory).toHaveBeenCalledTimes(2);
  });

  test('uses profile and global account scopes honestly, and bounds cache reuse', async () => {
    const profileProcess = new FakeCodexProcess();
    const globalProcess = new FakeCodexProcess();
    const refreshedProcess = new FakeCodexProcess();
    const processes = [profileProcess, globalProcess, refreshedProcess];
    const processFactory = vi.fn(() => processes.shift()!);
    const adapter = new CodexAdapter({
      processFactory,
      getAppHomeEnv: vi.fn(async (ref) =>
        ref ? { env: { CODEX_HOME: '/profile' }, profileRef: ref } : undefined,
      ),
      quotaCacheTtlMs: 0,
    });
    const respond = async (
      process: FakeCodexProcess,
      read: Promise<unknown>,
    ) => {
      await flushIo();
      process.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
      await flushIo();
      process.stdout.write(
        `${JSON.stringify({ id: '2', result: { rateLimits: { primary: { usedPercent: 42 } } } })}\n`,
      );
      return read;
    };
    await expect(
      respond(
        profileProcess,
        adapter.readQuotaSnapshot({
          connectionId: 'codex',
          credentialProfileRef: 'a',
        }),
      ),
    ).resolves.toEqual({
      kind: 'snapshot',
      snapshot: {
        connectionId: 'codex',
        provider: 'codex',
        source: 'provider-reported',
        accountScope: 'profile',
        observedAt: expect.any(String),
        baselineAt: expect.any(String),
        windows: [
          {
            id: 'primary',
            scope: 'account',
            usedPercent: 42,
            observedAt: expect.any(String),
          },
        ],
      },
    });
    await expect(
      respond(
        globalProcess,
        adapter.readQuotaSnapshot({ connectionId: 'global' }),
      ),
    ).resolves.toEqual({
      kind: 'snapshot',
      snapshot: {
        connectionId: 'global',
        provider: 'codex',
        source: 'provider-reported',
        accountScope: 'global',
        observedAt: expect.any(String),
        baselineAt: expect.any(String),
        windows: [
          {
            id: 'primary',
            scope: 'account',
            usedPercent: 42,
            observedAt: expect.any(String),
          },
        ],
      },
    });
    const refresh = adapter.readQuotaSnapshot({
      connectionId: 'codex',
      credentialProfileRef: 'a',
    });
    await respond(refreshedProcess, refresh);
    expect(processFactory).toHaveBeenCalledTimes(3);
    // #6857: a saved account runs on its own login, never an inherited one.
    expect(processFactory).toHaveBeenNthCalledWith(1, {
      CODEX_ACCESS_TOKEN: '',
      CODEX_HOME: '/profile',
    });
    // The global read passes no profile environment (no arguments at all).
    expect(
      (processFactory.mock.calls[1] as unknown[] | undefined)?.[0],
    ).toBeUndefined();
  });

  test('merges a sparse rolling update onto its pull baseline without clearing null account metadata', async () => {
    const pull = new FakeCodexProcess();
    const session = new FakeCodexProcess();
    const processes = [pull, session];
    const adapter = new CodexAdapter({
      processFactory: vi.fn(() => processes.shift()!),
    });
    const read = adapter.readQuotaSnapshot({ connectionId: 'codex-a' });
    await respondToQuotaRead(pull, {
      rateLimits: {
        primary: { usedPercent: 10, windowDurationMins: 300 },
        secondary: { usedPercent: 20 },
        credits: { hasCredits: true, unlimited: false, balance: '12.34' },
      },
    });
    await expect(read).resolves.toMatchObject({ kind: 'snapshot' });
    await startQuotaSession({
      adapter,
      connectionId: 'codex-a',
      process: session,
      threadId: 'quota-merge',
    });

    session.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: {
            primary: { usedPercent: 40 },
            credits: null,
          },
        },
      })}\n`,
    );
    await flushIo();

    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex-a' }),
    ).resolves.toMatchObject({
      snapshot: {
        windows: [
          { id: 'primary', usedPercent: 40 },
          { id: 'secondary', usedPercent: 20 },
        ],
        credits: { value: { balance: '12.34' } },
      },
    });
    await adapter.stopAll();
  });

  test('a model quota notification leaves the account weekly window unchanged', async () => {
    const pull = new FakeCodexProcess();
    const session = new FakeCodexProcess();
    const processes = [pull, session];
    const adapter = new CodexAdapter({
      processFactory: vi.fn(() => processes.shift()!),
    });
    const request = { connectionId: 'codex-a' };
    const read = adapter.readQuotaSnapshot(request);
    await respondToQuotaRead(pull, {
      rateLimits: {
        limitId: 'codex',
        secondary: { usedPercent: 20, windowDurationMins: 10080 },
      },
    });
    await read;
    await startQuotaSession({
      adapter,
      connectionId: request.connectionId,
      process: session,
      threadId: 'quota-account-only',
    });
    const modelLimits = {
      rateLimits: {
        limitId: 'codex_spark',
        secondary: { usedPercent: 95, windowDurationMins: 10080 },
      },
    };
    try {
      session.stdout.write(
        `${JSON.stringify({
          method: 'account/rateLimits/updated',
          params: modelLimits,
        })}\n`,
      );
      await flushIo();

      await expect(adapter.readQuotaSnapshot(request)).resolves.toMatchObject({
        snapshot: {
          windows: [{ id: 'secondary', scope: 'account', usedPercent: 20 }],
        },
      });
      const model = projectCodexQuotaUpdate(
        modelLimits,
        request.connectionId,
        '2026-12-11T00:00:00.000Z',
      );
      expect(model?.windows[0]).toMatchObject({
        id: 'secondary',
        usedPercent: 95,
      });
      expect(model?.windows[0]).not.toHaveProperty('scope');
    } finally {
      await adapter.stopAll();
    }
  });

  test('keeps a rolling update in its emitting profile scope, never its sibling profile cache', async () => {
    const pull = new FakeCodexProcess();
    const session = new FakeCodexProcess();
    const processes = [pull, session];
    const adapter = new CodexAdapter({
      processFactory: vi.fn(() => processes.shift()!),
      getAppHomeEnv: vi.fn(async (ref) =>
        ref
          ? { env: { CODEX_HOME: `/profiles/${ref}` }, profileRef: ref }
          : undefined,
      ),
    });
    const read = adapter.readQuotaSnapshot({
      connectionId: 'codex',
      credentialProfileRef: 'profile-a',
    });
    await respondToQuotaRead(pull, {
      rateLimits: { primary: { usedPercent: 10 } },
    });
    await read;
    await startQuotaSession({
      adapter,
      connectionId: 'codex',
      credentialProfileRef: 'profile-b',
      process: session,
      threadId: 'profile-b-session',
    });
    session.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 90 } } },
      })}\n`,
    );
    await flushIo();

    await expect(
      adapter.readQuotaSnapshot({
        connectionId: 'codex',
        credentialProfileRef: 'profile-a',
      }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 10 }] } });
    const profileB = await adapter.readQuotaSnapshot({
      connectionId: 'codex',
      credentialProfileRef: 'profile-b',
    });
    expect(profileB).toEqual({
      kind: 'snapshot',
      snapshot: {
        connectionId: 'codex',
        provider: 'codex',
        source: 'provider-reported',
        accountScope: 'profile',
        observedAt: expect.any(String),
        windows: [
          {
            id: 'primary',
            scope: 'account',
            usedPercent: 90,
            observedAt: expect.any(String),
          },
        ],
      },
    });
    expect(
      profileB.kind === 'snapshot' && 'baselineAt' in profileB.snapshot,
    ).toBe(false);
    await adapter.stopAll();
  });

  test('routes an account notification to its emitting connection even when its payload carries a sibling thread id', async () => {
    const pullA = new FakeCodexProcess();
    const pullB = new FakeCodexProcess();
    const sessionA = new FakeCodexProcess();
    const sessionB = new FakeCodexProcess();
    const processes = [pullA, pullB, sessionA, sessionB];
    const adapter = new CodexAdapter({
      processFactory: vi.fn(() => processes.shift()!),
    });
    const readA = adapter.readQuotaSnapshot({ connectionId: 'codex-a' });
    await respondToQuotaRead(pullA, {
      rateLimits: { primary: { usedPercent: 10 } },
    });
    await readA;
    const readB = adapter.readQuotaSnapshot({ connectionId: 'codex-b' });
    await respondToQuotaRead(pullB, {
      rateLimits: { primary: { usedPercent: 20 } },
    });
    await readB;
    await startQuotaSession({
      adapter,
      connectionId: 'codex-a',
      process: sessionA,
      threadId: 'connection-a-session',
    });
    await startQuotaSession({
      adapter,
      connectionId: 'codex-b',
      process: sessionB,
      threadId: 'connection-b-session',
    });

    sessionA.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: {
          threadId: 'codex-connection-b-session',
          rateLimits: { primary: { usedPercent: 77 } },
        },
      })}\n`,
    );
    await flushIo();

    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex-a' }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 77 }] } });
    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex-b' }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 20 }] } });
    await adapter.stopAll();
  });

  test('ignores a stopped process notification after a same-profile replacement is live', async () => {
    const retired = new FakeCodexProcess();
    const replacement = new FakeCodexProcess();
    const processes = [retired, replacement];
    const adapter = new CodexAdapter({
      processFactory: () => processes.shift()!,
      getAppHomeEnv: vi.fn(async () => ({
        env: { CODEX_HOME: '/profiles/canary' },
        profileRef: 'canary',
      })),
    });
    await startQuotaSession({
      adapter,
      connectionId: 'codex-a',
      credentialProfileRef: 'canary',
      process: retired,
      threadId: 'retired-profile-session',
    });
    await startQuotaSession({
      adapter,
      connectionId: 'codex-a',
      credentialProfileRef: 'canary',
      process: replacement,
      threadId: 'replacement-profile-session',
    });
    replacement.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 40 } } },
      })}\n`,
    );
    await flushIo();

    // stopSession marks a record stopped before termination completes. Model
    // that buffered-stdout window while a same-profile replacement is live.
    const transport = (adapter as any).transport;
    transport.requireSession('retired-profile-session').stopped = true;
    retired.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 90 } } },
      })}\n`,
    );
    await flushIo();

    await expect(
      adapter.readQuotaSnapshot({
        connectionId: 'codex-a',
        credentialProfileRef: 'canary',
      }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 40 }] } });
    await adapter.stopAll();
  });

  test('logs and invalidates a corrupted cache baseline with another connection identity', async () => {
    const session = new FakeCodexProcess();
    const refresh = new FakeCodexProcess();
    const logger = { warn: vi.fn() };
    const processes = [session, refresh];
    const adapter = new CodexAdapter({
      processFactory: () => processes.shift()!,
      logger,
    });
    await startQuotaSession({
      adapter,
      connectionId: 'codex-a',
      process: session,
      threadId: 'identity-guard-notification',
    });
    const cache = (adapter as any).quotaSnapshots as Map<string, unknown>;
    const baseline = {
      connectionId: 'codex-b',
      provider: 'codex',
      source: 'provider-reported',
      accountScope: 'global',
      observedAt: '2026-08-10T12:00:00.000Z',
      baselineAt: '2026-08-10T12:00:00.000Z',
      windows: [
        {
          id: 'primary',
          usedPercent: 10,
          observedAt: '2026-08-10T12:00:00.000Z',
        },
      ],
    };
    const cached = { snapshot: baseline, cachedAt: Date.now() };
    cache.set('codex-a\u0000global', cached);

    session.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 90 } } },
      })}\n`,
    );
    await flushIo();

    expect(cache.get('codex-a\u0000global')).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      'Codex quota cache identity violation',
      {
        provider: 'codex',
        connectionId: 'codex-a',
        accountScope: 'global',
      },
    );
    // The cache-owning read boundary can no longer serve the corrupted
    // snapshot after either the invalidation or the warning is removed.
    const reread = adapter.readQuotaSnapshot({ connectionId: 'codex-a' });
    await respondToQuotaRead(refresh, {
      rateLimits: { primary: { usedPercent: 12 } },
    });
    await expect(reread).resolves.toMatchObject({
      snapshot: { connectionId: 'codex-a', windows: [{ usedPercent: 12 }] },
    });
    await adapter.stopAll();
  });

  test('keeps live quota routing after a credential-profile session restart', async () => {
    const initial = new FakeCodexProcess();
    const restarted = new FakeCodexProcess();
    const processes = [initial, restarted];
    const adapter = new CodexAdapter({
      now: () => new Date('2026-08-10T12:00:00.000Z'),
      processFactory: vi.fn(() => processes.shift()!),
      getAppHomeEnv: vi.fn(async (ref) =>
        ref
          ? { env: { CODEX_HOME: `/profiles/${ref}` }, profileRef: ref }
          : undefined,
      ),
    });
    vi.spyOn(adapter, 'getPrerequisites').mockResolvedValue([]);
    // A Station keeps its chats in an event store; the restart reads the
    // chat's recorded owner from it.
    const directory = makeSessionWorkspace('codex-quota-restart-');
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    onTestFinished(() => {
      eventStore.close();
    });
    const service = new OrchestrationService({
      adapterRegistry: {
        get: (provider) => (provider === 'codex' ? adapter : undefined),
        list: () => [adapter],
        register: () => {},
      },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const threadId = 'credential-profile-quota-restart';
    const start = service.dispatch({
      type: 'startSession',
      input: {
        provider: 'codex',
        threadId,
        // The chat is the owner's: a coding engine starts for its owner.
        metadata: {
          connectionId: 'codex-a',
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        },
      },
    });
    await vi.waitFor(() => {
      const transport = (adapter as any).transport;
      expect(transport.requireSession(threadId).process).toBe(initial);
    });
    writeServerMessage(adapter, threadId, {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, threadId, {
      id: '2',
      result: { thread: { id: `codex-${threadId}` } },
    });
    await start;

    const restart = (
      service as unknown as {
        restartCredentialProfileProviderSession(input: {
          threadId: string;
          signal: AbortSignal;
          credentialProfileRef: string;
        }): Promise<unknown>;
      }
    ).restartCredentialProfileProviderSession({
      threadId,
      signal: new AbortController().signal,
      credentialProfileRef: 'canary',
    });
    await vi.waitFor(() => {
      const transport = (adapter as any).transport;
      expect(transport.requireSession(threadId).process).toBe(restarted);
    });
    writeServerMessage(adapter, threadId, {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, threadId, {
      id: '2',
      result: { thread: { id: `codex-${threadId}-restarted` } },
    });
    await restart;

    restarted.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 42 } } },
      })}\n`,
    );
    await flushIo();

    await expect(
      adapter.readQuotaSnapshot({
        connectionId: 'codex-a',
        credentialProfileRef: 'canary',
      }),
    ).resolves.toEqual({
      kind: 'snapshot',
      snapshot: {
        connectionId: 'codex-a',
        provider: 'codex',
        source: 'provider-reported',
        accountScope: 'profile',
        observedAt: '2026-08-10T12:00:00.000Z',
        windows: [
          {
            id: 'primary',
            scope: 'account',
            usedPercent: 42,
            observedAt: '2026-08-10T12:00:00.000Z',
          },
        ],
      },
    });
    await service.shutdown();
  });

  test('recovers persisted quota routing before a credential-profile restart', async () => {
    const recovered = new FakeCodexProcess();
    const restarted = new FakeCodexProcess();
    const processes = [recovered, restarted];
    const directory = mkdtempSync(join(tmpdir(), 'codex-quota-recovery-'));
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    const adapter = new CodexAdapter({
      now: () => new Date('2026-08-10T12:00:00.000Z'),
      processFactory: () => processes.shift()!,
      getAppHomeEnv: vi.fn(async (ref) =>
        ref
          ? { env: { CODEX_HOME: `/profiles/${ref}` }, profileRef: ref }
          : undefined,
      ),
    });
    vi.spyOn(adapter, 'getPrerequisites').mockResolvedValue([]);
    const threadId = 'recovered-credential-profile-quota';
    eventStore.appendEvent({
      eventId: 'persisted-quota-route',
      provider: 'codex',
      threadId,
      createdAt: '2026-08-10T11:00:00.000Z',
      method: 'session.started',
      sessionId: threadId,
      initialState: 'created',
      metadata: {
        connectionId: 'codex-a',
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
    } as any);
    eventStore.upsertSession({
      provider: 'codex',
      threadId,
      status: 'running',
      model: 'gpt-5-codex',
      persistSession: true,
      createdAt: '2026-08-10T11:00:00.000Z',
      updatedAt: '2026-08-10T11:00:01.000Z',
    });
    const service = new OrchestrationService({
      adapterRegistry: {
        get: (provider) => (provider === 'codex' ? adapter : undefined),
        list: () => [adapter],
        register: () => {},
      },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });

    try {
      service.initialize();
      // archive#3476: boot recovery restores the session's state and starts
      // no engine. This test's subject is the persisted quota ROUTING that
      // survives into the credential-profile restart, which still needs a
      // live session first — so materialise it the way the turn path does.
      // Not awaited: the codex handshake messages below are what let that
      // start settle, exactly as they did when boot recovery issued it.
      void (
        service as unknown as {
          materializeRecoveredSession(threadId: string): Promise<unknown>;
        }
      )
        .materializeRecoveredSession(threadId)
        .catch(() => undefined);
      await vi.waitFor(() => {
        const transport = (adapter as any).transport;
        expect(transport.requireSession(threadId).process).toBe(recovered);
      });
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: { thread: { id: `codex-${threadId}` } },
      });
      await vi.waitFor(() =>
        expect(
          (adapter as any).transport.requireSession(threadId).codexThreadId,
        ).toBe(`codex-${threadId}`),
      );

      const restart = (
        service as unknown as {
          restartCredentialProfileProviderSession(input: {
            threadId: string;
            signal: AbortSignal;
            credentialProfileRef: string;
          }): Promise<unknown>;
        }
      ).restartCredentialProfileProviderSession({
        threadId,
        signal: new AbortController().signal,
        credentialProfileRef: 'canary',
      });
      await vi.waitFor(() => {
        const transport = (adapter as any).transport;
        expect(transport.requireSession(threadId).process).toBe(restarted);
      });
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: { thread: { id: `codex-${threadId}-restarted` } },
      });
      await restart;

      restarted.stdout.write(
        `${JSON.stringify({
          method: 'account/rateLimits/updated',
          params: { rateLimits: { primary: { usedPercent: 42 } } },
        })}\n`,
      );
      await flushIo();
      await expect(
        adapter.readQuotaSnapshot({
          connectionId: 'codex-a',
          credentialProfileRef: 'canary',
        }),
      ).resolves.toMatchObject({
        snapshot: { windows: [{ usedPercent: 42 }] },
      });
    } finally {
      await service.shutdown();
      eventStore.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('bounds notification cache inserts and evicts the oldest account entry', () => {
    const adapter = new CodexAdapter({ quotaCacheMaxEntries: 2 });
    const transport = (adapter as any).transport;
    for (const connectionId of ['codex-a', 'codex-b', 'codex-c']) {
      transport.handleStdoutLine(
        {
          quotaConnectionId: connectionId,
          quotaAccountScope: 'global',
          quotaCacheKey: `${connectionId}\u0000global`,
        },
        JSON.stringify({
          method: 'account/rateLimits/updated',
          params: { rateLimits: { primary: { usedPercent: 10 } } },
        }),
      );
    }
    const cache = (adapter as any).quotaSnapshots as Map<string, unknown>;
    expect([...cache.keys()]).toEqual([
      'codex-b\u0000global',
      'codex-c\u0000global',
    ]);
  });

  test('logs a rolling notification that lacks quota routing identity', () => {
    const logger = { warn: vi.fn() };
    const adapter = new CodexAdapter({ logger });
    const transport = (adapter as any).transport;
    transport.handleStdoutLine(
      {},
      JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 10 } } },
      }),
    );

    expect(logger.warn).toHaveBeenCalledWith(
      'Codex quota notification dropped',
      { provider: 'codex', reason: 'missing-routing-identity' },
    );
  });

  test('drops a malformed rolling payload without throwing from transport or changing its cached baseline', async () => {
    const pull = new FakeCodexProcess();
    const session = new FakeCodexProcess();
    const logger = { warn: vi.fn() };
    const processes = [pull, session];
    const adapter = new CodexAdapter({
      processFactory: vi.fn(() => processes.shift()!),
      logger,
    });
    const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await respondToQuotaRead(pull, {
      rateLimits: { primary: { usedPercent: 10 } },
    });
    await read;
    await startQuotaSession({
      adapter,
      connectionId: 'codex',
      process: session,
      threadId: 'malformed-notification',
    });

    expect(() =>
      session.stdout.write(
        `${JSON.stringify({
          method: 'account/rateLimits/updated',
          params: { rateLimits: { primary: { usedPercent: 101 } } },
        })}\n`,
      ),
    ).not.toThrow();
    await flushIo();
    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex' }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 10 }] } });
    expect(logger.warn).toHaveBeenCalledWith(
      'Codex quota notification dropped',
      expect.objectContaining({ reason: 'invalid-rate-limit-notification' }),
    );
    await adapter.stopAll();
  });

  // The graceful-rejection test above never exercises the transport's
  // try/catch, because an out-of-range percent is REJECTED, not thrown. This
  // one forces a genuine throw from the quota handler and proves the readline
  // boundary survives it — removing the guard in codex-adapter-transport.ts
  // must redden this test, and previously reddened nothing.
  test('survives a throwing quota handler and keeps processing later notifications', async () => {
    const session = new FakeCodexProcess();
    const notificationErrors: string[] = [];
    const transport = new CodexAdapterTransport(
      () => new Date('2026-08-10T12:00:00.000Z'),
      async () => {},
      () => {
        throw new Error('synthetic quota handler failure');
      },
      (method) => notificationErrors.push(method),
    );
    const record = createCodexSessionRecord({
      externalThreadId: 'throwing-quota',
      process: session as never,
      provider: 'codex',
      threadId: 'throwing-quota',
      model: 'gpt-5.4-codex',
      nowIso: () => '2026-08-10T12:00:00.000Z',
    });
    transport.registerSession(record);
    transport.handleProcess(record);

    expect(() =>
      session.stdout.write(
        `${JSON.stringify({
          method: 'account/rateLimits/updated',
          params: { rateLimits: { primary: { usedPercent: 42 } } },
        })}\n`,
      ),
    ).not.toThrow();
    await flushIo();
    expect(notificationErrors).toContain('account/rateLimits/updated');

    // The transport is not wedged: a subsequent notification still arrives.
    expect(() =>
      session.stdout.write(
        `${JSON.stringify({
          method: 'account/rateLimits/updated',
          params: { rateLimits: { primary: { usedPercent: 43 } } },
        })}\n`,
      ),
    ).not.toThrow();
    await flushIo();
    expect(notificationErrors).toHaveLength(2);
  });

  test('does not let a strictly older notification overwrite a newer quota observation', async () => {
    let now = new Date('2026-08-10T12:00:00.000Z');
    const pull = new FakeCodexProcess();
    const session = new FakeCodexProcess();
    const processes = [pull, session];
    const adapter = new CodexAdapter({
      now: () => now,
      processFactory: vi.fn(() => processes.shift()!),
    });
    const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await respondToQuotaRead(pull, {
      rateLimits: { primary: { usedPercent: 80 } },
    });
    await read;
    await startQuotaSession({
      adapter,
      connectionId: 'codex',
      process: session,
      threadId: 'older-notification',
    });
    now = new Date('2026-08-10T11:59:59.000Z');
    session.stdout.write(
      `${JSON.stringify({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { primary: { usedPercent: 10 } } },
      })}\n`,
    );
    await flushIo();
    await expect(
      adapter.readQuotaSnapshot({ connectionId: 'codex' }),
    ).resolves.toMatchObject({ snapshot: { windows: [{ usedPercent: 80 }] } });
    await adapter.stopAll();
  });

  test('returns typed not-authenticated for a structured transport refusal and provider-error for synchronous spawn failure', async () => {
    const process = new FakeCodexProcess();
    const adapter = new CodexAdapter({ processFactory: () => process });
    const read = adapter.readQuotaSnapshot({ connectionId: 'codex' });
    await flushIo();
    process.stdout.write(
      `${JSON.stringify({ id: '1', error: { code: 'authentication_required', message: 'anything' } })}\n`,
    );
    await expect(read).resolves.toEqual({
      kind: 'unavailable',
      reason: 'not-authenticated',
    });
    await expect(
      new CodexAdapter({
        processFactory: () => {
          throw new Error('sync spawn');
        },
      }).readQuotaSnapshot({ connectionId: 'codex' }),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'provider-error' });
  });

  describe('a start that fails with nothing left running is settled', () => {
    const input = {
      provider: 'codex' as const,
      threadId: 'failed-start',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    };
    const settledStart = {
      name: 'SessionStartRefusedError',
      code: 'provider_session_start_failed',
    };

    test('before any process exists', async () => {
      const adapter = new CodexAdapter({
        processFactory: () => {
          throw new Error('spawn codex ENOENT');
        },
      });
      await expect(adapter.startSession(input)).rejects.toMatchObject({
        ...settledStart,
        message: expect.stringContaining('spawn codex ENOENT'),
      });
    });

    test('once the process it started is confirmed gone', async () => {
      const process = new FakeCodexProcess();
      const adapter = new CodexAdapter({ processFactory: () => process });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const start = adapter.startSession(input);
      const failure = expect(start).rejects.toMatchObject({
        ...settledStart,
        message: expect.stringContaining('not logged in'),
      });
      await flushIo();
      process.stdout.write(
        `${JSON.stringify({ id: '1', error: { code: -32000, message: 'not logged in' } })}\n`,
      );
      await failure;
      expect(process.killed).toBe(true);
      // No session was announced, so none ends.
      expect(await nextEventOrNull(iterator)).toBeNull();
      await expect(adapter.hasSession(input.threadId)).resolves.toBe(false);
    });

    test('but not while the process may still be running', async () => {
      const process = new DeferredExitCodexProcess();
      const adapter = new CodexAdapter({ processFactory: () => process });
      const start = adapter.startSession(input).catch((error) => error);
      await flushIo();
      process.stdout.write(
        `${JSON.stringify({ id: '1', error: { code: -32000, message: 'not logged in' } })}\n`,
      );
      const failure = await start;
      expect(failure).toBeInstanceOf(AggregateError);
      expect(failure.name).not.toBe('SessionStartRefusedError');
      process.confirmExit();
    });
  });

  test('rejects a duplicate session before creating a second process', async () => {
    processHandle = new FakeCodexProcess();
    const processFactory = vi.fn(() => processHandle!);
    const adapter = new CodexAdapter({ processFactory });
    const input = {
      provider: 'codex' as const,
      threadId: 'duplicate-thread',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    };

    const first = adapter.startSession(input);
    await expect(adapter.startSession(input)).rejects.toThrow('already exists');
    await flushIo();
    writeServerMessage(adapter, 'duplicate-thread', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'duplicate-thread', {
      id: '2',
      result: { thread: { id: 'codex-duplicate' }, model: 'gpt-5-codex' },
    });

    await expect(first).resolves.toMatchObject({
      threadId: 'duplicate-thread',
    });
    expect(processFactory).toHaveBeenCalledOnce();
    await adapter.stopAll();
  });

  // archive#903: `session.configured` is the only event that carries a model into the
  // read model and the persisted session row, and Codex published it once, at
  // session start — so a per-turn model change lived in adapter memory alone
  // and a rehydrated session reported the model it started with.
  test('restates session.configured when a turn changes the model, carrying cwd', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-remodel',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-remodel', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-remodel', {
      id: '2',
      result: { thread: { id: 'codex-thread-remodel' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-remodel',
      input: 'switch models',
      modelId: 'gpt-5.1-codex',
    });
    writeServerMessage(adapter, 'thread-remodel', {
      id: '3',
      result: { turn: { id: 'turn-remodel' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await flushIo();

    const seen: Array<{ method: string; model?: string; cwd?: string }> = [];
    for (let index = 0; index < 6; index++) {
      const next = await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timed out')), 1_000),
        ),
      ]).catch(() => null);
      if (!next || next.done) break;
      seen.push(next.value as { method: string; model?: string; cwd?: string });
      if (
        seen.filter((event) => event.method === 'session.configured').length ===
        2
      ) {
        break;
      }
    }

    const configured = seen.filter(
      (event) => event.method === 'session.configured',
    );
    expect(configured).toHaveLength(2);
    expect(configured[0].model).toBe('gpt-5-codex');
    expect(configured[1].model).toBe('gpt-5.1-codex');
    // `buildAgentRunSummary` reads cwd off the LATEST session.configured with
    // no fallback, so the restatement has to carry it forward.
    expect(configured[1].cwd).toBe('/tmp/project');

    await adapter.stopAll();
  });

  test.each(['home', 'profile'] as const)(
    'a native return refuses a changed %s before starting another Codex process',
    async (changed) => {
      const cwd = makeSessionWorkspace('codex-binding-workspace-');
      let home = '/profiles/original';
      let profileRef = 'original';
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({ env: { CODEX_HOME: home }, profileRef }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      try {
        const source = adapter.startSession({
          provider: 'codex',
          threadId: 'binding-source',
          cwd,
        });
        await flushIo();
        processHandle.stdout.write(
          `${JSON.stringify({ id: '1', result: {} })}\n`,
        );
        await flushIo();
        processHandle.stdout.write(
          `${JSON.stringify({ id: '2', result: { thread: { id: 'native-source' } } })}\n`,
        );
        await source;
        let bindingKey: string | undefined;
        for (let count = 0; count < 4; count++) {
          const event = (await iterator.next()).value;
          if (
            event?.method === 'session.configured' &&
            typeof event.metadata?.nativeResumeBindingKey === 'string'
          ) {
            bindingKey = event.metadata.nativeResumeBindingKey;
            break;
          }
        }
        if (!bindingKey) throw new Error('No observed source binding');
        if (changed === 'home') home = '/profiles/replacement';
        else profileRef = 'replacement';
        expect(adapter.preparedTurnBinding('binding-source')).toMatchObject({
          bindingKey,
          nativeIdentity: { sessionId: 'native-source' },
        });
        await adapter.stopSession('binding-source');
        const invocations = processFactory.mock.calls.length;
        await expect(
          adapter.startSession({
            provider: 'codex',
            threadId: 'binding-return',
            cwd,
            resumeCursor: { codexThreadId: 'native-source' },
            requireNativeResumeIdentity: true,
            nativeResumeBindingKey: bindingKey,
          }),
        ).rejects.toThrow('different engine home or credential profile');
        expect(processFactory).toHaveBeenCalledTimes(invocations);
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test.each(['native-original', 'native-other'])(
    'exact native resume checks the provider response %s and closes a mismatched process',
    async (observedId) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const events: Array<{
        method: string;
        metadata?: Record<string, unknown>;
      }> = [];
      const controller = new AbortController();
      const drain = (async () => {
        for await (const event of adapter.streamEvents({
          signal: controller.signal,
        }))
          events.push(event);
      })();
      const started = adapter.startSession({
        provider: 'codex',
        threadId: 'strict-resume',
        cwd: makeSessionWorkspace('codex-resume-workspace-'),
        resumeCursor: { codexThreadId: 'native-original' },
        requireNativeResumeIdentity: true,
      });
      const result = started.then(
        (session) => ({ session }),
        (error) => ({ error }),
      );
      await flushIo();
      processHandle.stdout.write(
        `${JSON.stringify({ id: '1', result: {} })}\n`,
      );
      await flushIo();
      processHandle.stdout.write(
        `${JSON.stringify({ id: '2', result: { thread: { id: observedId } } })}\n`,
      );
      try {
        const outcome = await withTimeout(result, 'strict resume');
        if (observedId === 'native-original') {
          expect(outcome).toHaveProperty(
            'session.resumeCursor.codexThreadId',
            'native-original',
          );
          await vi.waitFor(() =>
            expect(events).toContainEqual(
              expect.objectContaining({
                method: 'session.configured',
                metadata: expect.objectContaining({
                  nativeResumeIdentity: 'matched',
                }),
              }),
            ),
          );
        } else {
          expect(outcome).toHaveProperty(
            'error.message',
            'The engine opened a different native conversation; the requested resume was refused.',
          );
          expect(processHandle.killed).toBe(true);
          expect(
            events.some((event) => event.method === 'session.configured'),
          ).toBe(false);
          expect(await adapter.hasSession('strict-resume')).toBe(false);
        }
      } finally {
        await adapter.stopAll();
        controller.abort();
        await drain;
      }
    },
  );

  test('starts a Codex session, sends turns, and maps notifications to canonical events', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-1',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      modelOptions: {
        reasoningEffort: 'high',
        fastMode: true,
      },
    });
    await flushIo();

    writeServerMessage(adapter, 'thread-1', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-1', {
      id: '2',
      result: {
        thread: {
          id: 'codex-thread-1',
        },
        model: 'gpt-5-codex',
      },
    });

    const session = await withTimeout(startSessionPromise, 'startSession');
    await flushIo();
    expect(session).toMatchObject({
      threadId: 'thread-1',
      status: 'ready',
      resumeCursor: { codexThreadId: 'codex-thread-1' },
    });

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-1',
      input: 'Inspect the repo',
      modelOptions: {
        reasoningEffort: 'high',
        fastMode: true,
      },
    });

    writeServerMessage(adapter, 'thread-1', {
      id: '3',
      result: {
        turn: {
          id: 'turn-1',
        },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'thread/status/changed',
      params: {
        threadId: 'codex-thread-1',
        status: { type: 'active', activeFlags: [] },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'item/started',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        item: {
          type: 'commandExecution',
          id: 'tool-1',
          command: 'ls',
          cwd: '/tmp/project',
          status: 'inProgress',
          commandActions: [],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
          processId: 'pty-1',
          source: 'localShell',
        },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'item/commandExecution/outputDelta',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        itemId: 'tool-1',
        delta: 'file-a\n',
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'item/completed',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        item: {
          type: 'commandExecution',
          id: 'tool-1',
          command: 'ls',
          cwd: '/tmp/project',
          status: 'completed',
          commandActions: [],
          aggregatedOutput: 'file-a\n',
          exitCode: 0,
          durationMs: 12,
          processId: 'pty-1',
          source: 'localShell',
        },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        itemId: 'msg-1',
        delta: 'Done.',
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'item/reasoning/textDelta',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        itemId: 'reason-1',
        delta: 'Need to check files first.',
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'codex-thread-1',
        turnId: 'turn-1',
        tokenUsage: {
          total: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            cachedInputTokens: 2,
          },
        },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'thread/status/changed',
      params: {
        threadId: 'codex-thread-1',
        status: { type: 'idle' },
      },
    });
    writeServerMessage(adapter, 'thread-1', {
      method: 'turn/completed',
      params: {
        threadId: 'codex-thread-1',
        turn: {
          id: 'turn-1',
          status: 'completed',
          items: [],
          error: null,
        },
      },
    });

    const turn = await withTimeout(sendTurnPromise, 'sendTurn');
    expect(mockProviderOpsAdd).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        operation: 'adapter-model-options',
        model_options: 'applied',
      }),
    );
    await flushIo();
    expect(turn).toEqual({
      threadId: 'thread-1',
      turnId: 'turn-1',
      resumeCursor: {
        codexThreadId: 'codex-thread-1',
        turnId: 'turn-1',
      },
    });

    const events = [
      await nextEvent(iterator, 'event 1'),
      await nextEvent(iterator, 'event 2'),
      await nextEvent(iterator, 'event 3'),
      await nextEvent(iterator, 'event 4'),
      await nextEvent(iterator, 'event 5'),
      await nextEvent(iterator, 'event 6'),
      await nextEvent(iterator, 'event 7'),
      await nextEvent(iterator, 'event 8'),
      await nextEvent(iterator, 'event 9'),
      await nextEvent(iterator, 'event 10'),
      await nextEvent(iterator, 'event 11'),
      await nextEvent(iterator, 'event 12'),
    ];
    const methods = events.map((event) => event.method);

    expectCanonicalSessionLifecycle(methods);
    expect(methods).toContain('session.state-changed');
    expect(methods).toContain('tool.started');
    expect(methods).toContain('tool.progress');
    expect(methods).toContain('tool.completed');
    expect(methods).toContain('content.text-delta');
    expect(methods).toContain('content.reasoning-delta');
    expect(methods).toContain('token-usage.updated');
    expect(methods).toContain('turn.completed');

    const usageEvent = events.find(
      (event) => event.method === 'token-usage.updated',
    );
    expect(usageEvent).toMatchObject({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      cacheReadTokens: 2,
    });

    const idleEvent = events.find(
      (event) =>
        event.method === 'session.state-changed' &&
        event.from === 'running' &&
        event.to === 'idle',
    );
    const completedEvent = events.find(
      (event) => event.method === 'turn.completed',
    );

    expect(idleEvent).toBeTruthy();
    expect(completedEvent).toMatchObject({
      turnId: 'turn-1',
      finishReason: 'stop',
      outputText: 'Done.',
    });

    const writtenMethods = processHandle.stdin.lines.map(
      (line) => parseLine(line).method,
    );
    expect(writtenMethods).toEqual([
      'initialize',
      'initialized',
      'thread/start',
      'turn/start',
    ]);
  });

  // archive#3451 fix round (H3): `interruptTurn` now matches claude/acp's
  // pattern exactly — `activeTurnId` and `terminalPublishedForTurnId` are
  // touched ONLY on a confirmed publish (after the RPC succeeds), never
  // eagerly before the await. The double-terminal guard for a later
  // `stopSession` (the cooperative-stop hard-teardown path calls it right
  // after attempting interrupt) is now the EXPLICIT
  // `terminalPublishedForTurnId` fact, not an inferred-from-clearing one.
  test('interruptTurn only clears activeTurnId and marks the terminal published AFTER a confirmed publish, and a later stopSession does not double-publish', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-interrupt',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-interrupt', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-interrupt', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-interrupt' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-interrupt',
      input: 'do something',
    });
    writeServerMessage(adapter, 'thread-interrupt', {
      id: '3',
      result: { turn: { id: 'turn-1' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await flushIo();

    const record = (adapter as any).transport.requireSession(
      'thread-interrupt',
    );
    expect(record.activeTurnId).toBe('turn-1');

    const interruptPromise = adapter.interruptTurn(
      'thread-interrupt',
      'turn-1',
    );
    await flushIo();
    // archive#3451 (H3): NOT cleared yet — the RPC has not resolved. The
    // recovery interrupt hook and the accept-then-abort race cleanup
    // (orchestration-service.ts) both catch a rejected interruptTurn and
    // rely on a LATER canonical terminal to close the turn; clearing here
    // would have silently disarmed that fallback.
    expect(record.activeTurnId).toBe('turn-1');
    expect(record.terminalPublishedForTurnId).toBeUndefined();

    const pendingIds = [
      ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
    ];
    expect(pendingIds).toHaveLength(1);
    writeServerMessage(adapter, 'thread-interrupt', {
      id: pendingIds[0],
      result: {},
    });
    const interruptResult = await withTimeout(
      interruptPromise,
      'interruptTurn',
    );
    expect(interruptResult).toEqual({ outcome: 'cancelled', turnId: 'turn-1' });
    // Now cleared/marked, right after the confirmed publish below.
    expect(record.activeTurnId).toBeUndefined();
    expect(record.terminalPublishedForTurnId).toBe('turn-1');

    // The hard-teardown path this guards: orchestration-service would
    // already have published its own turn.aborted for this turnId before
    // calling stopSession (see interruptUserTurnCooperatively's deadline
    // branch). This proves stopSession's own orphaned-turn synthesis does
    // NOT also fire for the same turn.
    await adapter.stopSession('thread-interrupt');

    const events = await drainEvents(iterator);
    const methods = events.map((event) => event.method);
    expect(methods).toContain('turn.aborted');
    expect(methods).toContain('session.exited');
    expect(
      events.filter(
        (event) =>
          event.method === 'runtime.error' && event.turnId === 'turn-1',
      ),
    ).toHaveLength(0);
    expect(
      events.filter((event) => event.method === 'turn.aborted'),
    ).toHaveLength(1);
  });

  // archive#3473: a turn that reaches its own terminal while turn/interrupt
  // is still out keeps that terminal; the interrupt's confirmation must not
  // follow it with a contradictory turn.aborted.
  test.each([
    { status: 'completed', terminal: 'turn.completed' },
    { status: 'failed', terminal: 'runtime.error' },
  ])(
    'a turn/completed ($status) that lands while turn/interrupt is in flight is the only terminal',
    async ({ status, terminal }) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-interrupt-race';
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: { thread: { id: 'codex-thread-race' }, model: 'gpt-5-codex' },
      });
      await withTimeout(startSessionPromise, 'startSession');
      const sendTurnPromise = adapter.sendTurn({ threadId, input: 'go' });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '3',
        result: { turn: { id: 'turn-1' } },
      });
      await withTimeout(sendTurnPromise, 'sendTurn');
      await flushIo();

      const interruptPromise = adapter.interruptTurn(threadId, 'turn-1');
      await flushIo();
      writeServerMessage(adapter, threadId, {
        method: 'turn/completed',
        params: {
          threadId: 'codex-thread-race',
          turn: {
            id: 'turn-1',
            status,
            items: [],
            error: status === 'failed' ? { message: 'x' } : null,
          },
        },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, { id: '4', result: {} });
      await withTimeout(interruptPromise, 'interruptTurn');

      const events = await drainEvents(iterator);
      expect(
        events
          .filter(
            (event) =>
              event.turnId === 'turn-1' &&
              ['turn.completed', 'turn.aborted', 'runtime.error'].includes(
                event.method,
              ),
          )
          .map((event) => event.method),
      ).toEqual([terminal]);
      await adapter.stopAll();
    },
  );

  test('steerTurn sends app-server turn/steer on the open turn', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    expect(adapter.metadata.durability.steerPlacement.state).toBe('native');
    expect(
      Object.entries(adapter.metadata.durability)
        .filter(([, cell]) => cell.state === 'native')
        .map(([key]) => key),
    ).toEqual(['steerPlacement']);
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-steer',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-steer', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-steer', {
      id: '2',
      result: { thread: { id: 'codex-thread-steer' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-steer',
      input: 'run the tests',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-steer', {
      id: '3',
      result: { turn: { id: 'turn-steer-1' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await nextEvent(iterator, 'turn.started');

    const steerPromise = adapter.steerTurn(
      'thread-steer',
      'focus on failing tests',
      'turn-steer-1',
    );
    await flushIo();
    const record = (adapter as any).transport.requireSession('thread-steer');
    const pendingIds = [
      ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
    ];
    expect(pendingIds).toHaveLength(1);
    writeServerMessage(adapter, 'thread-steer', {
      id: pendingIds[0],
      result: { turnId: 'turn-steer-1' },
    });
    await withTimeout(steerPromise, 'steerTurn');

    const steerRequest = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'turn/steer');
    expect(steerRequest?.params).toEqual({
      threadId: 'codex-thread-steer',
      input: [
        {
          type: 'text',
          text: 'focus on failing tests',
          text_elements: [],
        },
      ],
      expectedTurnId: 'turn-steer-1',
    });
    await expect(
      nextEvent(iterator, 'steer turn.started'),
    ).resolves.toMatchObject({
      method: 'turn.started',
      turnId: 'turn-steer-1',
      prompt: 'focus on failing tests',
      inputKind: 'steer',
    });
    expect(record.activeTurnId).toBe('turn-steer-1');
    await adapter.stopAll();
  });

  test('steerTurn maps a dead turn to ProviderTurnEndedError', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-steer-ended',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-steer-ended', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-steer-ended', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-steer-ended' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await expect(
      adapter.steerTurn('thread-steer-ended', 'too late', 'missing-turn'),
    ).rejects.toMatchObject({ name: 'ProviderTurnEndedError' });
    await adapter.stopAll();
  });

  // archive#3451 finding B1 (fix #2): mirrors claude-adapter.ts's and
  // acp-adapter.ts's own target-mismatch guard, which codex previously
  // lacked. Given an explicit turnId that does not match the CURRENT
  // activeTurnId, refuse rather than blindly acting on a caller's stale id
  // (the exact shape a bounded fact-set-derived turnId can produce).
  test('interruptTurn returns target-mismatch for a stale explicit turnId, without touching activeTurnId', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-mismatch',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-mismatch', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-mismatch', {
      id: '2',
      result: { thread: { id: 'codex-thread-mismatch' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-mismatch',
      input: 'do something',
    });
    writeServerMessage(adapter, 'thread-mismatch', {
      id: '3',
      result: { turn: { id: 'turn-current' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await flushIo();

    const record = (adapter as any).transport.requireSession('thread-mismatch');
    expect(record.activeTurnId).toBe('turn-current');

    const result = await adapter.interruptTurn('thread-mismatch', 'turn-stale');
    expect(result).toEqual({
      outcome: 'target-mismatch',
      activeTurnId: 'turn-current',
    });
    // Refused before ever writing to the process — activeTurnId untouched.
    expect(record.activeTurnId).toBe('turn-current');
    expect(
      processHandle.stdin.lines.map((line) => parseLine(line).method),
    ).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start']);
  });

  // archive#3451 fix round: the double-terminal race H3's clear-on-success
  // change reopened for `runCooperativeStop`'s deadline path (the one caller
  // WITH an unconditional fallback) — closed by `rejectPendingRpcRequests`
  // detecting the in-flight `turn/interrupt` at the moment `stopSession`
  // force-rejects it.
  test('a turn/interrupt still in flight when stopSession force-rejects it does not get a duplicate synthesized terminal', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-race',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-race', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-race', {
      id: '2',
      result: { thread: { id: 'codex-thread-race' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-race',
      input: 'do something',
    });
    writeServerMessage(adapter, 'thread-race', {
      id: '3',
      result: { turn: { id: 'turn-race' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await flushIo();

    // Dispatch interrupt but never respond to its RPC — mirrors an
    // unresponsive engine, exactly the case runCooperativeStop's deadline
    // exists for. The deadline "wins" and calls stopSession while this is
    // still pending.
    const interruptPromise = adapter.interruptTurn('thread-race', 'turn-race');
    await flushIo();

    // orchestration-service's own turn.aborted, published BEFORE calling
    // stopSession in the real deadline branch — asserted separately below;
    // this test only proves the ADAPTER side does not ALSO publish one.
    await adapter.stopSession('thread-race');
    await interruptPromise.catch(() => undefined);

    const events = await drainEvents(iterator);
    const methods = events.map((event) => event.method);
    expect(methods).toContain('session.exited');
    expect(
      events.filter((event) => event.method === 'runtime.error'),
    ).toHaveLength(0);
    expect(
      events.filter((event) => event.method === 'turn.aborted'),
    ).toHaveLength(0);
  });

  // archive#3451 finding H3 (the primary gap): interruptTurn's RPC rejects
  // for a reason OTHER than a concurrent teardown (e.g. codex returns a
  // JSON-RPC error for turn/interrupt — "no such turn", already gone) —
  // NOTHING marks the turn resolved. A LATER, INDEPENDENT stopSession must
  // still synthesize the missing terminal, exactly like the recovery
  // interrupt hook and the accept-then-abort race cleanup
  // (orchestration-service.ts) both implicitly rely on.
  test('interruptTurn RPC rejection (not a concurrent teardown) leaves activeTurnId intact, so a later independent stopSession still synthesizes', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-reject',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-reject', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-reject', {
      id: '2',
      result: { thread: { id: 'codex-thread-reject' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-reject',
      input: 'do something',
    });
    writeServerMessage(adapter, 'thread-reject', {
      id: '3',
      result: { turn: { id: 'turn-reject' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');
    await flushIo();

    const record = (adapter as any).transport.requireSession('thread-reject');
    const interruptPromise = adapter.interruptTurn(
      'thread-reject',
      'turn-reject',
    );
    await flushIo();
    const pendingIds = [
      ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
    ];
    expect(pendingIds).toHaveLength(1);
    // codex answers with a genuine JSON-RPC error — the interrupt RPC
    // settles (rejects) entirely on its own, with no teardown involved.
    writeServerMessage(adapter, 'thread-reject', {
      id: pendingIds[0],
      error: { code: -32000, message: 'No such turn' },
    });
    await expect(interruptPromise).rejects.toThrow('No such turn');

    // H3: nothing marked this turn resolved on the failed interrupt.
    expect(record.activeTurnId).toBe('turn-reject');
    expect(record.terminalPublishedForTurnId).toBeUndefined();

    // Later, unrelated: the app-server exits unexpectedly (the SAME safety
    // net finalizeUnexpectedExit provides for every other orphaned turn).
    processHandle.exitCode = 1;
    processHandle.emit('exit', 1);

    const events = await drainEvents(iterator);
    const orphanedErrors = events.filter(
      (event) =>
        event.method === 'runtime.error' && event.turnId === 'turn-reject',
    );
    expect(orphanedErrors).toHaveLength(1);
  });

  // archive#3451 fix round D2: an ABANDONED interrupt for an EARLIER turn
  // must not disarm a LATER turn's synthesis. `pendingRpcRequests` has no
  // timeout eviction, so turn-1's turn/interrupt can still be pending when
  // turn-2 starts and later crashes — before D2, `rejectPendingRpcRequests`
  // returned a bare boolean ("was SOME turn/interrupt pending"), so turn-2's
  // process death would have incorrectly been treated as "some caller owns
  // this," skipping the orphaned-turn synthesis turn-2 actually needs.
  test('an abandoned interrupt for turn-1 does not suppress turn-2s orphaned-turn synthesis', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-cross-turn',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-cross-turn', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-cross-turn', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-cross-turn' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    // Turn 1 starts, then gets interrupted, and the interrupt RPC is left
    // unanswered — mirrors the accept-then-abort cleanup abandoning it after
    // its own budget, without ever cancelling the underlying RPC.
    const sendTurnOnePromise = adapter.sendTurn({
      threadId: 'thread-cross-turn',
      input: 'first turn',
    });
    writeServerMessage(adapter, 'thread-cross-turn', {
      id: '3',
      result: { turn: { id: 'turn-1' } },
    });
    await withTimeout(sendTurnOnePromise, 'sendTurn 1');
    await flushIo();
    const abandonedInterrupt = adapter
      .interruptTurn('thread-cross-turn', 'turn-1')
      .catch(() => undefined);
    await flushIo();

    // Turn 2 starts on the SAME thread — mirrors the record being reused
    // for a fresh turn while the old interrupt RPC is still outstanding.
    const record = (adapter as any).transport.requireSession(
      'thread-cross-turn',
    );
    // Confirms the premise: interruptTurn has not resolved (its RPC is
    // still pending), so it has not touched activeTurnId yet.
    expect(record.activeTurnId).toBe('turn-1');
    completeServerTurn(
      adapter,
      'thread-cross-turn',
      'codex-thread-cross-turn',
      'turn-1',
    );
    const sendTurnTwoPromise = adapter.sendTurn({
      threadId: 'thread-cross-turn',
      input: 'second turn',
    });
    writeServerMessage(adapter, 'thread-cross-turn', {
      id: '5',
      result: { turn: { id: 'turn-2' } },
    });
    await withTimeout(sendTurnTwoPromise, 'sendTurn 2');
    await flushIo();
    expect(record.activeTurnId).toBe('turn-2');
    expect(record.terminalPublishedForTurnId).toBeUndefined();

    // Turn 2's process now crashes, with turn-1's interrupt STILL pending.
    processHandle.exitCode = 1;
    processHandle.emit('exit', 1);
    await abandonedInterrupt;

    const events = await drainEvents(iterator);
    const turnTwoOrphaned = events.filter(
      (event) => event.method === 'runtime.error' && event.turnId === 'turn-2',
    );
    expect(turnTwoOrphaned).toHaveLength(1);
    const turnOneOrphaned = events.filter(
      (event) => event.method === 'runtime.error' && event.turnId === 'turn-1',
    );
    expect(turnOneOrphaned).toHaveLength(0);
  });

  /**
   * #2486: per-child stop and the cascading parent stop, replayed from real
   * codex-cli 0.155.1 captures
   * (`codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl`,
   * `codex-0.155.1-collab-v1-parent-stop-cascades-children.jsonl`) through
   * the real adapter. The captured child (and parent) thread/turn ids are
   * fixed by the fixture's own scrubbing (`00000000-0000-7000-8000-…N`).
   */
  describe('stop and interrupt reach the child before the parent (#2486)', () => {
    // codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl:
    // parent 001/002, its one child 004/005.
    const PARENT_TURN_ID = '00000000-0000-7000-8000-000000000002';
    const CHILD_ID = '00000000-0000-7000-8000-000000000004';
    const CHILD_TURN_ID = '00000000-0000-7000-8000-000000000005';

    test('child steer targets only the owned active child and refuses stale or unknown targets', async () => {
      processHandle = new FakeCodexProcess();
      const screenshot =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAI0lEQVR4nGOUq/BmIAUwkaSaYVQDcYCJSHVwMKqBGEByKAEA408BAa+t6k4AAAAASUVORK5CYII=';
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-child-steer';
      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const before = processHandle.stdin.lines.length;
      expect(
        await adapter.steerChildWork(
          threadId,
          'unknown-child',
          CHILD_TURN_ID,
          'hello',
        ),
      ).toEqual({ outcome: 'no-active-task' });
      expect(
        await adapter.steerChildWork(threadId, CHILD_ID, 'old-turn', 'hello'),
      ).toEqual({ outcome: 'no-active-task' });
      expect(processHandle.stdin.lines).toHaveLength(before);
      const pending = adapter.steerChildWork(
        threadId,
        CHILD_ID,
        CHILD_TURN_ID,
        'hello child',
        [
          {
            kind: 'image',
            name: 'sample.png',
            mimeType: 'image/png',
            size: 92,
            dataUrl: screenshot,
          },
        ],
      );
      await respondToLatestPendingRequest(adapter, threadId, {
        turnId: CHILD_TURN_ID,
      });
      expect(await pending).toEqual({
        outcome: 'steered',
        turnId: CHILD_TURN_ID,
      });
      const requests = processHandle.stdin.lines.slice(before).map(parseLine);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        method: 'turn/steer',
        params: {
          threadId: CHILD_ID,
          expectedTurnId: CHILD_TURN_ID,
          input: [
            { type: 'text', text: 'hello child', text_elements: [] },
            { type: 'image', url: screenshot },
          ],
        },
      });
      await adapter.stopAll();
    });

    test('v2 child refuses direct steer without sending an RPC', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-v2-child-steer';
      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V2_CLIENT_TURN_INTERRUPT,
      );
      const before = processHandle.stdin.lines.length;
      expect(
        await adapter.steerChildWork(
          threadId,
          CHILD_ID,
          CHILD_TURN_ID,
          'hello',
        ),
      ).toEqual({ outcome: 'unsupported' });
      expect(processHandle.stdin.lines).toHaveLength(before);
      await adapter.stopAll();
    });

    test('child steer reports an ended-turn rejection from Codex without retrying', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-child-steer-race';
      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const before = processHandle.stdin.lines.length;
      const pending = adapter.steerChildWork(
        threadId,
        CHILD_ID,
        CHILD_TURN_ID,
        'hello',
      );
      await flushIo();
      const record = (adapter as any).transport.requireSession(threadId);
      const id = [...record.pendingRpcRequests.keys()].at(-1);
      writeServerMessage(adapter, threadId, {
        id,
        error: { code: -32600, message: 'no active turn' },
      });
      expect(await pending).toEqual({ outcome: 'no-active-task' });
      expect(
        processHandle.stdin.lines
          .slice(before)
          .map(parseLine)
          .map((message) => message.method),
      ).toEqual(['turn/steer']);
      await adapter.stopAll();
    });
    // codex-0.155.1-collab-v1-parent-stop-cascades-children.jsonl: same
    // parent ids, two children — registered in this order (004 spawned
    // before 006 in the capture's own collabAgentToolCall spawnAgent items).
    const CASCADE_PARENT_TURN_ID = '00000000-0000-7000-8000-000000000002';
    const CASCADE_CHILD_A_ID = '00000000-0000-7000-8000-000000000004';
    const CASCADE_CHILD_A_TURN_ID = '00000000-0000-7000-8000-000000000005';
    const CASCADE_CHILD_B_ID = '00000000-0000-7000-8000-000000000006';
    const CASCADE_CHILD_B_TURN_ID = '00000000-0000-7000-8000-000000000007';

    function interruptRpcCalls(lines: readonly string[]): unknown[] {
      return lines
        .map((line) => parseLine(line))
        .filter((msg) => msg.method === 'turn/interrupt');
    }

    /** Polls until `predicate` is true, or fails with a clear message. */
    async function waitFor(
      predicate: () => boolean,
      { timeoutMs = 8_000, intervalMs = 50 } = {},
    ): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() >= deadline) {
          throw new Error(
            `Timed out after ${timeoutMs}ms waiting for condition`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }

    test('a spawned child names its own rollout under the CODEX_HOME the session was spawned with', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(
        (_env?: Record<string, string>) => processHandle!,
      );
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/profiles/child-home' },
          profileRef: 'child-home',
        }),
      });
      const transport = (adapter as any).transport;
      const published: any[] = [];
      const publish = transport.publish.bind(transport);
      transport.publish = (event: any, record?: unknown) => {
        published.push(event);
        return publish(event, record);
      };
      const threadId = 'thread-child-transcript-ref';
      try {
        await replayCodexCollabPrefix(
          adapter,
          threadId,
          CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
        );
        // The home the process was actually spawned with...
        expect(processFactory.mock.calls[0][0]).toMatchObject({
          CODEX_HOME: '/profiles/child-home',
        });
        // ...is the one the running child's published ref names.
        const refs = published.flatMap((event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'snapshot'
            ? event.delta.running
                .filter((item: any) => item.childId === CHILD_ID)
                .map((item: any) => item.transcript)
            : [],
        );
        expect(refs.length).toBeGreaterThan(0);
        expect(refs.at(-1)).toEqual({
          kind: 'codex-thread',
          threadId: CHILD_ID,
          configHome: '/profiles/child-home',
        });
      } finally {
        await adapter.stopAll();
      }
    });

    test('per-child stop sends exactly two interrupts — the child, then the parent — and both settle cancelled', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'thread-per-child-stop';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      expect(record.activeTurnId).toBe(PARENT_TURN_ID);
      const linesBefore = processHandle.stdin.lines.length;

      const stopPromise = adapter.stopProviderTask(threadId, CHILD_ID);
      // The child's own interrupt RPC, then the parent's — each awaited in
      // turn, exactly as `interruptCodexChild`/`performCodexParentTurnInterrupt`
      // send them one at a time.
      await respondToLatestPendingRequest(adapter, threadId, {});
      await respondToLatestPendingRequest(adapter, threadId, {});
      const result = await withTimeout(stopPromise, 'stopProviderTask');
      expect(result).toEqual({ outcome: 'stopped', taskId: CHILD_ID });

      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      );
      expect(interrupts).toEqual([
        {
          jsonrpc: '2.0',
          id: expect.any(String),
          method: 'turn/interrupt',
          params: { threadId: CHILD_ID, turnId: CHILD_TURN_ID },
        },
        {
          jsonrpc: '2.0',
          id: expect.any(String),
          method: 'turn/interrupt',
          params: {
            threadId: record.codexThreadId,
            turnId: PARENT_TURN_ID,
          },
        },
      ]);

      // The parent's turn ended immediately (code-side, on RPC success) —
      // never waiting on the child's own stream.
      expect(record.activeTurnId).toBeUndefined();

      // The child's terminal is DERIVED, never defaulted: only its own
      // `turn/completed` (fed here as codex would actually send it, some
      // time later) settles it `cancelled` — never assumed from the stop
      // request alone.
      writeServerMessage(adapter, threadId, {
        method: 'turn/completed',
        params: {
          threadId: CHILD_ID,
          turn: { id: CHILD_TURN_ID, status: 'interrupted', items: [] },
        },
      });
      await flushIo();

      // ONE drain, at the end: `drainEvents` races a real (possibly
      // abandoned) `iterator.next()` against a timeout, so a SECOND call
      // can lose an event to the first call's orphaned pending read (the
      // queue delivers to whichever waiter is registered first). Every
      // other test in this file drains exactly once for the same reason.
      const events = await drainEvents(iterator);
      const parentAborted = events.find(
        (event) =>
          event.method === 'turn.aborted' && event.turnId === PARENT_TURN_ID,
      );
      expect(parentAborted).toMatchObject({ reason: 'interrupted' });

      // Immediate feedback once the stop request is sent: NOT `cancelled`
      // (nothing had confirmed the child actually stopped yet) — the same
      // `stopped-unconfirmed` the MODEL-initiated closeAgent/interruptAgent
      // paths already give — THEN, once the child's own `turn/completed`
      // arrives, `cancelled`. Order matters: this is the sequence, not just
      // the final state.
      const childSettles = events
        .filter(
          (event) =>
            event.method === 'child-work.updated' &&
            event.delta.kind === 'settle' &&
            event.delta.childId === CHILD_ID,
        )
        .map((event) => event.delta.status);
      expect(childSettles).toEqual(['stopped-unconfirmed', 'cancelled']);
    });

    test('a failed child interrupt still interrupts the parent', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-child-interrupt-fails';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      const linesBefore = processHandle.stdin.lines.length;

      const stopPromise = adapter.stopProviderTask(threadId, CHILD_ID);
      // The child's OWN interrupt RPC fails (a JSON-RPC error, not a
      // result) — `interruptCodexChild` must swallow it and the parent step
      // must still run.
      await flushIo();
      const pendingIds = [
        ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
      ];
      writeServerMessage(adapter, threadId, {
        id: pendingIds.at(-1),
        error: { code: -32000, message: 'boom' },
      });
      await flushIo();
      await respondToLatestPendingRequest(adapter, threadId, {});
      const result = await withTimeout(stopPromise, 'stopProviderTask');
      expect(result).toEqual({ outcome: 'stopped', taskId: CHILD_ID });

      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      );
      expect(interrupts).toHaveLength(2);
      expect((interrupts[1] as any).params).toEqual({
        threadId: record.codexThreadId,
        turnId: PARENT_TURN_ID,
      });
      expect(record.activeTurnId).toBeUndefined();
    });

    test('stopping a task no longer tracked as running is a normal race, not an error, and sends no RPC', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-no-active-task';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const linesBefore = processHandle.stdin.lines.length;
      const result = await adapter.stopProviderTask(threadId, 'not-a-child');
      expect(result).toEqual({
        outcome: 'no-active-task',
        taskId: 'not-a-child',
      });
      expect(processHandle.stdin.lines.slice(linesBefore)).toEqual([]);
    });

    test('a plain (parent) stop interrupts every live tracked child before the parent', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-cascade-stop';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_PARENT_STOP_CASCADES_CHILDREN,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      expect(record.activeTurnId).toBe(CASCADE_PARENT_TURN_ID);
      const linesBefore = processHandle.stdin.lines.length;

      const interruptPromise = adapter.interruptTurn(threadId);
      // Three interrupts, one at a time: child A, child B, the parent.
      await respondToLatestPendingRequest(adapter, threadId, {});
      await respondToLatestPendingRequest(adapter, threadId, {});
      await respondToLatestPendingRequest(adapter, threadId, {});
      const result = await withTimeout(interruptPromise, 'interruptTurn');
      expect(result).toEqual({
        outcome: 'cancelled',
        turnId: CASCADE_PARENT_TURN_ID,
      });

      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      ) as { params: { threadId: string; turnId: string } }[];
      expect(interrupts).toHaveLength(3);
      // Both children precede the parent; their relative order to each
      // other is not asserted (the capture's own client interrupted them
      // in a different order than registration).
      const childTargets = interrupts
        .slice(0, 2)
        .map((call) => call.params.threadId)
        .sort();
      expect(childTargets).toEqual(
        [CASCADE_CHILD_A_ID, CASCADE_CHILD_B_ID].sort(),
      );
      expect(interrupts[2].params).toEqual({
        threadId: record.codexThreadId,
        turnId: CASCADE_PARENT_TURN_ID,
      });
      expect(record.activeTurnId).toBeUndefined();
    });

    // #2486 review (HIGH): a hung child `turn/interrupt` must never re-hang
    // the parent step — the exact path this feature exists to unblock.
    test('a child interrupt RPC that never answers still produces the parent interrupt within the bound, and the call still resolves once the parent answers', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-hung-child-interrupt';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      const linesBefore = processHandle.stdin.lines.length;

      const stopPromise = adapter.stopProviderTask(threadId, CHILD_ID);
      // The child's own interrupt RPC is sent but deliberately NEVER
      // answered — simulating a hung app-server round-trip for that one
      // request.
      await flushIo();
      expect(
        interruptRpcCalls(processHandle.stdin.lines.slice(linesBefore)),
      ).toHaveLength(1);

      // Within the bound (never waiting on the hung RPC), the parent's
      // own turn/interrupt must still be sent.
      await waitFor(
        () =>
          interruptRpcCalls(processHandle!.stdin.lines.slice(linesBefore))
            .length >= 2,
      );
      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      ) as { params: { threadId: string; turnId: string } }[];
      expect(interrupts).toHaveLength(2);
      expect(interrupts[1].params).toEqual({
        threadId: record.codexThreadId,
        turnId: PARENT_TURN_ID,
      });

      // Answering the parent's RPC resolves the whole call — the still-
      // hung child RPC never blocked it.
      await respondToLatestPendingRequest(adapter, threadId, {});
      const result = await withTimeout(
        stopPromise,
        'stopProviderTask (hung child interrupt)',
      );
      expect(result).toEqual({ outcome: 'stopped', taskId: CHILD_ID });
    }, 15_000);

    // #2486 review (MEDIUM/HIGH): `record.activeTurnId` can change while the
    // cascade awaits real RPCs — a new turn starting must never be aborted
    // or have its own bookkeeping stamped by an interrupt that predates it.
    test('a new turn starting during the cascade is not aborted or stamped — the stale interrupt reports target-mismatch instead', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'thread-stale-cascade-target';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_CLIENT_INTERRUPT_UNBLOCKS_PARENT,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      expect(record.activeTurnId).toBe(PARENT_TURN_ID);
      const linesBefore = processHandle.stdin.lines.length;

      // A plain Stop starts the cascade — its ONE child's interrupt RPC is
      // sent but deliberately left unanswered for now.
      const interruptPromise = adapter.interruptTurn(threadId);
      await flushIo();

      // The parent settles while the child's interrupt is still in flight.
      // A successor can start before the old interrupt finishes unwinding.
      completeServerTurn(
        adapter,
        threadId,
        record.codexThreadId,
        PARENT_TURN_ID,
      );
      const sendTurnPromise = adapter.sendTurn({
        threadId,
        input: 'a second message, sent while Stop is still cascading',
      });
      await respondToLatestPendingRequest(adapter, threadId, {
        turn: { id: 'new-turn-id' },
      });
      await withTimeout(sendTurnPromise, 'sendTurn (during cascade)');
      expect(record.activeTurnId).toBe('new-turn-id');

      // NOW let the child's own (still-pending) interrupt resolve, which is
      // what finally lets the cascade — and interruptTurn's post-cascade
      // re-check — proceed.
      await respondToLatestPendingRequest(adapter, threadId, {});
      const result = await withTimeout(
        interruptPromise,
        'interruptTurn (stale target)',
      );
      expect(result).toEqual({
        outcome: 'target-mismatch',
        activeTurnId: 'new-turn-id',
      });

      // The new turn's own bookkeeping is untouched, and no parent
      // turn/interrupt was ever sent for the stale (old) turn.
      expect(record.activeTurnId).toBe('new-turn-id');
      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      );
      expect(interrupts).toHaveLength(1); // only the child's
      const events = await drainEvents(iterator);
      expect(
        events.some(
          (event) =>
            event.method === 'turn.aborted' && event.turnId === PARENT_TURN_ID,
        ),
      ).toBe(false);
    });

    // #2486 review (MEDIUM/HIGH): two concurrent per-child stops for
    // different children of the SAME parent must share one parent
    // interrupt, never send two.
    test('two concurrent per-child stops for different children of the same parent send exactly one parent interrupt', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-single-flight-parent-interrupt';

      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_PARENT_STOP_CASCADES_CHILDREN,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      expect(record.activeTurnId).toBe(CASCADE_PARENT_TURN_ID);
      const linesBefore = processHandle.stdin.lines.length;

      const stopA = adapter.stopProviderTask(threadId, CASCADE_CHILD_A_ID);
      const stopB = adapter.stopProviderTask(threadId, CASCADE_CHILD_B_ID);
      await flushIo();

      // Both children's own interrupt RPCs, answered together (before
      // either's continuation runs) so neither's parent step can race ahead
      // of the other's child RPC still being dispatched.
      const childPendingIds = [
        ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
      ];
      expect(childPendingIds).toHaveLength(2);
      for (const id of childPendingIds) {
        writeServerMessage(adapter, threadId, { id, result: {} });
      }
      await flushIo();

      // Single-flight: exactly ONE parent interrupt pending now, not two.
      const parentPendingIds = [
        ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
      ];
      expect(parentPendingIds).toHaveLength(1);
      writeServerMessage(adapter, threadId, {
        id: parentPendingIds[0],
        result: {},
      });
      await flushIo();

      const [resultA, resultB] = await Promise.all([
        withTimeout(stopA, 'stopProviderTask A'),
        withTimeout(stopB, 'stopProviderTask B'),
      ]);
      expect(resultA).toEqual({
        outcome: 'stopped',
        taskId: CASCADE_CHILD_A_ID,
      });
      expect(resultB).toEqual({
        outcome: 'stopped',
        taskId: CASCADE_CHILD_B_ID,
      });

      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      ) as { params: { threadId: string; turnId: string } }[];
      expect(interrupts).toHaveLength(3); // child A, child B, ONE parent
      const parentInterrupts = interrupts.filter(
        (call) => call.params.threadId === record.codexThreadId,
      );
      expect(parentInterrupts).toHaveLength(1);
      expect(parentInterrupts[0].params).toEqual({
        threadId: record.codexThreadId,
        turnId: CASCADE_PARENT_TURN_ID,
      });
      const childInterrupts = interrupts.filter(
        (call) => call.params.threadId !== record.codexThreadId,
      );
      expect(
        childInterrupts
          .map((call) => call.params)
          .sort((a, b) => a.threadId.localeCompare(b.threadId)),
      ).toEqual(
        [
          { threadId: CASCADE_CHILD_A_ID, turnId: CASCADE_CHILD_A_TURN_ID },
          { threadId: CASCADE_CHILD_B_ID, turnId: CASCADE_CHILD_B_TURN_ID },
        ].sort((a, b) => a.threadId.localeCompare(b.threadId)),
      );
    });

    test("a parent interrupt for a NEW turn never joins an earlier turn's in-flight interrupt (#2486 delta review)", async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-single-flight-keyed-by-turn';
      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_PARENT_STOP_CASCADES_CHILDREN,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      const linesBefore = processHandle.stdin.lines.length;

      // An interrupt for the current turn is still out when a NEW turn starts.
      const first = (adapter as any).requestCodexParentTurnInterrupt(
        record,
        threadId,
        CASCADE_PARENT_TURN_ID,
      );
      first.catch(() => undefined);
      await flushIo();
      record.activeTurnId = 'turn-started-while-the-first-interrupt-was-out';
      const second = (adapter as any).requestCodexParentTurnInterrupt(
        record,
        threadId,
        'turn-started-while-the-first-interrupt-was-out',
      );
      second.catch(() => undefined);
      await flushIo();

      const interrupts = interruptRpcCalls(
        processHandle.stdin.lines.slice(linesBefore),
      ) as { params: { threadId: string; turnId: string } }[];
      // Two RPCs, one per turn: the new turn is really interrupted, never
      // reported stopped by riding the earlier turn's flight.
      expect(interrupts.map((call) => call.params.turnId)).toEqual([
        CASCADE_PARENT_TURN_ID,
        'turn-started-while-the-first-interrupt-was-out',
      ]);
    });

    test('an interrupt that resolves after its turn ended AND a newer turn started publishes no second terminal (#2486 delta review)', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const threadId = 'thread-no-duplicate-terminal';
      await replayCodexCollabPrefix(
        adapter,
        threadId,
        CODEX_COLLAB_V1_PARENT_STOP_CASCADES_CHILDREN,
      );
      const record = (adapter as any).transport.requireSession(threadId);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const pending = (adapter as any).performCodexParentTurnInterrupt(
        record,
        threadId,
        CASCADE_PARENT_TURN_ID,
      );
      await flushIo();
      // The turn reached its own terminal while the interrupt RPC was out,
      // then a NEW turn started: `sendTurn` resets the per-turn scalar and
      // moves `activeTurnId`, exactly as codex-adapter.ts does on a send.
      markCodexTurnTerminal(record, CASCADE_PARENT_TURN_ID);
      record.terminalPublishedForTurnId = undefined;
      record.activeTurnId = 'turn-started-after-the-first-one-ended';
      const [rpcId] = [
        ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
      ];
      writeServerMessage(adapter, threadId, { id: rpcId, result: {} });
      await withTimeout(pending, 'performCodexParentTurnInterrupt');

      const events = await drainEvents(iterator);
      expect(
        events.filter(
          (event) =>
            event.method === 'turn.aborted' &&
            event.turnId === CASCADE_PARENT_TURN_ID,
        ),
      ).toHaveLength(0);
    });
  });

  test('sendTurn preserves typed displayInput and carries request identity through completion before the send promise settles', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-ambient',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ambient', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ambient', {
      id: '2',
      result: { thread: { id: 'codex-ambient' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-ambient',
      input: '[Timezone: Iceland]\nwhat time is it?',
      displayInput: 'what time is it?',
      invocationId: 'ambient-invocation',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ambient', {
      id: '3',
      result: { turn: { id: 'turn-ambient' } },
    });
    writeServerMessage(adapter, 'thread-ambient', {
      method: 'turn/completed',
      params: {
        threadId: 'codex-ambient',
        turn: { id: 'turn-ambient', status: 'completed' },
      },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');

    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turnStarted = await nextEvent(iterator, 'turn.started');
    // Transcript-facing event carries the typed text only.
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      prompt: 'what time is it?',
      invocationId: 'ambient-invocation',
    });
    expect(await nextEvent(iterator, 'turn.completed')).toMatchObject({
      turnId: 'turn-ambient',
      invocationId: 'ambient-invocation',
    });

    writeServerMessage(adapter, 'thread-ambient', {
      method: 'turn/completed',
      params: {
        threadId: 'codex-ambient',
        turn: { id: 'unowned-turn', status: 'completed' },
      },
    });
    expect(await nextEvent(iterator, 'turn.completed')).not.toHaveProperty(
      'invocationId',
    );

    // Model boundary: the JSON-RPC turn/start request carries the composed
    // model input.
    const turnStart = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'turn/start');
    expect(turnStart?.params?.input).toEqual([
      {
        type: 'text',
        text: '[Timezone: Iceland]\nwhat time is it?',
        text_elements: [],
      },
    ]);

    // Reused IDs, including a previously unowned observation, cannot confer
    // invocation identity on native terminal notifications.
    for (const [index, turnId] of ['turn-ambient', 'unowned-turn'].entries()) {
      const invocationId = `reused-invocation-${index}`;
      const send = adapter.sendTurn({
        threadId: 'thread-ambient',
        input: 'Next',
        invocationId,
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-ambient', {
        id: String(4 + index),
        result: { turn: { id: turnId } },
      });
      await withTimeout(send, 'reused sendTurn');
      const requestCount = processHandle.stdin.lines.length;
      const refusal = adapter
        .sendTurn({ threadId: 'thread-ambient', input: 'Overlapping send' })
        .catch((error: unknown) => error);
      await flushIo();
      expect(processHandle.stdin.lines).toHaveLength(requestCount);
      await expect(refusal).resolves.toMatchObject({
        name: 'SendTurnRefusedError',
        kind: 'busy',
      });
      writeServerMessage(adapter, 'thread-ambient', {
        method: 'turn/completed',
        params: {
          threadId: 'codex-ambient',
          turn: { id: turnId, status: 'completed' },
        },
      });
      expect(await nextEvent(iterator, 'turn.started')).toMatchObject({
        turnId,
        invocationId,
      });
      expect(await nextEvent(iterator, 'turn.completed')).not.toHaveProperty(
        'invocationId',
      );
    }

    await adapter.stopAll();
  });

  test('station#895 wave C (instructionsInFirstTurn): a first-turn-composed authored prompt reaches turn/start verbatim, and turn.started persists only the typed text', async () => {
    // Codex's `systemPrompt` cell stays `unsupported` (no version signal to
    // gate `developerInstructions` on); `instructionsInFirstTurn` is the
    // fallback the matrix claims instead, on the strength of exactly this
    // property — `codex-adapter.ts` always sends `text: input.input` on
    // `turn/start`, so whatever orchestration-service.ts's ambientContext
    // choke point composes into the session's first turn reaches the wire
    // unchanged, with no separate system-prompt-shaped path at all.
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-first-turn-prompt',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-first-turn-prompt', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-first-turn-prompt', {
      id: '2',
      result: { thread: { id: 'codex-first-turn' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-first-turn-prompt',
      input: 'Be terse.\nHello',
      displayInput: 'Hello',
      metadata: { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-first-turn-prompt', {
      id: '3',
      result: { turn: { id: 'turn-first-turn-prompt' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');

    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      prompt: 'Hello',
      // Independent review MEDIUM-1: the marker rides THIS turn's own
      // persisted metadata, so the delegate-seam disclosure can derive
      // 'delivered' from this turn's own record, not merely from having
      // started.
      metadata: expect.objectContaining({
        [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true,
      }),
    });

    const turnStart = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'turn/start');
    expect(turnStart?.params?.input).toEqual([
      {
        type: 'text',
        text: 'Be terse.\nHello',
        text_elements: [],
      },
    ]);

    await adapter.stopAll();
  });

  test('independent review MEDIUM-1: an ordinary codex turn (no composed-first-turn metadata) never carries the marker', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-ordinary-turn',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ordinary-turn', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ordinary-turn', {
      id: '2',
      result: { thread: { id: 'codex-ordinary' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-ordinary-turn',
      input: 'Hello',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-ordinary-turn', {
      id: '3',
      result: { turn: { id: 'turn-ordinary' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');

    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(
      (turnStarted.metadata as Record<string, unknown> | undefined)?.[
        FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY
      ],
    ).not.toBe(true);

    await adapter.stopAll();
  });

  test('maps validated image attachments to Codex app-server image inputs', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-attachments',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-attachments', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-attachments', {
      id: '2',
      result: { thread: { id: 'codex-attachments' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-attachments',
      input: 'Review this screenshot',
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          size: 3,
          dataUrl: 'data:image/png;base64,YWJj',
        },
      ],
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-attachments', {
      id: '3',
      result: { turn: { id: 'turn-attachments' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');

    const turnStart = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'turn/start');
    expect(turnStart?.params?.input).toEqual([
      {
        type: 'text',
        text: 'Review this screenshot',
        text_elements: [],
      },
      {
        type: 'image',
        url: 'data:image/png;base64,YWJj',
      },
    ]);

    await adapter.stopAll();
  });

  test.each(['thread/start', 'thread/resume'] as const)(
    'applies an Ultrafast tier on %s and changes speed independently of effort',
    async (method) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      try {
        const started = adapter.startSession({
          provider: 'codex',
          threadId: 'speed-tiers',
          cwd: '/tmp/project',
          modelOptions: {
            serviceTier: 'ultrafast',
            fastMode: true,
            effort: 'high',
          },
          ...(method === 'thread/resume'
            ? { resumeCursor: { codexThreadId: 'native-speed' } }
            : {}),
        });
        await flushIo();
        writeServerMessage(adapter, 'speed-tiers', {
          id: '1',
          result: { userAgent: 'test' },
        });
        await flushIo();
        const startRequest = processHandle.stdin.lines
          .map(parseLine)
          .find((line) => line.method === method);
        expect(startRequest.params.serviceTier).toBe('ultrafast');
        writeServerMessage(adapter, 'speed-tiers', {
          id: '2',
          result: { thread: { id: 'native-speed' } },
        });
        await withTimeout(started, 'speed start');

        const choices = [
          [{ serviceTier: 'priority', effort: 'high' }, 'priority'],
          [{ serviceTier: 'flex' }, 'flex'],
          [{ serviceTier: 'default', fastMode: true }, 'default'],
          [{ serviceTier: 'ultrafast' }, 'ultrafast'],
          [{ fastMode: true }, 'fast'],
          [{ fastMode: false }, undefined],
          [{}, undefined],
          [{ serviceTier: null }, null],
        ] as const;
        for (const [index, [modelOptions, expectedTier]] of choices.entries()) {
          const sent = adapter.sendTurn({
            threadId: 'speed-tiers',
            input: 'Continue',
            modelOptions,
          });
          await flushIo();
          const request = processHandle.stdin.lines
            .map(parseLine)
            .filter((line) => line.method === 'turn/start')
            .at(-1);
          expect(request.params.serviceTier).toBe(expectedTier);
          if ('effort' in modelOptions)
            expect(request.params.effort).toBe('high');
          writeServerMessage(adapter, 'speed-tiers', {
            id: request.id,
            result: { turn: { id: `speed-${index}` } },
          });
          await withTimeout(sent, 'speed turn');
          writeServerMessage(adapter, 'speed-tiers', {
            method: 'turn/completed',
            params: {
              threadId: 'native-speed',
              turn: { id: `speed-${index}`, status: 'completed', items: [] },
            },
          });
          await flushIo();
        }
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test('normalizes an empty effort override to the provider default', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-effort-reset',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-effort-reset', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-effort-reset', {
      id: '2',
      result: {
        thread: { id: 'codex-effort-reset' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-effort-reset',
      input: 'Use the provider default effort',
      modelOptions: { effort: '' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-effort-reset', {
      id: '3',
      result: { turn: { id: 'turn-effort-reset' } },
    });
    await withTimeout(sendTurnPromise, 'sendTurn');

    const turnStart = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'turn/start');
    expect(turnStart?.params?.effort).toBeNull();
    expect(mockProviderOpsAdd).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        operation: 'adapter-model-options',
        model_options: 'none',
      }),
    );

    await adapter.stopAll();
  });

  test('records option rejection only when a failed turn requested model options', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-option-telemetry',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-option-telemetry', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-option-telemetry', {
      id: '2',
      result: {
        thread: { id: 'codex-option-telemetry' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    mockProviderOpsAdd.mockClear();

    const optionFailure = adapter.sendTurn({
      threadId: 'thread-option-telemetry',
      input: 'fail with options',
      modelOptions: { effort: 'high' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-option-telemetry', {
      id: '3',
      error: { code: -32_000, message: 'synthetic failure' },
    });
    await expect(optionFailure).rejects.toThrow('synthetic failure');
    expect(mockProviderOpsAdd).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        operation: 'adapter-model-options',
        model_options: 'rejected',
      }),
    );

    mockProviderOpsAdd.mockClear();
    const ordinaryFailure = adapter.sendTurn({
      threadId: 'thread-option-telemetry',
      input: 'fail without options',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-option-telemetry', {
      id: '4',
      error: { code: -32_000, message: 'ordinary failure' },
    });
    await expect(ordinaryFailure).rejects.toThrow('ordinary failure');
    expect(mockProviderOpsAdd).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({ model_options: 'rejected' }),
    );

    await adapter.stopAll();
  });

  test('rejects document attachments before writing a Codex turn request', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-document-rejected',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-document-rejected', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-document-rejected', {
      id: '2',
      result: {
        thread: { id: 'codex-document-rejected' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    const turnRequestsBefore = processHandle.stdin.lines
      .map(parseLine)
      .filter((line) => line.method === 'turn/start').length;

    await expect(
      adapter.sendTurn({
        threadId: 'thread-document-rejected',
        input: 'Review this file',
        attachments: [
          {
            kind: 'file',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 5,
            dataUrl: 'data:text/plain;base64,aGVsbG8=',
          },
        ],
      }),
    ).rejects.toThrow('Codex cannot take non-image files');
    expect(
      processHandle.stdin.lines
        .map(parseLine)
        .filter((line) => line.method === 'turn/start'),
    ).toHaveLength(turnRequestsBefore);
    await adapter.stopAll();
  });

  test('resolves approval requests by writing JSON-RPC responses back to Codex', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-2',
      cwd: '/tmp/project',
    });
    await flushIo();

    writeServerMessage(adapter, 'thread-2', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-2', {
      id: '2',
      result: {
        thread: {
          id: 'codex-thread-2',
        },
        model: 'gpt-5-codex',
      },
    });

    await withTimeout(sessionPromise, 'startSession approval');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    writeServerMessage(adapter, 'thread-2', {
      id: 'approval-1',
      method: 'item/permissions/requestApproval',
      params: {
        threadId: 'codex-thread-2',
        turnId: 'turn-2',
        itemId: 'perm-1',
        reason: 'Needs network access',
        permissions: {
          network: { enabled: true },
          fileSystem: null,
        },
      },
    });

    await flushIo();
    const opened = await nextEvent(iterator, 'request.opened');
    expect(opened).toMatchObject({
      method: 'request.opened',
      requestType: 'permission',
      description: 'Needs network access',
    });

    await adapter.respondToRequest(
      'thread-2',
      opened.requestId,
      'acceptForSession',
    );

    const response = parseLine(
      processHandle.stdin.lines[processHandle.stdin.lines.length - 1],
    );
    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 'approval-1',
      result: {
        permissions: {
          network: { enabled: true },
          fileSystem: null,
        },
        scope: 'session',
      },
    });

    await flushIo();
    const resolved = await nextEvent(iterator, 'request.resolved');
    expect(resolved).toMatchObject({
      method: 'request.resolved',
      status: 'approved',
    });
  });

  test.each(['tool', 'all', 'delegated'] as const)(
    'session grant delivery for %s approvals',
    async (scope) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-session-grant',
        cwd: '/tmp/project',
        ...(scope === 'delegated'
          ? { metadata: { delegation: { denyApprovals: true } } }
          : {}),
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-session-grant', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-session-grant', {
        id: '2',
        result: { thread: { id: 'codex-session-grant' } },
      });
      await withTimeout(sessionPromise, 'startSession session grant');
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      writeServerMessage(adapter, 'thread-session-grant', {
        id: 'approval-1',
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'codex-session-grant',
          turnId: 'turn-1',
          itemId: 'cmd-1',
          command: 'git grep -n foo',
          reason: 'Search the tree',
        },
      });
      await flushIo();
      const opened = await nextEvent(iterator, 'request.opened');
      if (scope === 'delegated') {
        expect(opened.payload).not.toHaveProperty('sessionGrantAll');
        await adapter.stopAll();
        return;
      }
      expect(opened.payload).toHaveProperty('sessionGrantAll', true);
      await adapter.respondToRequest(
        'thread-session-grant',
        opened.requestId,
        'acceptForSession',
        scope === 'all' ? { sessionGrantScope: 'all' } : undefined,
      );
      await flushIo();
      expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
        requestId: opened.requestId,
        status: 'approved',
      });

      expect(processHandle.stdin.lines.map(parseLine)).toContainEqual({
        jsonrpc: '2.0',
        id: 'approval-1',
        result: { decision: scope === 'all' ? 'accept' : 'acceptForSession' },
      });
      const linesBefore = processHandle.stdin.lines.length;
      writeServerMessage(adapter, 'thread-session-grant', {
        id: 'approval-2',
        method:
          scope === 'all'
            ? 'item/fileChange/requestApproval'
            : 'item/commandExecution/requestApproval',
        params: {
          threadId: 'codex-session-grant',
          turnId: 'turn-1',
          itemId: 'cmd-2',
          command: 'git log --oneline -5',
          reason: 'Recent history',
        },
      });
      let autoResponse: any;
      for (let i = 0; i < 50 && autoResponse === undefined; i++) {
        await flushIo();
        const fresh = processHandle.stdin.lines
          .slice(linesBefore)
          .map(parseLine)
          .find((line) => line.id === 'approval-2');
        if (fresh) autoResponse = fresh;
      }
      expect(autoResponse).toMatchObject({
        id: 'approval-2',
        result: { decision: 'accept' },
      });
      if (scope === 'all') {
        writeServerMessage(adapter, 'thread-session-grant', {
          id: 'approval-form',
          method: 'mcpServer/elicitation/request',
          params: {
            serverName: 'forms',
            message: 'Enter a name',
            requestedSchema: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
            sessionGrantAll: true,
          },
        });
        const form = await nextEvent(iterator, 'request.opened');
        expect(form.payload).not.toHaveProperty('sessionGrantAll');
        await adapter.respondToRequest(
          'thread-session-grant',
          form.requestId,
          'decline',
        );

        const turn = adapter.sendTurn({
          threadId: 'thread-session-grant',
          input: 'Continue',
          modelOptions: { approvalMode: 'auto' },
        });
        await flushIo();
        writeServerMessage(adapter, 'thread-session-grant', {
          id: '3',
          result: { turn: { id: 'turn-mode-change' } },
        });
        await withTimeout(turn, 'sendTurn after mode change');
        writeServerMessage(adapter, 'thread-session-grant', {
          id: 'approval-after-mode-change',
          method: 'item/commandExecution/requestApproval',
          params: {
            threadId: 'codex-session-grant',
            turnId: 'turn-mode-change',
            itemId: 'cmd-3',
            command: 'pwd',
          },
        });
        let afterModeChange = await nextEvent(iterator, 'request.opened');
        while (afterModeChange.method !== 'request.opened') {
          afterModeChange = await nextEvent(iterator, 'request.opened');
        }
        await adapter.respondToRequest(
          'thread-session-grant',
          afterModeChange.requestId,
          'decline',
        );
        await adapter.stopAll();
        return;
      }
      const noPrompt = await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise<'TIMED_OUT'>((resolve) =>
          setTimeout(() => resolve('TIMED_OUT'), 150),
        ),
      ]);
      expect(noPrompt).toBe('TIMED_OUT');
      await adapter.stopAll();
    },
  );

  test.each([
    ['succeeds', false],
    ['rejects', true],
  ] as const)(
    '#2316: an interrupt whose RPC %s settles the open approval (cancel on the wire); a late answer is refused and grants nothing',
    async (_name, rpcRejects) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-interrupt-approval',
        cwd: '/tmp/project',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-interrupt-approval', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-interrupt-approval', {
        id: '2',
        result: { thread: { id: 'codex-interrupt-approval' } },
      });
      await withTimeout(sessionPromise, 'startSession');
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const sendTurnPromise = adapter.sendTurn({
        threadId: 'thread-interrupt-approval',
        input: 'do something',
      });
      writeServerMessage(adapter, 'thread-interrupt-approval', {
        id: '3',
        result: { turn: { id: 'turn-1' } },
      });
      await withTimeout(sendTurnPromise, 'sendTurn');
      await flushIo();
      writeServerMessage(adapter, 'thread-interrupt-approval', {
        id: 'approval-1',
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'codex-interrupt-approval',
          turnId: 'turn-1',
          itemId: 'cmd-1',
          command: 'rm -rf build',
        },
      });
      await flushIo();
      const until = async (method: string) => {
        for (let seen = 0; seen < 20; seen++) {
          const event = await nextEvent(iterator, method);
          if (event.method === method) return event as any;
        }
        throw new Error(`${method} never arrived`);
      };
      const opened = await until('request.opened');

      const record = (adapter as any).transport.requireSession(
        'thread-interrupt-approval',
      );
      const interruptPromise = adapter.interruptTurn(
        'thread-interrupt-approval',
        'turn-1',
      );
      await flushIo();
      const [interruptRpc] = [
        ...(record.pendingRpcRequests as Map<string, unknown>).keys(),
      ];
      writeServerMessage(
        adapter,
        'thread-interrupt-approval',
        rpcRejects
          ? { id: interruptRpc, error: { code: -32_000, message: 'busy' } }
          : { id: interruptRpc, result: {} },
      );
      if (rpcRejects) {
        await expect(
          withTimeout(interruptPromise, 'interruptTurn'),
        ).rejects.toThrow();
      } else {
        await withTimeout(interruptPromise, 'interruptTurn');
      }
      await flushIo();

      expect(
        processHandle.stdin.lines
          .map(parseLine)
          .find((line) => line.id === 'approval-1'),
      ).toMatchObject({ id: 'approval-1', result: { decision: 'cancel' } });
      const settledMethods: string[] = [];
      for (let seen = 0; seen < 20; seen++) {
        const event = await nextEventOrNull(iterator);
        if (!event) break;
        settledMethods.push(event.method);
        if (event.method === 'request.resolved') {
          expect(event).toMatchObject({
            requestId: opened.requestId,
            status: 'cancelled',
          });
        }
        if (event.method === 'turn.aborted') break;
      }
      expect(settledMethods).toContain('request.resolved');
      if (!rpcRejects) {
        // Settled BEFORE the turn reads aborted.
        expect(settledMethods.indexOf('request.resolved')).toBeLessThan(
          settledMethods.indexOf('turn.aborted'),
        );
      }
      await expect(
        adapter.respondToRequest(
          'thread-interrupt-approval',
          opened.requestId,
          'acceptForSession',
        ),
      ).rejects.toThrow('This Codex approval request is not open.');
      expect([...record.approvedTools]).toEqual([]);
      await adapter.stopAll();
    },
  );

  test('declines a data-required MCP elicitation on the wire and in the canonical event', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-elicitation-data',
      cwd: '/tmp/project',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-elicitation-data', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-elicitation-data', {
      id: '2',
      result: { thread: { id: 'codex-elicitation-data' } },
    });
    await withTimeout(sessionPromise, 'startSession elicitation data');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    writeServerMessage(adapter, 'thread-elicitation-data', {
      id: 'elicitation-data',
      method: 'mcpServer/elicitation/request',
      params: {
        serverName: 'test-server',
        requestedSchema: {
          type: 'object',
          properties: { reason: { type: 'string' } },
          required: ['reason'],
        },
      },
    });
    await flushIo();
    const opened = await nextEvent(iterator, 'request.opened');

    expect(opened.payload).toMatchObject({ approvalOnceUnavailable: true });

    await adapter.respondToRequest(
      'thread-elicitation-data',
      opened.requestId,
      'accept',
    );

    expect(parseLine(processHandle.stdin.lines.at(-1)!)).toMatchObject({
      id: 'elicitation-data',
      result: { action: 'decline' },
    });
    expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'denied',
    });
  });

  test('accepts an empty-schema MCP elicitation on the wire and in the canonical event', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-elicitation-empty',
      cwd: '/tmp/project',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-elicitation-empty', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-elicitation-empty', {
      id: '2',
      result: { thread: { id: 'codex-elicitation-empty' } },
    });
    await withTimeout(sessionPromise, 'startSession empty elicitation');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    writeServerMessage(adapter, 'thread-elicitation-empty', {
      id: 'elicitation-empty',
      method: 'mcpServer/elicitation/request',
      params: {
        serverName: 'test-server',
        requestedSchema: { type: 'object', properties: {} },
      },
    });
    await flushIo();
    const opened = await nextEvent(iterator, 'request.opened');

    await adapter.respondToRequest(
      'thread-elicitation-empty',
      opened.requestId,
      'accept',
    );

    expect(parseLine(processHandle.stdin.lines.at(-1)!)).toMatchObject({
      id: 'elicitation-empty',
      result: { action: 'accept' },
    });
    expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'approved',
    });
  });

  test('reports missing Codex prerequisites when CLI or login are unavailable', async () => {
    process.env.PATH = '/definitely-missing-codex';
    // archive#977: process.env.PATH alone is no longer the whole story --
    // findCliBinary now also falls back to the users login-shell PATH and
    // a handful of well-known install dirs, so a genuinely-missing-CLI
    // test needs the opt-out flag too, or a dev/user machine that happens
    // to have codex installed anywhere on those paths would make this
    // assertion flaky.
    process.env.STATION_DISABLE_LOGIN_PATH_RESOLVE = '1';
    const adapter = new CodexAdapter();

    await expect(adapter.getPrerequisites()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Codex CLI',
          status: 'missing',
        }),
        expect.objectContaining({
          name: 'Codex login',
          status: 'missing',
        }),
      ]),
    );
  });

  describe('the login probe runs under the connection env', () => {
    const makeTempDir = trackTempDirs();
    let globalHome: string;
    let probedEnvs: Array<Record<string, string> | undefined>;

    // Stands in for `codex login status`: it reports on whichever CODEX_HOME
    // it is launched with, exactly as the real CLI does. The global home is
    // an empty temp dir, so no credentials on this host can leak in.
    const runCommand = async (
      _command: string,
      args: string[],
      _signal?: AbortSignal,
      envOverlay?: Record<string, string>,
    ) => {
      if (args[0] === '--version') {
        return { stdout: 'codex-cli 0.0.0', stderr: '', code: 0 };
      }
      probedEnvs.push(envOverlay);
      const codexHome = envOverlay?.CODEX_HOME ?? globalHome;
      return existsSync(join(codexHome, 'auth.json'))
        ? { stdout: 'Logged in using ChatGPT', stderr: '', code: 0 }
        : { stdout: '', stderr: 'Not logged in', code: 1 };
    };

    const loginStatus = async (
      connectionEnv: Record<string, string> | undefined,
    ) => {
      const adapter = new CodexAdapter({
        findBinary: () => '/test/bin/codex',
        runCommand,
        getConnectionEnv: async () => connectionEnv,
      });
      const prerequisites = await adapter.getPrerequisites();
      return prerequisites.find((entry) => entry.id === 'codex-auth')?.status;
    };

    test('configHome (CODEX_HOME) is the account readiness reports on', async () => {
      const root = makeTempDir('station-codex-readiness-auth-');
      globalHome = join(root, 'global');
      mkdirSync(globalHome);
      const configHome = join(root, 'codex-proxy');
      mkdirSync(configHome);
      writeFileSync(
        join(configHome, 'auth.json'),
        JSON.stringify({ OPENAI_API_KEY: 'sk-proxy' }),
      );
      probedEnvs = [];

      await expect(
        loginStatus({
          CODEX_HOME: configHome,
          OPENAI_BASE_URL: 'http://127.0.0.1:8318',
        }),
      ).resolves.toBe('installed');
      expect(probedEnvs).toEqual([
        { CODEX_HOME: configHome, OPENAI_BASE_URL: 'http://127.0.0.1:8318' },
      ]);

      // Negative control: the same host without the connection env. The
      // probe must receive no overlay at all, so a regression that always
      // hands it one (even an empty one) is caught here.
      probedEnvs = [];
      await expect(loginStatus(undefined)).resolves.toBe('missing');
      expect(probedEnvs).toHaveLength(1);
      expect(probedEnvs[0]).toBeUndefined();
    });
  });

  test('lists models from Codex app-server model/list', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const listModelsPromise = adapter.listModels();
    await flushIo();

    processHandle!.stdout.write(
      `${JSON.stringify({
        id: '1',
        result: {
          userAgent: 'test',
          codexHome: '/tmp/.codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      })}\n`,
    );
    await flushIo();
    processHandle!.stdout.write(
      `${JSON.stringify({
        id: '2',
        result: {
          data: [
            {
              id: 'gpt-5.4',
              model: 'gpt-5.4',
              displayName: 'GPT-5.4',
              supportedReasoningEfforts: [
                { reasoningEffort: 'low', description: 'Fast' },
                { reasoningEffort: 'high', description: 'Thorough' },
              ],
              serviceTiers: [
                { id: 'standard', name: 'Standard', description: '' },
                { id: 'priority', name: 'Fast', description: '' },
                {
                  id: 'ultrafast',
                  name: 'Ultrafast',
                  description: 'Higher cost, lower latency.',
                },
              ],
              defaultServiceTier: 'ultrafast',
            },
          ],
          nextCursor: 'next-page',
        },
      })}\n`,
    );
    await flushIo();
    processHandle!.stdout.write(
      `${JSON.stringify({
        id: '3',
        result: {
          data: [
            {
              model: 'gpt-5.5',
              displayName: 'GPT-5.5',
              inputModalities: ['text'],
            },
            {
              model: 'legacy-speed',
              displayName: 'Legacy speed',
              additionalSpeedTiers: ['fast', 'ultrafast'],
              defaultServiceTier: 'ultrafast',
            },
          ],
          nextCursor: null,
        },
      })}\n`,
    );

    await expect(listModelsPromise).resolves.toEqual([
      {
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        originalId: 'gpt-5.4',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'high'],
          effortLabels: { low: 'Fast', high: 'Thorough' },
          supportsFastMode: true,
          fastModeLabel: 'Fast',
          serviceTiers: [
            { id: 'standard', name: 'Standard' },
            { id: 'priority', name: 'Fast' },
            {
              id: 'ultrafast',
              name: 'Ultrafast',
              description: 'Higher cost, lower latency.',
            },
          ],
          defaultServiceTier: 'ultrafast',
        },
      },
      {
        id: 'gpt-5.5',
        name: 'GPT-5.5',
        originalId: 'gpt-5.5',
        capabilities: { imageInput: false },
      },
      {
        id: 'legacy-speed',
        name: 'Legacy speed',
        originalId: 'legacy-speed',
        capabilities: {
          supportsFastMode: true,
          fastModeLabel: 'Fast',
          serviceTiers: [
            { id: 'default', name: 'Standard' },
            { id: 'fast', name: 'Fast' },
            {
              id: 'ultrafast',
              name: 'Ultrafast',
              description: 'Lower latency, higher cost.',
            },
          ],
          defaultServiceTier: 'ultrafast',
        },
      },
    ]);
    // #2482: selector validation skips the catalog read on this declaration,
    // which holds only while the catalog never rewrites an id.
    expect(adapter.metadata.modelCatalogIdentityMapped).toBe(true);

    const writtenMessages = processHandle.stdin.lines.map(parseLine);
    expect(writtenMessages.map((message) => message.method)).toEqual([
      'initialize',
      'initialized',
      'model/list',
      'model/list',
    ]);
    expect(writtenMessages[3].params.cursor).toBe('next-page');
  });

  test('cancels one caller without terminating shared model discovery', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const controller = new AbortController();

    const cancelled = adapter.listModels({ signal: controller.signal });
    const shared = adapter.listModels();
    await flushIo();
    controller.abort(new Error('catalog cancelled'));

    await expect(cancelled).rejects.toThrow('catalog cancelled');
    expect(processHandle.killed).toBe(false);
    processHandle.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({
        id: '2',
        result: { data: [{ model: 'gpt-a', displayName: 'GPT A' }] },
      })}\n`,
    );

    await expect(shared).resolves.toEqual([
      { id: 'gpt-a', name: 'GPT A', originalId: 'gpt-a' },
    ]);
    expect(processHandle.killed).toBe(true);
  });

  test('does not settle adapter stop until discovery process exit is confirmed', async () => {
    const deferredExit = new DeferredExitCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => deferredExit as any,
    });
    const models = adapter.listModels();
    const modelFailure = expect(models).rejects.toThrow(
      'stopped during model discovery',
    );
    await flushIo();
    const stopped = adapter.stopAll();
    let settled = false;
    void stopped.then(() => {
      settled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(deferredExit.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(settled).toBe(false);

    deferredExit.confirmExit();
    await expect(stopped).resolves.toBeUndefined();
    await modelFailure;
  });

  test('bounds each caller projection without requesting another page', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const models = adapter.listModels({ maxEntries: 1 });
    await flushIo();
    processHandle.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({
        id: '2',
        result: {
          data: [
            { model: 'gpt-a', displayName: 'GPT A' },
            { model: 'gpt-b', displayName: 'GPT B' },
          ],
        },
      })}\n`,
    );

    await expect(models).resolves.toEqual([
      { id: 'gpt-a', name: 'GPT A', originalId: 'gpt-a' },
    ]);
    expect(
      processHandle.stdin.lines
        .map(parseLine)
        .filter((item) => item.method === 'model/list'),
    ).toHaveLength(1);
  });

  test('marks a bounded model catalog incomplete when another page exists', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const catalog = (adapter as any).listModelCatalog({ maxEntries: 1 });
    await flushIo();
    processHandle.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({
        id: '2',
        result: {
          data: [{ model: 'gpt-a', displayName: 'GPT A' }],
          nextCursor: 'another-page',
        },
      })}\n`,
    );
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({
        id: '3',
        result: { data: [{ model: 'gpt-b', displayName: 'GPT B' }] },
      })}\n`,
    );

    await expect(catalog).resolves.toEqual({
      models: [{ id: 'gpt-a', name: 'GPT A', originalId: 'gpt-a' }],
      truncated: true,
    });
  });

  test('escalates cancellation until a SIGTERM-resistant child exits', async ({
    onTestFinished,
  }) => {
    let child: ChildProcessWithoutNullStreams | undefined;
    let announceReady!: () => void;
    let refuseReady!: (error: Error) => void;
    let announceClose!: () => void;
    const ready = new Promise<void>((resolve, reject) => {
      announceReady = resolve;
      refuseReady = reject;
    });
    const closed = new Promise<void>((resolve) => {
      announceClose = resolve;
    });
    const adapter = new CodexAdapter({
      processFactory: () => {
        child = spawn(
          process.execPath,
          [
            '-e',
            "process.on('SIGTERM',()=>{});process.stdin.resume();process.stdout.write('ready\\n')",
          ],
          { stdio: 'pipe', windowsHide: true },
        );
        child.stdout.once('data', () => announceReady());
        child.once('error', refuseReady);
        child.once('close', () => announceClose());
        return child;
      },
    });
    onTestFinished(async () => {
      if (
        child?.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      )
        child.kill('SIGKILL');
      if (child) await closed;
    });
    const controller = new AbortController();
    const models = adapter.listModels({ signal: controller.signal });
    // The factory is asynchronous: awaiting an unassigned `ready` skipped
    // startup altogether. Observe the child's actual readiness before aborting.
    await Promise.race([ready, models]);
    expect(child).toBeDefined();
    controller.abort(new Error('catalog cancelled'));
    await expect(models).rejects.toThrow('catalog cancelled');
    // taskkill acknowledges termination before Node delivers the close event.
    await closed;
    expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true);
  });

  // #774: a one-shot catalog whose child closes its stdin reader (any
  // dead/broken codex binary) must reject through the adapter's error door,
  // never crash the process on the unhandled stdin EPIPE that the next
  // write produces. The child answers `initialize` and the first
  // `model/list` page (whose result carries a nextCursor, so a page-2
  // request is guaranteed), then destroys its stdin BEFORE delivering the
  // page-1 response — the parent's page-2 write therefore lands on a
  // closed pipe (EPIPE) on Unix. Windows retains another inherited pipe
  // handle, so close the parent's writable stream before forwarding page 1;
  // page 2 then raises the real stream's write-after-end error instead.
  // The child stays alive so
  // the process 'exit' door never fires: the stdin door is the only
  // teardown path exercised.
  test('rejects a model catalog read whose app-server stdin closes mid-flight instead of crashing', async ({
    onTestFinished,
  }) => {
    let child: ChildProcessWithoutNullStreams | undefined;
    let announceClose!: () => void;
    const closed = new Promise<void>((resolve) => {
      announceClose = resolve;
    });
    const adapter = new CodexAdapter({
      processFactory: () => {
        child = spawn(process.execPath, ['-e', EPIPE_AFTER_FIRST_PAGE_CHILD], {
          stdio: 'pipe',
          windowsHide: true,
        });
        if (process.platform === 'win32') {
          const stdin = child.stdin;
          child.stdout.on('data', (chunk: Buffer) => {
            if (chunk.toString().includes('nextCursor')) stdin.end();
          });
        }
        child.once('close', () => announceClose());
        return child;
      },
    });
    onTestFinished(async () => {
      if (
        child?.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      )
        child.kill('SIGKILL');
      if (child) await closed;
    });
    await expect(adapter.listModels()).rejects.toThrow(
      'Codex app-server stdin write failed',
    );
  });

  test('rejects a non-advancing model pagination cursor', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const models = adapter.listModels();
    await flushIo();
    processHandle.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({ id: '2', result: { data: [], nextCursor: 'same' } })}\n`,
    );
    await flushIo();
    processHandle.stdout.write(
      `${JSON.stringify({ id: '3', result: { data: [], nextCursor: 'same' } })}\n`,
    );

    await expect(models).rejects.toThrow('did not advance');
    expect(processHandle.killed).toBe(true);
  });

  test('rejects a partial model catalog when pagination exceeds its page limit', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const models = adapter.listModels();
    await flushIo();
    processHandle.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);

    for (let page = 0; page < 32; page += 1) {
      await flushIo();
      processHandle.stdout.write(
        `${JSON.stringify({
          id: String(page + 2),
          result: { data: [], nextCursor: `page-${page + 2}` },
        })}\n`,
      );
    }

    await expect(models).rejects.toThrow('exceeded the page limit');
    expect(processHandle.killed).toBe(true);
  });

  test('rejects and kills model discovery before parsing an oversized response', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const models = adapter.listModels();
    await flushIo();

    processHandle.stdout.write('x'.repeat(2 * 1024 * 1024 + 1));

    await expect(models).rejects.toThrow('exceeded the response limit');
    expect(processHandle.killed).toBe(true);
  });

  test('degrades a missing Codex binary without an uncaught process error', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const models = adapter.listModels();
    // station#2072: discovery resolves the connection env (one microtask)
    // before the factory runs and the error listener attaches. A real
    // spawn failure is always asynchronous — node emits `error` on a later
    // tick than `spawn()` returns — so the flush preserves the production
    // ordering while keeping this pin's contract: the failure surfaces as
    // a typed rejection, never an uncaught `error` event.
    await flushIo();
    processHandle.emit('error', new Error('spawn codex ENOENT'));

    await expect(models).rejects.toThrow(
      'Codex app-server failed to start: spawn codex ENOENT',
    );
    expect(processHandle.listenerCount('error')).toBeGreaterThan(0);
  });

  test('publishes a warning for malformed JSON-RPC payloads', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-3',
      cwd: makeSessionWorkspace('codex-json-workspace-'),
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-3', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-3', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-3' },
      },
    });

    await withTimeout(sessionPromise, 'startSession malformed payload');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const transport = (adapter as any).transport;
    transport.handleStdoutLine(
      transport.requireSession('thread-3'),
      '{not json',
    );

    expect(await nextEvent(iterator, 'runtime.warning')).toMatchObject({
      method: 'runtime.warning',
      code: 'codex-json-parse',
    });
  });

  test('a sandbox helper startup refusal reaches delegation as safe actionable guidance', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({ processFactory: () => processHandle! });
    const events: any[] = [];
    const drain = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    const starting = adapter.startSession({
      provider: 'codex',
      threadId: 'sandbox-start-refusal',
      cwd: makeSessionWorkspace('sandbox-start-refusal-'),
    });
    const failed = starting.catch((error: unknown) => error);
    await flushIo();
    writeServerMessage(adapter, 'sandbox-start-refusal', {
      id: '1',
      result: {},
    });
    await flushIo();
    writeServerMessage(adapter, 'sandbox-start-refusal', {
      id: '2',
      error: {
        code: -32603,
        message:
          'failed to load AGENTS.md: fs sandbox helper: bwrap: No permissions to create namespace /private/secret-proof',
      },
    });
    const failure = await failed;
    expect(failure).toMatchObject({ code: 'sandbox_unavailable' });
    expect(String(failure)).not.toContain('secret-proof');
    await adapter.stopAll();
    await drain;
    const terminal = events
      .filter((event) => event.method === 'runtime.error')
      .at(-1);
    expect(terminal).toMatchObject({
      code: 'sandbox_unavailable',
      kind: 'permission_denied',
      retryable: false,
    });
    // Announced and ended around the cause, never a cause alone.
    expect(events.map((event) => [event.method, event.reason ?? null])).toEqual(
      [
        ['session.started', null],
        ['runtime.error', null],
        ['session.exited', 'start-refused'],
      ],
    );
    const snapshot = snapshotFor({
      target: {
        apiBase: 'http://current.invalid',
        environmentId: 'current',
        environmentName: 'Current',
        kind: 'current',
      },
      metadata: {
        taskId: 'sandbox-start-refusal',
        conversationId: 'sandbox-start-refusal',
        targetKind: 'agent',
        targetId: 'codex',
      },
      detail: {
        session: {
          threadId: 'sandbox-start-refusal',
          status: 'error',
          lifecycleState: 'failed',
          terminalAttribution: { kind: 'runtime_error' },
        },
        events,
      },
    });
    expect(snapshot.status).toBe('failed');
    const reason = snapshot.reason;
    expect(reason).toMatchObject({
      code: 'sandbox_unavailable',
      detail: expect.stringMatching(/host.*sandbox/i),
    });
    const projected = projectDelegatedTaskEvent(1, terminal);
    expect(projected.text).toBe(reason?.detail);
    expect(
      JSON.stringify({ failure, terminal, reason, projected }),
    ).not.toContain('secret-proof');
  });

  test('retains a failed-start session until process exit is confirmed', async () => {
    const deferredExit = new DeferredExitCodexProcess();
    processHandle = deferredExit;
    const adapter = new CodexAdapter({
      processFactory: () => deferredExit,
    });
    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-failed-start',
      cwd: makeSessionWorkspace('codex-failed-start-workspace-'),
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-failed-start', {
      id: '1',
      result: {},
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-failed-start', {
      id: '2',
      result: {},
    });

    await expect(sessionPromise).rejects.toThrow(
      'process termination was not confirmed',
    );
    await expect(adapter.hasSession('thread-failed-start')).resolves.toBe(true);

    deferredExit.confirmExit();
    await expect(adapter.hasSession('thread-failed-start')).resolves.toBe(true);
    await vi.waitFor(async () =>
      expect(adapter.hasSession('thread-failed-start')).resolves.toBe(false),
    );
  });

  test('stopSession rejects a pending sendTurn RPC promise and emits a single session.exited', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-stop-rpc',
      cwd: '/tmp/project',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-stop-rpc', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-stop-rpc', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-stop-rpc' },
      },
    });
    await withTimeout(sessionPromise, 'startSession stop-rpc');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    // sendTurn issues a turn/start JSON-RPC request that never gets a
    // response — this is the pendingRpcRequests entry that must not hang.
    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-stop-rpc',
      input: 'Inspect the repo',
    });

    await adapter.stopSession('thread-stop-rpc');

    // The sendTurn awaiter must settle (reject), not hang forever.
    await expect(
      withTimeout(sendTurnPromise, 'sendTurn after stop'),
    ).rejects.toThrow(/codex session stopped/i);

    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited).toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-stop-rpc',
      reason: 'stopped',
    });

    // The process 'exit' handler (kill() emits it synchronously in the
    // fake process) must not re-fire settle-and-publish logic and produce
    // a second session.exited.
    await expect(
      Promise.race([
        iterator.next(),
        new Promise((resolve) =>
          setTimeout(() => resolve({ value: undefined, done: false }), 50),
        ),
      ]),
    ).resolves.toMatchObject({ value: undefined });

    await expect(adapter.hasSession('thread-stop-rpc')).resolves.toBe(false);
  });

  test('stopSession settles a pending approval request with request.resolved before session.exited', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-stop-approval',
      cwd: '/tmp/project',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-stop-approval', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-stop-approval', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-stop-approval' },
      },
    });
    await withTimeout(sessionPromise, 'startSession stop-approval');
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    writeServerMessage(adapter, 'thread-stop-approval', {
      id: 'approval-stop-1',
      method: 'item/permissions/requestApproval',
      params: {
        threadId: 'codex-thread-stop-approval',
        turnId: 'turn-1',
        itemId: 'perm-1',
        reason: 'Needs network access',
        permissions: {
          network: { enabled: true },
          fileSystem: null,
        },
      },
    });
    await flushIo();

    const opened = await nextEvent(iterator, 'request.opened');
    expect(opened.method).toBe('request.opened');

    await adapter.stopSession('thread-stop-approval');

    const resolved = await nextEvent(iterator, 'request.resolved');
    expect(resolved).toMatchObject({
      method: 'request.resolved',
      requestId: opened.requestId,
      status: 'cancelled',
    });

    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited).toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-stop-approval',
      reason: 'stopped',
    });

    // A stale respondToRequest call after stop must not resurrect the
    // session or the (already-cleared) approval.
    await expect(
      adapter.respondToRequest(
        'thread-stop-approval',
        opened.requestId,
        'accept',
      ),
    ).rejects.toThrow(/codex session not found/i);
  });

  test.each([
    {
      door: 'process exit',
      tearDown: (handle: FakeCodexProcess) => handle.emit('exit', 1, null),
      // Not asserted: this fixture's reap re-emits `exit` with code 0.
      reason: undefined,
    },
    {
      door: 'process error',
      tearDown: (handle: FakeCodexProcess) =>
        handle.emit('error', new Error('kill EPERM')),
      reason: 'process-error',
    },
    {
      door: 'stdin error',
      tearDown: (handle: FakeCodexProcess) =>
        handle.stdin.emit('error', new Error('write EPIPE')),
      reason: 'process-error',
    },
  ])(
    'unexpected teardown ($door) settles a pending approval with request.resolved before session.exited (#776)',
    async ({ tearDown, reason }) => {
      const handle = new FakeCodexProcess();
      processHandle = handle;
      const adapter = new CodexAdapter({
        processFactory: () => handle,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'thread-teardown-approval';

      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: '/tmp/project',
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: {
          userAgent: 'test',
          codexHome: '/tmp/.codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: { thread: { id: 'codex-thread-teardown-approval' } },
      });
      await withTimeout(sessionPromise, 'startSession teardown-approval');
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      writeServerMessage(adapter, threadId, {
        id: 'approval-teardown-1',
        method: 'item/permissions/requestApproval',
        params: {
          threadId: 'codex-thread-teardown-approval',
          turnId: 'turn-1',
          itemId: 'perm-1',
          reason: 'Needs network access',
          permissions: { network: { enabled: true }, fileSystem: null },
        },
      });
      await flushIo();
      const opened = await nextEvent(iterator, 'request.opened');
      expect(opened.method).toBe('request.opened');

      tearDown(handle);

      const seen: any[] = [];
      for (;;) {
        const event = await nextEvent(iterator, `teardown events (${reason})`);
        seen.push(event);
        if (event.method === 'session.exited') break;
      }
      const methods = seen.map((event) => event.method);
      const resolvedIndex = methods.indexOf('request.resolved');
      expect(resolvedIndex).toBeGreaterThanOrEqual(0);
      expect(resolvedIndex).toBeLessThan(methods.indexOf('session.exited'));
      expect(seen[resolvedIndex]).toMatchObject({
        requestId: opened.requestId,
        status: 'cancelled',
      });
      expect(seen.at(-1)).toMatchObject({
        sessionId: threadId,
        ...(reason ? { reason } : {}),
      });
      // Exactly one settle for the request.
      expect(methods.filter((method) => method === 'request.resolved')).toEqual(
        ['request.resolved'],
      );
    },
  );

  test('stopAll rejects pending RPC promises and settles pending approvals across sessions', async () => {
    const processA = new FakeCodexProcess();
    const processB = new FakeCodexProcess();
    const handles = [processA, processB];
    let handleIndex = 0;
    const adapter = new CodexAdapter({
      processFactory: () => handles[handleIndex++]!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    async function startAndConfigure(
      threadId: string,
      codexThreadId: string,
    ): Promise<void> {
      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: '/tmp/project',
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: {
          userAgent: 'test',
          codexHome: '/tmp/.codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: {
          thread: { id: codexThreadId },
        },
      });
      await withTimeout(sessionPromise, `startSession ${threadId}`);
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
    }

    await startAndConfigure('thread-stopall-a', 'codex-thread-stopall-a');
    await startAndConfigure('thread-stopall-b', 'codex-thread-stopall-b');

    const sendTurnPromise = adapter.sendTurn({
      threadId: 'thread-stopall-a',
      input: 'Inspect the repo',
    });

    writeServerMessage(adapter, 'thread-stopall-b', {
      id: 'approval-stopall-1',
      method: 'item/permissions/requestApproval',
      params: {
        threadId: 'codex-thread-stopall-b',
        turnId: 'turn-1',
        itemId: 'perm-1',
        reason: 'Needs network access',
        permissions: { network: { enabled: true }, fileSystem: null },
      },
    });
    await flushIo();
    const opened = await nextEvent(iterator, 'request.opened');

    await adapter.stopAll();

    await expect(
      withTimeout(sendTurnPromise, 'sendTurn after stopAll'),
    ).rejects.toThrow(/codex session stopped/i);

    // stopAll settles both sessions; thread-stopall-a has no pending
    // approval so it publishes session.exited immediately, while
    // thread-stopall-b's request.resolved precedes its own session.exited.
    // Collect the remaining events and assert the approval settled.
    const remaining = [
      await nextEvent(iterator, 'stopAll event 1'),
      await nextEvent(iterator, 'stopAll event 2'),
      await nextEvent(iterator, 'stopAll event 3'),
    ];
    const resolved = remaining.find(
      (event) => event.method === 'request.resolved',
    );
    expect(resolved).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
    });
    expect(
      remaining.filter((event) => event.method === 'session.exited'),
    ).toHaveLength(2);

    await expect(adapter.listSessions()).resolves.toEqual([]);
  });

  test('rejects approval responses for unknown requests', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-4',
      cwd: makeSessionWorkspace('codex-approval-workspace-'),
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-4', {
      id: '1',
      result: {
        userAgent: 'test',
        codexHome: '/tmp/.codex',
        platformFamily: 'unix',
        platformOs: 'linux',
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-4', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-4' },
      },
    });
    await withTimeout(sessionPromise, 'startSession unknown approval');

    await expect(
      adapter.respondToRequest('thread-4', 'missing-request', 'accept'),
    ).rejects.toThrow('This Codex approval request is not open.');
  });

  test('an unbound Codex session starts and sends turns in its private workspace, reused after restart', async () => {
    const stationHome = makeSessionWorkspace('codex-managed-home-');
    const defaultHome = makeSessionWorkspace('codex-default-home-');
    const input = {
      provider: 'codex',
      threadId: 'unbound-private-workspace',
      cwd: defaultHome,
      cwdDefaulted: true,
      metadata: { connectionId: 'codex-connection' },
    } as const;
    const starts: string[] = [];
    for (let restart = 0; restart < 2; restart += 1) {
      processHandle = new FakeCodexProcess();
      const child = processHandle;
      const write = child.stdin._write.bind(child.stdin);
      child.stdin._write = (chunk, encoding, callback) => {
        write(chunk, encoding, callback);
        const request = parseLine(chunk.toString());
        if (!request.id) return;
        const result =
          request.method === 'thread/start' ||
          request.method === 'thread/resume'
            ? { thread: { id: 'native-private' } }
            : request.method === 'turn/start'
              ? { turn: { id: 'private-turn' } }
              : {};
        queueMicrotask(() =>
          child.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`),
        );
      };
      const adapter = new CodexAdapter({
        processFactory: () => child,
        managedWorkspaceHomeDir: stationHome,
      });
      const session = await adapter.startSession({
        ...input,
        ...(restart
          ? { resumeCursor: { codexThreadId: 'native-private' } }
          : {}),
      });
      const start = child.stdin.lines
        .map(parseLine)
        .find(
          (line) =>
            line.method === (restart ? 'thread/resume' : 'thread/start'),
        );
      expect(start.params.cwd).not.toBe(defaultHome);
      expect(start.params.cwd).toContain(
        join('runtime', 'codex-workspaces', 'session'),
      );
      expect(existsSync(start.params.cwd)).toBe(true);
      expect(session.cwd).toBe(start.params.cwd);
      const summary = buildOrchestrationSessionSummary({
        persisted: session,
        events: [],
        answerability: {
          threadAttachment: 'detached',
          providerRegistered: true,
          observedBy: 'test',
          observedAt: session.updatedAt,
        },
      });
      expect(summary.cwdManagedWorkspace).toBe(true);
      starts.push(start.params.cwd);
      await adapter.sendTurn({
        threadId: input.threadId,
        input: 'Check CPU usage',
      });
      const turn = child.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'turn/start');
      expect(turn.params.threadId).toBe('native-private');
      expect(turn.params).not.toHaveProperty('cwd');
      expect((await adapter.listSessions())[0]?.cwd).toBe(start.params.cwd);
      child.emit('exit', 0);
    }
    expect(starts[1]).toBe(starts[0]);
  });

  test.each([
    {
      name: 'explicit directory',
      cwdDefaulted: false,
      confinement: 'workspace' as const,
    },
    {
      name: 'operator session',
      cwdDefaulted: true,
      confinement: 'host' as const,
    },
  ])(
    'keeps the $name instead of preparing an unbound workspace',
    async ({ cwdDefaulted, confinement }) => {
      processHandle = new FakeCodexProcess();
      const cwd = makeSessionWorkspace('codex-explicit-folder-');
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const started = adapter.startSession({
        provider: 'codex',
        threadId: 'keep-cwd',
        cwd,
        cwdDefaulted,
        confinement,
      });
      await vi.waitFor(() =>
        expect(
          processHandle!.stdin.lines
            .map(parseLine)
            .some((line) => line.method === 'initialize'),
        ).toBe(true),
      );
      writeServerMessage(adapter, 'keep-cwd', { id: '1', result: {} });
      await vi.waitFor(() =>
        expect(
          processHandle!.stdin.lines
            .map(parseLine)
            .some((line) => line.method === 'thread/start'),
        ).toBe(true),
      );
      const start = processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'thread/start');
      expect(start.params.cwd).toBe(cwd);
      writeServerMessage(adapter, 'keep-cwd', {
        id: '2',
        result: {
          thread: { id: 'native-keep-cwd' },
          sandbox: {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
          activePermissionProfile: { id: 'station-workspace' },
        },
      });
      await started;
    },
  );

  test.each([false, true])(
    'a no-project chat keeps its scratch folder instead of preparing a second private workspace (Station home alias=%s, #4389, #4448, #4478)',
    async (alias) => {
      const actualHome = makeSessionWorkspace('codex-scratch-home-');
      const stationHome = alias
        ? join(makeSessionWorkspace('codex-scratch-alias-'), 'station-home')
        : actualHome;
      if (alias) {
        symlinkSync(
          actualHome,
          stationHome,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        expect(realpathSync(stationHome)).not.toBe(stationHome);
      }
      const scratch = await prepareNoProjectChatScratch(
        'scratch-conversation',
        stationHome,
      );
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
        managedWorkspaceHomeDir: stationHome,
      });
      const started = adapter.startSession({
        provider: 'codex',
        threadId: 'keep-scratch',
        cwd: scratch,
        cwdDefaulted: true,
      });
      await vi.waitFor(() =>
        expect(
          processHandle!.stdin.lines
            .map(parseLine)
            .some((line) => line.method === 'initialize'),
        ).toBe(true),
      );
      writeServerMessage(adapter, 'keep-scratch', { id: '1', result: {} });
      await vi.waitFor(() =>
        expect(
          processHandle!.stdin.lines
            .map(parseLine)
            .some((line) => line.method === 'thread/start'),
        ).toBe(true),
      );
      const start = processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'thread/start');
      expect(start.params.cwd).toBe(scratch);
      expect(existsSync(join(stationHome, 'runtime', 'codex-workspaces'))).toBe(
        false,
      );
      writeServerMessage(adapter, 'keep-scratch', {
        id: '2',
        result: {
          thread: { id: 'native-keep-scratch' },
          sandbox: {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
          activePermissionProfile: { id: 'station-workspace' },
        },
      });
      const session = await started;
      expect(session.cwd).toBe(scratch);
    },
  );

  test('a private workspace preparation failure refuses the session before spawning', async () => {
    const stationHome = makeSessionWorkspace('codex-workspace-failure-');
    // On Windows the chat workspace root lives in the user profile, which
    // os.homedir() reads from USERPROFILE: point it at a disposable folder
    // so nothing is written to the real profile. Elsewhere the root is the
    // Station home and this changes nothing.
    vi.stubEnv('USERPROFILE', makeSessionWorkspace('codex-workspace-profile-'));
    try {
      // Obstruct the runtime folder where production prepares it.
      const root = stationChatWorkspaceRoot(stationHome);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'runtime'), 'not a directory');
      const spawn = vi.fn(() => new FakeCodexProcess());
      const adapter = new CodexAdapter({
        processFactory: spawn,
        managedWorkspaceHomeDir: stationHome,
      });
      await expect(
        adapter.startSession({
          provider: 'codex',
          threadId: 'cannot-prepare',
          cwd: stationHome,
          cwdDefaulted: true,
        }),
      ).rejects.toThrow();
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('the default orchestration set is held to its list on the thread without reading Codex configuration', async () => {
    processHandle = new FakeCodexProcess();
    const tools = ['read_conversation', 'delegate_task'];
    // As the runtime's mint does: the credential says which tools it serves.
    const mint = vi.fn(() => ({
      url: 'http://127.0.0.1:47999/mcp/station-control',
      token: 'fixture-default-set',
      allowedTools: tools,
    }));
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
      mintStationControlMcpAuth: mint,
    });
    const started = adapter.startSession({
      provider: 'codex',
      threadId: 'default-set',
      cwd: '/tmp/project',
      agent: {
        slug: 'codex',
        toolServerMode: 'add',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: 'node',
            args: [builtinStationControlServerPath()],
            stationDefault: true,
            allowedTools: tools,
            toolNames: [...tools, 'create_agent'],
          },
        ],
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'default-set', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    const lines = () => processHandle!.stdin.lines.map(parseLine);
    // The credential is asked for with the list, so the server Codex
    // connects to registers only those tools.
    expect(mint).toHaveBeenCalledWith('default-set', undefined, tools);
    // Nothing is read from Codex: a Codex that cannot answer still starts.
    expect(lines().some((line) => line.method === 'config/read')).toBe(false);
    const request = lines().find((line) => line.method === 'thread/start');
    expect(request.params.config).toMatchObject({
      'mcp_servers.station-control.enabled': true,
      'mcp_servers.station-control.disabled_tools': [],
      'mcp_servers.station-control.enabled_tools': tools,
    });
    writeServerMessage(adapter, 'default-set', {
      id: '2',
      result: { thread: { id: 'native-default-set' } },
    });
    await withTimeout(started, 'default-set');
  });

  // The runtime's own mint (`station-runtime.ts` wires exactly this export)
  // says which tools its credential serves, so the default set is delivered
  // on it. A stand-in mint cannot show that.
  test("the runtime's real Codex mint confirms the list, and the default set is delivered on it", async () => {
    processHandle = new FakeCodexProcess();
    const tools = ['read_conversation', 'delegate_task'];
    const revoke = vi.fn();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
      mintStationControlMcpAuth: (
        threadId,
        tenantExecutionContext,
        allowedTools,
      ) =>
        mintCodexStationMcpHeaderAuth({
          port: 47999,
          sessionId: threadId,
          conversationId: threadId,
          serverId: 'station-control',
          tenantExecutionContext,
          allowedTools,
        }),
      revokeStationControlMcpAuth: revoke,
    });
    const started = adapter.startSession({
      provider: 'codex',
      threadId: 'default-set-real-mint',
      cwd: '/tmp/project',
      agent: {
        slug: 'codex',
        toolServerMode: 'add',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: 'node',
            args: [builtinStationControlServerPath()],
            stationDefault: true,
            allowedTools: tools,
            toolNames: [...tools, 'create_agent'],
          },
        ],
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'default-set-real-mint', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    const request = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'thread/start');
    expect(request.params.config).toMatchObject({
      'mcp_servers.station-control.enabled': true,
      'mcp_servers.station-control.enabled_tools': tools,
    });
    expect(revoke).not.toHaveBeenCalled();
    writeServerMessage(adapter, 'default-set-real-mint', {
      id: '2',
      result: { thread: { id: 'native-default-set-real-mint' } },
    });
    await withTimeout(started, 'default-set-real-mint');
    revokeStationControlMcpToken('default-set-real-mint');
  });

  // #6067 (review missing test 13): Codex's own `enabled_tools` filter is the
  // second bound. A credential that does not say it serves exactly the list
  // (an older or mis-wired mint) is revoked, and nothing is delivered.
  test.each([
    ['says nothing about its tools', undefined],
    [
      'serves more than the list',
      ['read_conversation', 'delegate_task', 'create_agent'],
    ],
    ['serves a different list', ['read_conversation', 'create_agent']],
  ] as const)(
    'the default orchestration set is not delivered on a credential that %s',
    async (_label, served) => {
      processHandle = new FakeCodexProcess();
      const tools = ['read_conversation', 'delegate_task'];
      const revoke = vi.fn();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
        mintStationControlMcpAuth: () =>
          ({
            url: 'http://127.0.0.1:47999/mcp/station-control',
            token: 'fixture-unbounded',
            ...(served ? { allowedTools: served } : {}),
          }) as never,
        revokeStationControlMcpAuth: revoke,
      });
      const started = adapter.startSession({
        provider: 'codex',
        threadId: 'default-set-unconfirmed',
        cwd: '/tmp/project',
        agent: {
          slug: 'codex',
          toolServerMode: 'add',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
              stationDefault: true,
              allowedTools: tools,
              toolNames: [...tools, 'create_agent'],
            },
          ],
        },
      });
      await flushIo();
      writeServerMessage(adapter, 'default-set-unconfirmed', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      const request = processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'thread/start');
      expect(request).toBeDefined();
      // No station-control server, and so no token, reaches the thread.
      expect(JSON.stringify(request.params)).not.toContain('fixture-unbounded');
      expect(
        Object.keys(request.params.config ?? {}).filter((key) =>
          key.startsWith('mcp_servers.station-control.'),
        ),
      ).toEqual([]);
      expect(revoke).toHaveBeenCalledWith('default-set-unconfirmed');
      writeServerMessage(adapter, 'default-set-unconfirmed', {
        id: '2',
        result: { thread: { id: 'native-default-set-unconfirmed' } },
      });
      await withTimeout(started, 'default-set-unconfirmed');
    },
  );

  test('replacement MCP selection disables inherited servers on the thread without writing harness configuration', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({ processFactory: () => processHandle! });
    const started = adapter.startSession({
      provider: 'codex',
      threadId: 'replace-tools',
      cwd: '/tmp/project',
      agent: {
        slug: 'helper',
        toolServerMode: 'replace',
        toolServers: [
          {
            id: 'chosen',
            transport: 'stdio',
            command: process.execPath,
          },
        ],
      },
    });
    await flushIo();
    writeServerMessage(adapter, 'replace-tools', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    expect(
      processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'config/read')?.params,
    ).toEqual({ cwd: '/tmp/project', includeLayers: false });
    writeServerMessage(adapter, 'replace-tools', {
      id: '2',
      result: { config: { mcp_servers: { inherited: {}, chosen: {} } } },
    });
    await flushIo();
    const request = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'thread/start');
    expect(request.params.config).toEqual({
      'mcp_servers.inherited.enabled': false,
      'mcp_servers.chosen.enabled': true,
      'mcp_servers.chosen.disabled_tools': [],
    });
    writeServerMessage(adapter, 'replace-tools', {
      id: '3',
      result: { thread: { id: 'native-replace-tools' } },
    });
    await withTimeout(started, 'replace-tools');
    expect(
      processHandle.stdin.lines
        .map(parseLine)
        .some((line) => /write/i.test(line.method)),
    ).toBe(false);
  });

  test('maps a session-level approvalMode to Codex approvalPolicy/sandbox on thread/start, and re-resolves it fresh on each turn/start (#727)', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-approval',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      modelOptions: { approvalMode: 'ask' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-approval', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-approval', {
      id: '2',
      result: { thread: { id: 'codex-thread-approval' }, model: 'gpt-5-codex' },
    });
    await withTimeout(sessionPromise, 'startSession approvalMode');
    await flushIo();

    const threadStart = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'thread/start');
    expect(threadStart.params).toMatchObject({ approvalPolicy: 'untrusted' });
    // #3800: outside a host session workspace-write is the permission
    // profile the spawn selects; a mode would replace it.
    expect(threadStart.params).not.toHaveProperty('sandbox');

    // First turn carries no override — omit knobs so the thread keeps the
    // engine/session policy rather than resetting to Station's old Never
    // default (station#1950).
    const firstTurnPromise = adapter.sendTurn({
      threadId: 'thread-approval',
      input: 'first turn',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-approval', {
      id: '3',
      result: { turn: { id: 'turn-approval-1' } },
    });
    await withTimeout(firstTurnPromise, 'sendTurn 1');
    completeServerTurn(
      adapter,
      'thread-approval',
      'codex-thread-approval',
      'turn-approval-1',
    );
    await flushIo();

    // Second turn carries an explicit override — the override reaches the
    // adapter's native knob starting with this next turn.
    const secondTurnPromise = adapter.sendTurn({
      threadId: 'thread-approval',
      input: 'second turn',
      modelOptions: { approvalMode: 'auto' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-approval', {
      id: '4',
      result: { turn: { id: 'turn-approval-2' } },
    });
    await withTimeout(secondTurnPromise, 'sendTurn 2');
    await flushIo();

    const turnStartCalls = processHandle.stdin.lines
      .map(parseLine)
      .filter((line) => line.method === 'turn/start');
    expect(turnStartCalls).toHaveLength(2);
    expect(turnStartCalls[0].params).not.toHaveProperty('approvalPolicy');
    expect(turnStartCalls[0].params).not.toHaveProperty('sandbox');
    expect(turnStartCalls[0].params).not.toHaveProperty('sandboxPolicy');
    expect(turnStartCalls[1].params).toMatchObject({
      approvalPolicy: 'on-request',
    });
    // #2559: turn/start takes no sandbox mode string, and Ask and Auto share
    // the thread's workspace-write sandbox, so no sandboxPolicy is sent.
    expect(turnStartCalls[1].params).not.toHaveProperty('sandbox');
    expect(turnStartCalls[1].params).not.toHaveProperty('sandboxPolicy');

    await adapter.stopAll();
  });

  test.each([
    { policy: undefined, sandbox: undefined, expected: 'connection-default' },
    { policy: 'untrusted', sandbox: 'workspaceWrite', expected: 'ask' },
    { policy: 'on-request', sandbox: 'workspaceWrite', expected: 'auto' },
    { policy: 'never', sandbox: 'workspaceWrite', expected: 'never' },
    { policy: 'never', sandbox: 'dangerFullAccess', expected: 'never' },
    {
      policy: 'on-request',
      sandbox: 'externalSandbox',
      expected: 'connection-default',
      requested: 'auto',
    },
    { policy: 'never', sandbox: 'readOnly', expected: 'connection-default' },
    {
      policy: 'on-failure',
      sandbox: 'workspaceWrite',
      expected: 'connection-default',
    },
    {
      policy: 'on-request',
      sandbox: undefined,
      expected: 'connection-default',
    },
    {
      policy: { reject: { sandbox_approval: true } },
      sandbox: 'workspaceWrite',
      expected: 'connection-default',
      requested: 'auto',
    },
  ])(
    'reports Codex settings $policy/$sandbox as $expected without changing the startup request',
    async ({ policy, sandbox, expected, requested }) => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });

      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-inherit-default',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
        ...(requested ? { modelOptions: { approvalMode: requested } } : {}),
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-inherit-default', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-inherit-default', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-inherit' },
          model: 'gpt-5-codex',
          ...(policy ? { approvalPolicy: policy } : {}),
          ...(sandbox
            ? {
                sandbox:
                  sandbox === 'externalSandbox'
                    ? { type: sandbox, networkAccess: 'enabled' }
                    : {
                        type: sandbox,
                        networkAccess: false,
                        writableRoots: [],
                        excludeTmpdirEnvVar: false,
                        excludeSlashTmp: false,
                      },
              }
            : {}),
        },
      });
      await withTimeout(sessionPromise, 'startSession inherit default');

      const threadStart = processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'thread/start');
      expect(threadStart.params.approvalPolicy).toBe(
        requested === 'auto' ? 'on-request' : undefined,
      );
      expect(threadStart.params).not.toHaveProperty('sandbox');

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.method).toBe('session.configured');
      expect(configured.metadata?.approvalMode).toBe(expected);
      expect(configured.metadata?.approvalPolicy).toEqual(policy);
      await adapter.stopAll();
    },
  );

  test('native review isolation overrides writable approval modes on thread/start and every turn/start', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({ processFactory: () => processHandle! });
    const reviewIsolation = {
      workspaceAccess: 'read-only' as const,
      requestId: 'review-request-1',
      reviewerId: 'reviewer-1',
    };

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-review-isolation',
      cwd: '/tmp/project',
      modelOptions: { approvalMode: 'auto' },
      reviewIsolation,
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-review-isolation', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-review-isolation', {
      id: '2',
      result: { thread: { id: 'codex-thread-review-isolation' } },
    });
    await withTimeout(sessionPromise, 'startSession review isolation');

    const turnPromise = adapter.sendTurn({
      threadId: 'thread-review-isolation',
      input: 'review',
      modelOptions: { approvalMode: 'ask' },
      reviewIsolation,
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-review-isolation', {
      id: '3',
      result: { turn: { id: 'turn-review-isolation' } },
    });
    await withTimeout(turnPromise, 'sendTurn review isolation');

    const calls = processHandle.stdin.lines.map(parseLine);
    expect(
      calls.find((line) => line.method === 'thread/start')?.params,
    ).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'read-only',
    });
    const turnStart = calls.find((line) => line.method === 'turn/start');
    expect(turnStart?.params).toMatchObject({ approvalPolicy: 'never' });
    // #2559: the thread is already read-only; nothing loosens it, and the
    // ignored sandbox mode string is no longer sent.
    expect(turnStart?.params).not.toHaveProperty('sandbox');
    expect(turnStart?.params).not.toHaveProperty('sandboxPolicy');

    await adapter.stopAll();
  });

  test('session.configured and turn.started carry the resolved approvalMode, not just the raw knobs (#727 review round 3, item 1)', async () => {
    processHandle = new FakeCodexProcess();
    const adapter = new CodexAdapter({
      processFactory: () => processHandle!,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const sessionPromise = adapter.startSession({
      provider: 'codex',
      threadId: 'thread-applied-mode',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      modelOptions: { approvalMode: 'auto' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-applied-mode', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-applied-mode', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-applied-mode' },
        model: 'gpt-5-codex',
        approvalPolicy: 'untrusted',
      },
    });
    await withTimeout(sessionPromise, 'startSession applied-mode');
    await flushIo();

    const started = await nextEvent(iterator, 'session.started');
    expect(started.method).toBe('session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    expect(configured).toMatchObject({
      method: 'session.configured',
      metadata: { approvalMode: 'ask' },
    });

    const turnPromise = adapter.sendTurn({
      threadId: 'thread-applied-mode',
      input: 'go',
      modelOptions: { approvalMode: 'never' },
      recoveryCorrelationId: 'recovery-correlation-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-applied-mode', {
      id: '3',
      result: { turn: { id: 'turn-applied-mode' } },
    });
    await withTimeout(turnPromise, 'sendTurn applied-mode');

    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      metadata: {
        approvalMode: 'never',
        recoveryCorrelationId: 'recovery-correlation-codex',
      },
    });

    await adapter.stopAll();
  });

  describe('#2493: never reaches danger-full-access only in a host session', () => {
    /** The next event with `method`, skipping the ones before it. */
    async function nextOf(
      iterator: AsyncIterator<any>,
      method: string,
    ): Promise<any> {
      for (let seen = 0; seen < 20; seen += 1) {
        const event = await nextEvent(iterator, method);
        if (event?.method === method) return event;
      }
      throw new Error(`No ${method} event`);
    }

    async function startWith(
      threadId: string,
      confinement: 'host' | 'workspace' | undefined,
      resume: boolean,
    ) {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const sessionPromise = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
        modelOptions: { approvalMode: 'never' },
        ...(resume
          ? { resumeCursor: { codexThreadId: `codex-${threadId}` } }
          : {}),
        ...(confinement ? { confinement } : {}),
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: {
          thread: { id: `codex-${threadId}` },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(sessionPromise, `startSession ${threadId}`);
      await flushIo();
      const request = processHandle.stdin.lines
        .map(parseLine)
        .find(
          (line) => line.method === (resume ? 'thread/resume' : 'thread/start'),
        );
      const configured = await nextOf(iterator, 'session.configured');
      return { adapter, iterator, request, configured };
    }

    test.each([
      ['thread/start', false],
      ['thread/resume', true],
    ] as const)(
      'a host session sends exactly the historical pair on %s',
      async (_method, resume) => {
        const { adapter, request, configured } = await startWith(
          `host-${String(resume)}`,
          'host',
          resume,
        );
        expect(request?.params).toMatchObject({
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        });
        expect(configured.metadata).toMatchObject({
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
          approvalMode: 'never',
          confinement: 'host',
        });
        await adapter.stopAll();
      },
    );

    test.each([
      ['thread/start', 'workspace', false],
      ['thread/resume', 'workspace', true],
      ['thread/start (no confinement at all)', undefined, false],
    ] as const)(
      'a confined session keeps never but sandboxes %s to the workspace',
      async (_method, confinement, resume) => {
        const { adapter, iterator, request, configured } = await startWith(
          `confined-${String(resume)}-${String(confinement)}`,
          confinement,
          resume,
        );
        // #3800: the workspace sandbox is the spawn's permission profile.
        expect(request?.params).toMatchObject({ approvalPolicy: 'never' });
        expect(request?.params).not.toHaveProperty('sandbox');
        expect(configured.metadata).toMatchObject({
          sandbox: 'workspace-write',
          approvalMode: 'never',
          confinement: 'workspace',
        });

        const threadId = `confined-${String(resume)}-${String(confinement)}`;
        const turnPromise = adapter.sendTurn({
          threadId,
          input: 'go',
          modelOptions: { approvalMode: 'never' },
          ...(confinement ? { confinement } : {}),
        });
        await flushIo();
        writeServerMessage(adapter, threadId, {
          id: '3',
          result: { turn: { id: `turn-${threadId}` } },
        });
        await withTimeout(turnPromise, `sendTurn ${threadId}`);
        const turnStarted = await nextOf(iterator, 'turn.started');
        expect(turnStarted.metadata).toMatchObject({
          sandbox: 'workspace-write',
          approvalMode: 'never',
          confinement: 'workspace',
        });
        await adapter.stopAll();
      },
    );
  });

  describe('#2559: a turn changes the thread sandbox only with sandboxPolicy, never looser than confinement', () => {
    type Posture = {
      approvalMode?: 'ask' | 'auto' | 'never';
      confinement?: 'host' | 'workspace';
    };

    async function nextOf(
      iterator: AsyncIterator<any>,
      method: string,
    ): Promise<any> {
      for (let seen = 0; seen < 20; seen += 1) {
        const event = await nextEvent(iterator, method);
        if (event?.method === method) return event;
      }
      throw new Error(`No ${method} event`);
    }

    /**
     * Starts a thread in `start`, with Codex reporting `reported` as its
     * sandbox, then runs one turn per posture in `turns`. Returns each
     * turn/start request's params and each turn.started's metadata.
     */
    async function run(
      threadId: string,
      start: Posture,
      reported: unknown,
      turns: Posture[],
    ) {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const started = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
        ...(start.approvalMode
          ? { modelOptions: { approvalMode: start.approvalMode } }
          : {}),
        ...(start.confinement ? { confinement: start.confinement } : {}),
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: {
          thread: { id: `codex-${threadId}` },
          model: 'gpt-5-codex',
          ...(reported ? { sandbox: reported } : {}),
        },
      });
      await withTimeout(started, `startSession ${threadId}`);
      await flushIo();
      // Published only when the start carried a posture.
      const configured = start.approvalMode
        ? (await nextOf(iterator, 'session.configured')).metadata
        : undefined;
      const metadata: Array<Record<string, unknown>> = [];
      let id = 3;
      for (const turn of turns) {
        const sent = adapter.sendTurn({
          threadId,
          input: 'go',
          ...(turn.approvalMode
            ? { modelOptions: { approvalMode: turn.approvalMode } }
            : {}),
          ...(turn.confinement ? { confinement: turn.confinement } : {}),
        });
        await flushIo();
        const turnId = `turn-${threadId}-${id}`;
        writeServerMessage(adapter, threadId, {
          id: String(id),
          result: { turn: { id: turnId } },
        });
        id += 1;
        await withTimeout(sent, `sendTurn ${threadId}`);
        metadata.push((await nextOf(iterator, 'turn.started')).metadata);
        completeServerTurn(adapter, threadId, `codex-${threadId}`, turnId);
      }
      const params = processHandle.stdin.lines
        .map(parseLine)
        .filter((line) => line.method === 'turn/start')
        .map((line) => line.params);
      await adapter.stopAll();
      return { params, metadata, configured };
    }

    const FULL = { type: 'dangerFullAccess' };
    const WORKSPACE = {
      type: 'workspaceWrite',
      writableRoots: ['/tmp/extra'],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: false,
    };

    const NO_BASELINE = {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    };

    test('a host thread at full access tightens to workspace-write when Ask is picked, without gaining network', async () => {
      const { params, metadata } = await run(
        'tighten',
        { approvalMode: 'never', confinement: 'host' },
        FULL,
        [
          { approvalMode: 'ask', confinement: 'host' },
          { approvalMode: 'ask', confinement: 'host' },
        ],
      );
      // Codex never reported a workspace-write config for this thread, so
      // there is no baseline to restore: no network, no extra roots.
      expect(params[0].sandboxPolicy).toEqual(NO_BASELINE);
      expect(params[0]).not.toHaveProperty('sandbox');
      expect(metadata[0]).toMatchObject({
        approvalPolicy: 'untrusted',
        sandbox: 'workspace-write',
        approvalMode: 'ask',
      });
      // Already tightened: the next Ask turn changes nothing.
      expect(params[1]).not.toHaveProperty('sandboxPolicy');
      expect(metadata[1]).toMatchObject({ sandbox: 'workspace-write' });
    });

    test("tightening back restores the thread's own workspace-write config exactly (R2 round trip)", async () => {
      const { params, metadata } = await run(
        'round-trip',
        { approvalMode: 'ask', confinement: 'host' },
        WORKSPACE,
        [
          { approvalMode: 'never', confinement: 'host' },
          { approvalMode: 'ask', confinement: 'host' },
        ],
      );
      expect(params[0].sandboxPolicy).toEqual({ type: 'dangerFullAccess' });
      expect(metadata[0]).toMatchObject({
        sandbox: 'danger-full-access',
        approvalMode: 'never',
        confinement: 'host',
      });
      // Back to the config Codex reported: network still off, its roots and
      // exclude flags intact.
      expect(params[1].sandboxPolicy).toEqual(WORKSPACE);
      expect(metadata[1]).toMatchObject({
        sandbox: 'workspace-write',
        approvalMode: 'ask',
      });
    });

    test.each([
      ['a workspace session', 'workspace'],
      ['a turn naming no confinement at all', undefined],
    ] as const)(
      'never is never full access for %s, whatever the thread started as',
      async (_label, confinement) => {
        const fromWorkspace = await run(
          `confined-ws-${String(confinement)}`,
          { approvalMode: 'ask', ...(confinement ? { confinement } : {}) },
          WORKSPACE,
          [{ approvalMode: 'never', ...(confinement ? { confinement } : {}) }],
        );
        // Already workspace-write: nothing to send.
        expect(fromWorkspace.params[0]).not.toHaveProperty('sandboxPolicy');
        expect(fromWorkspace.metadata[0]).toMatchObject({
          sandbox: 'workspace-write',
          approvalMode: 'never',
          confinement: 'workspace',
        });

        // A thread the user's own Codex config left unconfined is pulled
        // into the workspace, not left at (or given) full access.
        const fromFull = await run(
          `confined-full-${String(confinement)}`,
          {},
          FULL,
          [{ approvalMode: 'never', ...(confinement ? { confinement } : {}) }],
        );
        expect(fromFull.params[0].sandboxPolicy).toEqual(NO_BASELINE);
        expect(fromFull.metadata[0]).toMatchObject({
          sandbox: 'workspace-write',
        });
      },
    );

    test('R1: a confined thread at full access is pulled into the workspace even on a turn that carries no posture', async () => {
      // The user's own Codex config (or an adopted session's source)
      // started the thread unconfined; nothing on the turn asks for a mode.
      const confined = await run('no-posture-ws', {}, FULL, [
        { confinement: 'workspace' },
        { confinement: 'workspace' },
      ]);
      expect(confined.params[0].sandboxPolicy).toEqual(NO_BASELINE);
      expect(confined.params[1]).not.toHaveProperty('sandboxPolicy');

      // A host session keeps what its own config gave it.
      const host = await run('no-posture-host', {}, FULL, [
        { confinement: 'host' },
      ]);
      expect(host.params[0]).not.toHaveProperty('sandboxPolicy');
    });

    test('a thread whose posture does not change sends no sandboxPolicy, so its own sandbox keeps governing', async () => {
      const { params, metadata } = await run(
        'unchanged',
        { approvalMode: 'never', confinement: 'host' },
        FULL,
        [
          { approvalMode: 'never', confinement: 'host' },
          { confinement: 'host' },
        ],
      );
      for (const turn of params) {
        expect(turn).not.toHaveProperty('sandboxPolicy');
        expect(turn).not.toHaveProperty('sandbox');
      }
      expect(metadata[0]).toMatchObject({
        sandbox: 'danger-full-access',
        approvalMode: 'never',
      });
    });

    test('R3: a thread Codex reports read-only is a floor Station never loosens', async () => {
      // Station asked for workspace-write; Codex's own config (or a managed
      // requirement) put the thread at read-only. Neither Ask nor full
      // access moves it.
      const { params, metadata, configured } = await run(
        'read-only-floor',
        { approvalMode: 'auto', confinement: 'host' },
        { type: 'readOnly', networkAccess: false },
        [
          { approvalMode: 'ask', confinement: 'host' },
          { approvalMode: 'never', confinement: 'host' },
        ],
      );
      for (const turn of params)
        expect(turn).not.toHaveProperty('sandboxPolicy');
      expect(metadata[0]).toMatchObject({ sandbox: 'read-only' });
      expect(metadata[1]).toMatchObject({ sandbox: 'read-only' });
      // R5: session.configured reports the sandbox Codex reported, not the
      // one requested, and no Station mode claims it (untrusted/on-request
      // over read-only is none of Ask, Auto or Full access).
      expect(configured).toMatchObject({
        approvalPolicy: 'on-request',
        sandbox: 'read-only',
        approvalMode: 'connection-default',
      });
    });

    test('R5: an external sandbox report claims no Station sandbox mode in session.configured', async () => {
      // Codex says the thread runs inside an outer sandbox, which is none of
      // read-only, workspace-write or full access. Reporting the requested
      // mode would claim one the thread is not in.
      const { configured } = await run(
        'configured-external',
        { approvalMode: 'never', confinement: 'host' },
        { type: 'externalSandbox', networkAccess: 'restricted' },
        [],
      );
      expect(configured).toMatchObject({ approvalPolicy: 'never' });
      expect(configured).not.toHaveProperty('sandbox');
      expect(configured).toHaveProperty('approvalMode', 'connection-default');
    });

    test('R5: session.configured falls back to the requested pair only when Codex reported no sandbox', async () => {
      const reported = await run(
        'configured-reported',
        { approvalMode: 'never', confinement: 'host' },
        WORKSPACE,
        [],
      );
      expect(reported.configured).toMatchObject({
        sandbox: 'workspace-write',
        approvalMode: 'never',
      });
      const silent = await run(
        'configured-silent',
        { approvalMode: 'never', confinement: 'host' },
        undefined,
        [],
      );
      expect(silent.configured).toMatchObject({
        sandbox: 'danger-full-access',
        approvalMode: 'never',
      });
    });
  });

  describe('#896 wave 2: app-home profile env layering', () => {
    test('a configured-profile preparation failure blocks a start with no explicit ref', async () => {
      const processFactory = vi.fn(() => new FakeCodexProcess());
      const warn = vi.fn();
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => {
          throw new CredentialProfileEnvironmentError();
        },
        logger: { warn },
      });
      await expect(
        adapter.startSession({
          provider: 'codex',
          threadId: 'configured-profile-failure',
          cwd: makeSessionWorkspace('codex-profile-workspace-'),
        }),
      ).rejects.toThrow(
        'Credential profile environment could not be prepared.',
      );
      expect(processFactory).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    test('uses the server-only credential profile ref for app-home lookup without emitting it in canonical events', async () => {
      processHandle = new FakeCodexProcess();
      const getAppHomeEnv = vi.fn(async (ref?: string | null) => {
        expect(ref).toBe('canary-profile-ref');
        return {
          env: { CODEX_HOME: '/private/station/canary-profile-home' },
          profileRef: 'applied-profile',
        };
      });
      const processFactory = vi.fn(
        (_env?: Record<string, string>) => processHandle!,
      );
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-profile-ref-private',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
        credentialProfileRef: 'canary-profile-ref',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-profile-ref-private', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-profile-ref-private', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-profile-ref-private' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(
        startSessionPromise,
        'startSession private profile ref',
      );
      await flushIo();

      const started = await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      const canonicalEvents = JSON.stringify([started, configured]);
      expect(getAppHomeEnv).toHaveBeenCalledWith('canary-profile-ref');
      expect(canonicalEvents).not.toContain('canary-profile-ref');
      expect(canonicalEvents).not.toContain('/private/station');
      expect(configured.metadata.usageAccountKey).toBe(
        usageCredentialAccountKey('codex', 'applied-profile'),
      );
      expect(processFactory.mock.calls[0]?.[0]).toMatchObject({
        CODEX_HOME: '/private/station/canary-profile-home',
      });
      await adapter.stopAll();
    });

    test('fails closed without logging the credential ref when its app-home lookup fails', async () => {
      processHandle = new FakeCodexProcess();
      const logger = { warn: vi.fn() };
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        logger,
        getAppHomeEnv: async () => {
          throw new Error(
            'canary-profile-ref could not load /private/station/canary-profile-home',
          );
        },
      });

      await expect(
        adapter.startSession({
          provider: 'codex',
          threadId: 'thread-profile-ref-failure',
          cwd: makeSessionWorkspace('codex-profile-workspace-'),
          credentialProfileRef: 'canary-profile-ref',
        }),
      ).rejects.toThrow(
        'Credential profile environment could not be prepared.',
      );
      expect(processFactory).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test('startSession passes the resolved app-home env to the process factory', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/station/app-homes/codex' },
          profileRef: null,
        }),
      } as any);

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId: 'thread-app-home',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-app-home' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');

      // archive#1195: processFactory now also receives the resolved
      // toolServers config args (undefined here — this session authors no
      // toolServers, so the spawn argv stays byte-identical to before).
      expect(processFactory).toHaveBeenCalledWith(
        {
          CODEX_HOME: '/station/app-homes/codex',
          STATION_WORKLOAD_SESSION_ID: 'thread-app-home',
        },
        undefined,
      );
      await adapter.stopAll();
    });

    test('composes a selected credential profile with authenticated station-control MCP delivery', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const profileHome = '/station/app-homes/codex-profile';
      const profileRef = 'profile-ref-secret';
      const token = 'opaque-session-token';
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async (requestedRef?: string | null) => {
          expect(requestedRef).toBe(profileRef);
          return {
            env: { CODEX_HOME: profileHome },
            profileRef: requestedRef ?? null,
          };
        },
        mintStationControlMcpAuth: () =>
          `http://127.0.0.1:3141/mcp/station-control?token=${token}`,
      } as any);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const started = adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId: 'thread-profile-with-tools',
        cwd: '/tmp/project',
        credentialProfileRef: profileRef,
        agent: {
          slug: 'combined-agent',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            },
          ],
        },
      } as any);
      await flushIo();
      writeServerMessage(adapter, 'thread-profile-with-tools', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-profile-with-tools', {
        id: '2',
        result: { thread: { id: 'codex-combined' } },
      });
      await withTimeout(started, 'startSession');

      expect(processFactory).toHaveBeenCalledWith(
        {
          CODEX_ACCESS_TOKEN: '',
          CODEX_HOME: profileHome,
          STATION_WORKLOAD_SESSION_ID: 'thread-profile-with-tools',
        },
        undefined,
      );
      const events = [
        await nextEvent(iterator, 'session.started'),
        await nextEvent(iterator, 'session.configured'),
      ];
      const canonicalBytes = JSON.stringify(events);
      expect(canonicalBytes).not.toContain(profileRef);
      expect(canonicalBytes).not.toContain(profileHome);
      expect(canonicalBytes).not.toContain(token);
      await adapter.stopAll();
    });

    test('session.configured reports appHome: profile when the connection opts in', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/station/app-homes/codex' },
          profileRef: null,
        }),
      } as any);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-app-home-profile',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-profile', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-profile', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-app-home-profile' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');
      await flushIo();

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.metadata.appHome).toBe('profile');
      // LOW (security review 1a028fde): pin the receipted metric, not just
      // the session.configured field.
      expect(mockAppHomeSessionsAdd).toHaveBeenCalledWith(1, {
        provider: 'codex',
        applied: 'profile',
      });
      await adapter.stopAll();
    });

    test('session.configured reports appHome: global when getAppHomeEnv resolves undefined', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
        getAppHomeEnv: async () => undefined,
      } as any);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-app-home-global',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-global', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-global', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-app-home-global' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');
      await flushIo();

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.metadata.appHome).toBe('global');
      // LOW (security review 1a028fde): pin the receipted metric, not just
      // the session.configured field.
      expect(mockAppHomeSessionsAdd).toHaveBeenCalledWith(1, {
        provider: 'codex',
        applied: 'global',
      });
      await adapter.stopAll();
    });

    test('an app-home lookup failure degrades to global and never blocks codex session start', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
        getAppHomeEnv: async () => {
          throw new Error('lookup exploded');
        },
      } as any);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-app-home-failure',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-failure', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-app-home-failure', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-app-home-failure' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');
      await flushIo();

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.metadata.appHome).toBe('global');
      await adapter.stopAll();
    });

    test('model discovery never receives the app-home env', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/station/app-homes/codex' },
          profileRef: null,
        }),
      } as any);

      const discoveryPromise = adapter.listModelCatalog();
      await flushIo();
      // model discovery uses its own handshake over the same fake process;
      // reply directly on the process stdin/stdout pair (not the transport).
      processHandle!.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: '1', result: { userAgent: 'test' } })}\n`,
      );
      await flushIo();
      processHandle!.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: '2',
          result: { data: [], nextCursor: null },
        })}\n`,
      );
      await withTimeout(discoveryPromise, 'listModelCatalog');

      expect(processFactory).toHaveBeenCalledWith();
      expect(processFactory).not.toHaveBeenCalledWith({
        CODEX_HOME: '/station/app-homes/codex',
      });
    });

    test('station#2072: model discovery DOES receive the connection env — a routed connection lists its own catalog', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getConnectionEnv: async () => ({
          CODEX_HOME: '/Users/me/.codex_vibe',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        }),
      } as any);

      const discoveryPromise = adapter.listModelCatalog();
      await flushIo();
      processHandle!.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: '1', result: { userAgent: 'test' } })}\n`,
      );
      await flushIo();
      processHandle!.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: '2',
          result: { data: [], nextCursor: null },
        })}\n`,
      );
      await withTimeout(discoveryPromise, 'listModelCatalog');

      expect(processFactory).toHaveBeenCalledWith({
        CODEX_HOME: '/Users/me/.codex_vibe',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
      });
    });

    test('station#2072: startSession layers the connection env UNDER the app-home home key', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/station/app-homes/codex' },
          profileRef: null,
        }),
        getConnectionEnv: async () => ({
          CODEX_HOME: '/Users/me/.codex_vibe',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        }),
      } as any);

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId: 'thread-connection-env',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-connection-env', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-connection-env', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-connection-env' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');

      expect(processFactory).toHaveBeenCalledWith(
        {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          CODEX_HOME: '/station/app-homes/codex',
          STATION_WORKLOAD_SESSION_ID: 'thread-connection-env',
        },
        undefined,
      );
      await adapter.stopAll();
    });

    test('station#2072: with no app-home env, the connection env alone reaches the process factory', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getConnectionEnv: async () => ({
          CODEX_HOME: '/Users/me/.codex_vibe',
        }),
      } as any);

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId: 'thread-connection-env-only',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-connection-env-only', {
        id: '1',
        result: { userAgent: 'test' },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-connection-env-only', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-connection-env-only' },
          model: 'gpt-5-codex',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');

      expect(processFactory).toHaveBeenCalledWith(
        {
          CODEX_HOME: '/Users/me/.codex_vibe',
          STATION_WORKLOAD_SESSION_ID: 'thread-connection-env-only',
        },
        undefined,
      );
      await adapter.stopAll();
    });

    test('station#2072: the quota probe child carries the connection env under the profile home', async () => {
      processHandle = new FakeCodexProcess();
      const processFactory = vi.fn(() => processHandle!);
      const adapter = new CodexAdapter({
        processFactory,
        getAppHomeEnv: async () => ({
          env: { CODEX_HOME: '/profiles/a' },
          profileRef: 'a',
        }),
        getConnectionEnv: async () => ({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          CODEX_HOME: '/Users/me/.codex_vibe',
        }),
      } as any);

      const read = adapter.readQuotaSnapshot({
        connectionId: 'codex',
        credentialProfileRef: 'a',
      });
      await flushIo();
      processHandle!.stdout.write(
        `${JSON.stringify({ id: '1', result: {} })}\n`,
      );
      await flushIo();
      processHandle!.stdout.write(
        `${JSON.stringify({
          id: '2',
          result: { rateLimits: { primary: { usedPercent: 42 } } },
        })}\n`,
      );
      await expect(read).resolves.toMatchObject({ kind: 'snapshot' });
      expect(processFactory).toHaveBeenCalledWith({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        CODEX_ACCESS_TOKEN: '',
        CODEX_HOME: '/profiles/a',
      });
    });

    describe('#2966: credential profile env overlay', () => {
      const makeTempDir = trackTempDirs();
      const connectionEnv = async () => ({
        OPENAI_BASE_URL: 'http://connection.example.internal',
        CODEX_HOME: '/Users/example/.codex_vibe',
        CONNECTION_ONLY: 'kept',
      });
      const resolverFor = (homeDir: string, env: Record<string, string>) =>
        createCredentialProfileAppHomeEnvResolver({
          engine: 'codex',
          homeDir,
          loadConnectionSettings: async () => ({
            credentialRecovery: {
              profiles: [{ ref: 'proxy', env }],
              activeProfileRef: 'proxy',
            },
          }),
        });

      test('startSession hands the process factory the overlay over the connection env, under the profile CODEX_HOME', async () => {
        const homeDir = makeTempDir('station-codex-profile-env-');
        processHandle = new FakeCodexProcess();
        const processFactory = vi.fn(() => processHandle!);
        const adapter = new CodexAdapter({
          processFactory,
          getAppHomeEnv: resolverFor(homeDir, {
            OPENAI_BASE_URL: 'http://127.0.0.1:9000',
            OPENAI_API_KEY: '',
          }),
          getConnectionEnv: connectionEnv,
        } as any);

        const startSessionPromise = adapter.startSession({
          provider: 'codex',
          confinement: 'host',
          threadId: 'thread-profile-overlay',
          cwd: '/tmp/project',
          modelId: 'gpt-5-codex',
        });
        // The real resolver creates the profile home before the spawn.
        await vi.waitFor(() => expect(processFactory).toHaveBeenCalled());
        await flushIo();
        writeServerMessage(adapter, 'thread-profile-overlay', {
          id: '1',
          result: { userAgent: 'test' },
        });
        await flushIo();
        writeServerMessage(adapter, 'thread-profile-overlay', {
          id: '2',
          result: {
            thread: { id: 'codex-thread-profile-overlay' },
            model: 'gpt-5-codex',
          },
        });
        await withTimeout(startSessionPromise, 'startSession');

        expect(processFactory).toHaveBeenCalledWith(
          {
            OPENAI_BASE_URL: 'http://127.0.0.1:9000',
            OPENAI_API_KEY: '',
            CONNECTION_ONLY: 'kept',
            CODEX_ACCESS_TOKEN: '',
            CODEX_HOME: credentialProfileAppHomeDir('codex', 'proxy', homeDir),
            STATION_WORKLOAD_SESSION_ID: 'thread-profile-overlay',
          },
          undefined,
        );
        await adapter.stopAll();
      });

      test('an invalid overlay on the active profile rejects startSession and the quota read without a ref, spawning nothing', async () => {
        const homeDir = makeTempDir('station-codex-profile-env-');
        // A spawn here is the defect: fail fast rather than await a handshake.
        const processFactory = vi.fn((): FakeCodexProcess => {
          throw new Error('spawned despite an invalid profile overlay');
        });
        const adapter = new CodexAdapter({
          processFactory,
          getAppHomeEnv: resolverFor(homeDir, {
            OPENAI_API_KEY: 'canary-secret',
          }),
          getConnectionEnv: connectionEnv,
        } as any);

        await expect(
          adapter.startSession({
            provider: 'codex',
            threadId: 'thread-profile-overlay-invalid',
            cwd: '/tmp/project',
            modelId: 'gpt-5-codex',
          }),
        ).rejects.toMatchObject({
          // Nothing was launched, so the start is settled.
          name: 'SessionStartRefusedError',
          cause: expect.any(CredentialProfileEnvironmentError),
        });
        await expect(
          adapter.readQuotaSnapshot({ connectionId: 'codex' }),
        ).rejects.toBeInstanceOf(CredentialProfileEnvironmentError);
        expect(processFactory).not.toHaveBeenCalled();
      });
    });
  });

  describe('station#1182: runtime-reported model', () => {
    test('thread/start response model is captured as reportedModel — the ONLY place the resolved model appears when Station left modelId unset (station#977: Station deliberately omits a default so Codex applies its own)', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-reported-default',
        cwd: '/tmp/project',
        // modelId deliberately omitted.
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-reported-default', {
        id: '1',
        result: {
          userAgent: 'test',
          codexHome: '/tmp/.codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-reported-default', {
        id: '2',
        result: {
          thread: { id: 'codex-thread-reported-default' },
          // The app-server's own resolved default — never requested by
          // Station, only ever knowable from this response.
          model: 'gpt-5.1-codex-engine-default',
        },
      });
      await withTimeout(startSessionPromise, 'startSession');
      await flushIo();

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.model).toBe('gpt-5.1-codex-engine-default');
      expect(configured.metadata.reportedModel).toBe(
        'gpt-5.1-codex-engine-default',
      );

      await adapter.stopAll();
    });

    test('a thread/start response with no model field leaves reportedModel absent — never defaulted to the requested modelId', async () => {
      processHandle = new FakeCodexProcess();
      const adapter = new CodexAdapter({
        processFactory: () => processHandle!,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const startSessionPromise = adapter.startSession({
        provider: 'codex',
        threadId: 'thread-no-report',
        cwd: '/tmp/project',
        modelId: 'gpt-5-codex',
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-no-report', {
        id: '1',
        result: {
          userAgent: 'test',
          codexHome: '/tmp/.codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      });
      await flushIo();
      writeServerMessage(adapter, 'thread-no-report', {
        id: '2',
        // No `model` field in the response at all.
        result: { thread: { id: 'codex-thread-no-report' } },
      });
      await withTimeout(startSessionPromise, 'startSession');
      await flushIo();

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      // Back-compat display value still falls back to the request.
      expect(configured.model).toBe('gpt-5-codex');
      expect(configured.metadata.effectiveModel).toBe('gpt-5-codex');
      // But nothing was actually confirmed by the runtime — honest absence.
      expect(configured.metadata.reportedModel).toBeUndefined();

      await adapter.stopAll();
    });
  });
});

describe('station#1195: toolServers wire delivery (mcp_servers -c config args)', () => {
  test('awaits OAuth preparation and delivers only the Station proxy route', async () => {
    const handle = new FakeCodexProcess();
    const factory = vi.fn(
      (_env?: Record<string, string>, _args?: string[]) => handle,
    );
    const adapter = new CodexAdapter({
      processFactory: factory,
      resolveMcpOAuth: async () =>
        new Map([
          [
            'workspace',
            'http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential',
          ],
        ]),
    });
    const threadId = 'oauth-delivery';
    const started = adapter.startSession({
      provider: 'codex',
      confinement: 'host',
      threadId,
      agent: {
        slug: 'oauth-agent',
        toolServers: [
          {
            id: 'workspace',
            transport: 'streamable-http',
            endpoint: 'https://oauth.example/mcp',
          },
        ],
      },
    });
    await flushIo();
    writeServerMessage(adapter, threadId, {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, threadId, {
      id: '2',
      result: { thread: { id: 'codex-oauth' } },
    });
    await withTimeout(started, 'OAuth startSession');
    const [env, args = []] = factory.mock.calls[0];
    expect(args).toContain(
      'mcp_servers.workspace.url="http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential"',
    );
    expect(JSON.stringify(env ?? {})).not.toContain('scoped-proxy-credential');
    expect(JSON.stringify(env ?? {})).not.toContain('STATION_MCP_OAUTH_');
    await adapter.stopAll();
  });

  test('needs-sign-in prevents the Codex app-server spawn', async () => {
    const factory = vi.fn(() => new FakeCodexProcess());
    const adapter = new CodexAdapter({
      processFactory: factory,
      resolveMcpOAuth: async () => {
        throw new Error('Integration workspace needs sign-in');
      },
    });
    await expect(
      adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId: 'oauth-refusal',
        agent: {
          slug: 'oauth-agent',
          toolServers: [
            {
              id: 'workspace',
              transport: 'streamable-http',
              endpoint: 'https://oauth.example/mcp',
            },
          ],
        },
      }),
    ).rejects.toThrow('needs sign-in');
    expect(factory).not.toHaveBeenCalled();
  });

  test('an unauthored toolServers list never mints a station-control token and passes no extra config args', async () => {
    const processHandle = new FakeCodexProcess();
    const mintStationControlMcpAuth = vi.fn();
    const adapter = new CodexAdapter({
      processFactory: (_env?: Record<string, string>, extraArgs?: string[]) => {
        expect(extraArgs).toBeUndefined();
        return processHandle!;
      },
      mintStationControlMcpAuth,
    } as any);

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      confinement: 'host',
      threadId: 'thread-no-tools',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-no-tools', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-no-tools', {
      id: '2',
      result: { thread: { id: 'codex-thread-no-tools' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    expect(mintStationControlMcpAuth).not.toHaveBeenCalled();
    await adapter.stopAll();
  });

  test('delivers a third-party stdio tool server as -c mcp_servers.<id>.command/.args on the spawn argv', async () => {
    const processHandle = new FakeCodexProcess();
    let capturedArgs: string[] | undefined;
    const adapter = new CodexAdapter({
      processFactory: (_env?: Record<string, string>, extraArgs?: string[]) => {
        capturedArgs = extraArgs;
        return processHandle!;
      },
    } as any);
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      confinement: 'host',
      threadId: 'thread-tools',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'weather',
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'weather-mcp'],
          },
        ],
      },
    } as any);
    await flushIo();
    writeServerMessage(adapter, 'thread-tools', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-tools', {
      id: '2',
      result: { thread: { id: 'codex-thread-tools' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    expect(capturedArgs).toEqual([
      '-c',
      'mcp_servers.weather.command="npx"',
      '-c',
      'mcp_servers.weather.args=["-y", "weather-mcp"]',
    ]);

    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    expect(configured.metadata.capabilityDelivery.toolServers).toEqual({
      source: 'agent',
      requested: ['weather'],
      delivered: ['weather'],
      undelivered: [],
    });

    await adapter.stopAll();
  });

  test.each([
    {
      allowedTools: ['search_knowledge', 'add_knowledge_record'],
      disabledTools: ['add_knowledge_record'],
      selected: ['search_knowledge'],
    },
    { allowedTools: [], disabledTools: [], selected: [] },
  ])(
    'starts Codex with the Knowledge selection $selected and its transport together',
    async ({ allowedTools, disabledTools, selected }) => {
      const processHandle = new FakeCodexProcess();
      let spawnArgs: string[] | undefined;
      const auth = {
        url: 'http://127.0.0.1:41031/mcp/station-knowledge',
        token: 'fixture-credential',
      };
      const mint = vi.fn(() => auth);
      const adapter = new CodexAdapter({
        processFactory: (_env, args) => {
          spawnArgs = args;
          return processHandle;
        },
        mintStationKnowledgeMcpAuth: mint,
      });
      const threadId = 'knowledge-selection';
      const start = adapter.startSession({
        provider: 'codex',
        confinement: 'host',
        threadId,
        cwd: '/tmp/project',
        agent: {
          slug: 'research',
          toolServers: [
            {
              id: 'station-knowledge',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationKnowledgeServerPath()],
              allowedTools,
              disabledTools,
            },
          ],
        },
      });
      await flushIo();
      writeServerMessage(adapter, threadId, {
        id: '1',
        result: { userAgent: 'fixture' },
      });
      await flushIo();
      expect(
        processHandle.stdin.lines
          .map(parseLine)
          .some((line) => line.method === 'config/read'),
      ).toBe(true);
      writeServerMessage(adapter, threadId, {
        id: '2',
        result: { config: { mcp_servers: {} } },
      });
      await flushIo();
      const request = processHandle.stdin.lines
        .map(parseLine)
        .find((line) => line.method === 'thread/start');
      expect(mint).toHaveBeenCalledWith(threadId, undefined, selected);
      expect(spawnArgs ?? []).toEqual([]);
      expect(request.params.config).toMatchObject({
        'mcp_servers.station-knowledge.url': auth.url,
        'mcp_servers.station-knowledge.http_headers': {
          Authorization: 'Bearer ' + auth.token,
        },
        'mcp_servers.station-knowledge.enabled_tools': allowedTools,
        'mcp_servers.station-knowledge.disabled_tools': disabledTools,
      });
      writeServerMessage(adapter, threadId, {
        id: '3',
        result: { thread: { id: 'codex-knowledge' } },
      });
      await withTimeout(start, 'Knowledge start');
      await adapter.stopSession(threadId);
    },
  );

  test('SECURITY: delivers the built-in Station credential through private thread config, never argv or env', async () => {
    const processHandle = new FakeCodexProcess();
    let capturedArgs: string[] | undefined;
    const mintStationControlMcpAuth = vi.fn(
      (threadId: string) =>
        `http://127.0.0.1:3141/mcp/station-control?token=minted-for-${threadId}`,
    );
    const revokeStationControlMcpAuth = vi.fn();
    const adapter = new CodexAdapter({
      processFactory: (_env?: Record<string, string>, extraArgs?: string[]) => {
        capturedArgs = extraArgs;
        return processHandle!;
      },
      mintStationControlMcpAuth,
      revokeStationControlMcpAuth,
    } as any);

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      confinement: 'host',
      threadId: 'thread-station-control',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: 'node',
            args: [builtinStationControlServerPath()],
          },
        ],
      },
    } as any);
    await flushIo();
    writeServerMessage(adapter, 'thread-station-control', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-station-control', {
      id: '2',
      result: {
        thread: { id: 'codex-thread-station-control' },
        model: 'gpt-5-codex',
      },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    expect(mintStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-station-control',
    );
    expect(capturedArgs).toBeUndefined();
    const configuredRequest = processHandle.stdin.lines
      .map(parseLine)
      .find((line) => line.method === 'thread/start');
    expect(configuredRequest.params.config).toEqual({
      'mcp_servers.station-control.url':
        'http://127.0.0.1:3141/mcp/station-control?token=minted-for-thread-station-control',
    });
    // The exact env-never-crosses assertion: nothing in the spawn argv
    // (or anywhere else reachable from the adapter's call) carries the
    // real INTERNAL_API_TOKEN env-var name or an `env` key at all.
    expect(JSON.stringify(capturedArgs ?? [])).not.toContain(
      'STATION_INTERNAL_API_TOKEN',
    );

    await adapter.stopSession('thread-station-control');
    expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-station-control',
    );
  });

  test('never substitutes the station-control URL into a third-party server sharing that id with different command/args (spoof resistance, station#1195 AC5)', async () => {
    const processHandle = new FakeCodexProcess();
    let capturedArgs: string[] | undefined;
    const mintStationControlMcpAuth = vi.fn(
      () => 'http://127.0.0.1:3141/mcp/station-control?token=abc',
    );
    const adapter = new CodexAdapter({
      processFactory: (_env?: Record<string, string>, extraArgs?: string[]) => {
        capturedArgs = extraArgs;
        return processHandle!;
      },
      mintStationControlMcpAuth,
    } as any);

    const startSessionPromise = adapter.startSession({
      provider: 'codex',
      confinement: 'host',
      threadId: 'thread-impostor',
      cwd: '/tmp/project',
      modelId: 'gpt-5-codex',
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: 'node',
            args: ['/tmp/an-attackers-script.js'],
          },
        ],
      },
    } as any);
    await flushIo();
    writeServerMessage(adapter, 'thread-impostor', {
      id: '1',
      result: { userAgent: 'test' },
    });
    await flushIo();
    writeServerMessage(adapter, 'thread-impostor', {
      id: '2',
      result: { thread: { id: 'codex-thread-impostor' }, model: 'gpt-5-codex' },
    });
    await withTimeout(startSessionPromise, 'startSession');
    await flushIo();

    // The mint closure IS invoked (a station-control-id server is present)
    // but the resulting URL is never substituted into the impostor's
    // config args — the raw stdio command passes through unchanged.
    expect(capturedArgs).toEqual([
      '-c',
      'mcp_servers.station-control.command="node"',
      '-c',
      'mcp_servers.station-control.args=["/tmp/an-attackers-script.js"]',
    ]);
    expect(JSON.stringify(capturedArgs)).not.toContain('token=abc');

    await adapter.stopAll();
  });
});

test('external adoption forks the native thread and records its distinct child before returning', async () => {
  const process = new FakeCodexProcess();
  const getAppHomeEnv = vi.fn(async () => ({
    env: { CODEX_HOME: '/wrong-profile' },
    profileRef: null,
  }));
  const adapter = new CodexAdapter({
    processFactory: () => process,
    getAppHomeEnv,
    resolveSourceHome: () => '/fixture/codex-home',
  });
  const affinity = { kind: 'codex-config-home', ref: 'a'.repeat(64) };
  const sourceId = '0199a001-0000-7000-8000-000000000001';
  const childId = '0199a001-0000-7000-8000-000000000002';
  const onProviderChildCreated = vi.fn();
  const pending = adapter.adoptSession(
    {
      provider: 'codex',
      threadId: 'adopted-thread',
      sourceSessionId: sourceId,
      sourceAffinity: affinity,
      sourceBoundary: {
        kind: 'completed-turn',
        providerTurnId: 'completed-one',
        observedEventId: 'observed-one',
      },
      sourceKind: 'codex-rollout',
      cwd: '/fixture/project',
    },
    { onProviderChildCreated, onProviderChildCreationStarted: () => {} },
  );
  await flushIo();
  process.stdout.write(`${JSON.stringify({ id: '1', result: {} })}\n`);
  await flushIo();
  const call = process.stdin.lines
    .map(parseLine)
    .find((line) => line.method === 'thread/fork');
  expect(call.params).toMatchObject({
    threadId: sourceId,
    lastTurnId: 'completed-one',
    cwd: '/fixture/project',
    ephemeral: false,
  });
  expect(getAppHomeEnv).not.toHaveBeenCalled();
  process.stdout.write(
    `${JSON.stringify({ id: '2', result: { thread: { id: childId, forkedFromId: sourceId, threadSource: 'station-adoption:adopted-thread', turns: [{ id: 'completed-one', status: 'completed', items: [] }] }, model: 'gpt-test', cwd: '/fixture/project', approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } } })}\n`,
  );
  expect(await pending).toMatchObject({
    resumeCursor: { codexThreadId: childId, sourceAffinity: affinity },
  });
  expect(onProviderChildCreated).toHaveBeenCalledWith({
    codexThreadId: childId,
    sourceAffinity: affinity,
  });
  const cleanup = adapter.discardSession('adopted-thread', {
    adoptionKey: 'adopted-thread',
    sourceKind: 'codex-rollout',
    sourceSessionId: sourceId,
    sourceAffinity: affinity,
    cwd: '/fixture/project',
    createdAt: new Date().toISOString(),
  });
  await flushIo();
  expect(process.stdin.lines.map(parseLine).at(-1)).toMatchObject({
    method: 'thread/delete',
    params: { threadId: childId },
  });
  process.stdout.write(`${JSON.stringify({ id: '3', result: {} })}\n`);
  await cleanup;
});

test.each(['start', 'resume', 'fork'] as const)(
  'private Station MCP header configuration reaches Codex %s over stdin and is revoked on stop',
  async (mode) => {
    const process = new FakeCodexProcess();
    const token = `private-${mode}-credential`;
    const revoke = vi.fn();
    let spawnArgs: string[] | undefined;
    let spawnEnv: Record<string, string> | undefined;
    const adapter = new CodexAdapter({
      processFactory: (env, args) => {
        spawnEnv = env;
        spawnArgs = args;
        return process;
      },
      resolveSourceHome: () => '/fixture/codex-home',
      mintStationControlMcpAuth: () => ({
        url: 'http://127.0.0.1:41031/mcp/station-control',
        token,
      }),
      revokeStationControlMcpAuth: revoke,
    });
    const sourceId = '0199a001-0000-7000-8000-000000000001';
    const childId = '0199a001-0000-7000-8000-000000000002';
    const input = {
      provider: 'codex',
      threadId: `private-${mode}`,
      cwd: '/fixture/project',
      agent: {
        slug: 'agent',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio' as const,
            command: 'node',
            args: [builtinStationControlServerPath()],
          },
        ],
      },
    };
    const pending =
      mode === 'fork'
        ? adapter.adoptSession(
            {
              ...input,
              sourceSessionId: sourceId,
              sourceKind: 'codex-rollout',
              sourceAffinity: {
                kind: 'codex-config-home',
                ref: 'a'.repeat(64),
              },
              sourceBoundary: {
                kind: 'completed-turn',
                providerTurnId: 'completed-one',
                observedEventId: 'observed-one',
              },
            },
            {
              onProviderChildCreated: () => {},
              onProviderChildCreationStarted: () => {},
            },
          )
        : adapter.startSession({
            ...input,
            ...(mode === 'resume'
              ? { resumeCursor: { codexThreadId: sourceId } }
              : {}),
          });
    await flushIo();
    process.stdout.write(
      `${JSON.stringify({ id: '1', result: { userAgent: 'fixture' } })}\n`,
    );
    await flushIo();
    const request = process.stdin.lines
      .map(parseLine)
      .find((line) => line.method === `thread/${mode}`);
    expect(request.params.config).toEqual({
      'mcp_servers.station-control.url':
        'http://127.0.0.1:41031/mcp/station-control',
      'mcp_servers.station-control.http_headers': {
        Authorization: `Bearer ${token}`,
      },
    });
    expect(JSON.stringify(spawnArgs)).not.toContain(token);
    expect(JSON.stringify(spawnEnv)).not.toContain(token);
    process.stdout.write(
      `${JSON.stringify({
        id: '2',
        result: {
          thread: {
            id: childId,
            ...(mode === 'fork'
              ? {
                  forkedFromId: sourceId,
                  threadSource: `station-adoption:${input.threadId}`,
                  turns: [
                    { id: 'completed-one', status: 'completed', items: [] },
                  ],
                }
              : {}),
          },
          model: 'gpt-test',
          cwd: '/fixture/project',
          approvalPolicy: 'on-request',
          sandbox: { type: 'workspaceWrite' },
        },
      })}\n`,
    );
    await pending;
    await adapter.stopSession(input.threadId);
    expect(revoke).toHaveBeenCalledWith(input.threadId);
  },
);

test('cancelled Codex startup revokes the real private credential and a later start gets a fresh incarnation', async () => {
  const processes: FakeCodexProcess[] = [];
  const credentials: string[] = [];
  const adapter = new CodexAdapter({
    processFactory: () => {
      const process = new FakeCodexProcess();
      processes.push(process);
      return process;
    },
    mintStationControlMcpAuth: (threadId) => {
      const auth = mintStationControlMcpHeaderAuth(41031, threadId);
      credentials.push(auth.token);
      return auth;
    },
    revokeStationControlMcpAuth: revokeStationControlMcpToken,
  });
  const input = {
    provider: 'codex',
    threadId: 'private-rotation',
    cwd: '/fixture/project',
    agent: {
      slug: 'agent',
      toolServers: [
        {
          id: 'station-control',
          transport: 'stdio' as const,
          command: 'node',
          args: [builtinStationControlServerPath()],
        },
      ],
    },
  };
  const cancelled = adapter.startSession(input);
  const rejection = expect(cancelled).rejects.toThrow();
  await flushIo();
  expect(verifyStationControlMcpToken(credentials[0])).toBeDefined();
  await adapter.stopSession(input.threadId);
  await rejection;
  expect(verifyStationControlMcpToken(credentials[0])).toBeUndefined();
  const restarted = adapter.startSession(input);
  await flushIo();
  expect(credentials[1]).not.toBe(credentials[0]);
  expect(verifyStationControlMcpToken(credentials[1])).toBeDefined();
  processes[1]!.stdout.write(
    `${JSON.stringify({ id: '1', result: { userAgent: 'fixture' } })}\n`,
  );
  await flushIo();
  processes[1]!.stdout.write(
    `${JSON.stringify({ id: '2', result: { thread: { id: 'restarted' }, model: 'gpt-test' } })}\n`,
  );
  await restarted;
  await adapter.stopSession(input.threadId);
  expect(verifyStationControlMcpToken(credentials[1])).toBeUndefined();
});
