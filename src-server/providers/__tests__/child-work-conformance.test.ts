/**
 * #2456 conformance tripwire: every engine's `subagentObservability` cell in
 * the capability matrix is checked against what that engine's adapter
 * ACTUALLY emits as child work, by replaying captured engine output through
 * the adapter's own mapper and folding the resulting `child-work.updated`
 * events.
 *
 * - `declared` → the observed signals must be exactly the declared ones,
 *   less any registered gap; each gap is a `test.fails` linked to its issue.
 * - `none` → the adapter must emit no child work at all for the engine's
 *   real output.
 *
 * A signal is only counted when the delta carries it:
 *   lifecycle = a settle for a child a same-reporter snapshot listed running
 *   progress  = an upsert with a progress line
 *   usage     = child usage on a settle or upsert
 *   result    = a summary or a result handle on a settle
 *   nesting   = a depth on any child
 */
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import type { SessionEvent } from '@github/copilot-sdk';
import {
  type ChildWorkDelta,
  type ChildWorkItem,
  childWorkDeltaFromLegacyClaudeTaskNotification,
  childWorkKey,
  LEGACY_CLAUDE_TASK_NAMESPACE,
} from '@kontourai/station-contracts/child-work';
import {
  ENGINE_CAPABILITY_MATRICES,
  type SubagentSignal,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import ts from 'typescript-api';
import { describe, expect, test } from 'vitest';
import { GROK_LIVE_CAPTURE } from '../../../src-shared/extension-notification-bindings.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { STATION_UNMAPPED_SUBAGENT_ENGINES } from '../../services/orchestration/child-work-projection.js';
import { harness } from '../../services/remote-task-engines/__tests__/harness.js';
import { devinFake } from '../../services/remote-task-engines/__tests__/vendor-fakes.js';
import type { ProviderAdapterShape } from '../adapter-shape.js';
import {
  type AcpMapperContext,
  mapAcpExtensionNotification,
  mapAcpSessionUpdate,
} from '../adapters/acp-adapter-events.js';
import type { AcpSubagentWire } from '../adapters/acp-child-work.js';
import { AcpToolUpdateSupervisor } from '../adapters/acp-tool-update-supervisor.js';
import { MuseAdapter } from '../adapters/muse-adapter.js';
import type { MuseProcessLike } from '../adapters/muse-adapter-types.js';
import { OpenCodeAdapter } from '../adapters/opencode-adapter.js';
import { RemoteTaskAdapter } from '../adapters/remote-task-adapter.js';
import {
  CLAUDE_TASK_CAPTURES,
  replayClaudeTaskCapture,
} from './claude-task-captures.js';
import {
  CODEX_COLLAB_V1_SPAWN_WAIT_COMPLETED,
  CODEX_COLLAB_V2_SPAWN_WAIT_COMPLETED,
  replayCodexCapture,
} from './codex-collab-fixtures.js';
import { replayCopilotSdkTurn } from './copilot-sdk-fakes.js';
import { QWEN_SUBAGENT_FRAMES } from './fixtures/qwen-code-subagent-frames.js';
import {
  MUSE_13_BACKGROUND_WORKFLOW_TURN_LINES,
  MUSE_13_BASH_TOOL_TURN_LINES,
} from './muse-adapter-fixtures.js';
import {
  FakeMuseServeHost,
  loadMuseServeCapture,
  type MuseServeCaptureName,
  replayMuseServeCapture,
} from './muse-serve-replay.js';
import {
  OpenCodeServeReplay,
  recordedPromptIds,
  replayLeaser,
} from './opencode-serve-replay.js';

type Driver = {
  /** Replays the engine's captured output; returns everything published. */
  run: () => Promise<CanonicalRuntimeEvent[]>;
  /**
   * When the engine reports subagents in more than one wire format, each
   * format's replay on its own. `run` is their union, so a signal lost in
   * ONE format would still pass the union check; each format is checked
   * separately below.
   */
  formats?: Record<string, () => Promise<CanonicalRuntimeEvent[]>>;
};

/**
 * Claude: the REAL captures (`claude-task-captures.ts`), each replayed
 * through the adapter's own mapper and its child-work module
 * (`claude-adapter-child-work.ts`). One format per capture that carries a
 * subagent's whole life: `close-kills` is left out of the per-format check
 * because the engine sends no terminal there (the child ends `unresolved` at
 * the session end), so it has no lifecycle settle to deliver — it is still in
 * the union.
 */
const CLAUDE_FORMATS = Object.fromEntries(
  CLAUDE_TASK_CAPTURES.filter((name) => name !== 'close-kills').map((name) => [
    name,
    async () => replayClaudeTaskCapture(name).events,
  ]),
);

async function replayClaudeCaptures(): Promise<CanonicalRuntimeEvent[]> {
  return CLAUDE_TASK_CAPTURES.flatMap(
    (name) =>
      replayClaudeTaskCapture(name, { threadId: `thread-claude-${name}` })
        .events,
  );
}

class FakeMuseProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  constructor() {
    super();
    this.stdout.setEncoding('utf8');
    this.stderr.setEncoding('utf8');
  }
  kill(): boolean {
    this.killed = true;
    this.exit(null);
    return true;
  }
  exit(code: number | null): void {
    if (this.exitCode !== null) return;
    this.exitCode = code ?? 0;
    this.emit('exit', code);
  }
}

/**
 * The REAL muse 1.3 `muse exec` captures already committed for the muse
 * adapter (a bash tool turn and a background-workflow turn), fed through the
 * actual adapter with its process replaced by a stream double — on the
 * production exec path: a runtime configured for serve whose host cannot be
 * used (#2452).
 */
async function replayMuseCaptures(): Promise<CanonicalRuntimeEvent[]> {
  const events: CanonicalRuntimeEvent[] = [];
  for (const [index, lines] of [
    MUSE_13_BASH_TOOL_TURN_LINES,
    MUSE_13_BACKGROUND_WORKFLOW_TURN_LINES,
  ].entries()) {
    const processes: FakeMuseProcess[] = [];
    const adapter = new MuseAdapter({
      newSessionId: () => `muse-session-${index}`,
      processFactory: () => {
        const processHandle = new FakeMuseProcess();
        processes.push(processHandle);
        return { process: processHandle, release: () => {} };
      },
      terminateProcess: async (processHandle: MuseProcessLike) => {
        processHandle.kill('SIGTERM');
      },
      // #2452: a runtime configured for serve whose host cannot be used —
      // the production fallback — rather than an exec-only construction.
      serve: {
        spawnHost: () => {
          throw new Error('muse serve is not available here');
        },
      },
      logger: { warn: () => {}, info: () => {} },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = `thread-muse-${index}`;
    await adapter.startSession({ provider: 'muse', threadId });
    await adapter.sendTurn({ threadId, input: 'go' });
    for (const line of lines) processes[0].stdout.write(`${line}\n`);
    await new Promise((settle) => setTimeout(settle, 20));
    // Collect whatever the adapter published; stop once the queue is quiet.
    for (;;) {
      const next = await Promise.race([
        iterator.next(),
        new Promise<'quiet'>((settle) => setTimeout(() => settle('quiet'), 30)),
      ]);
      if (next === 'quiet' || next.done) break;
      events.push(next.value as CanonicalRuntimeEvent);
    }
    await adapter.stopAll();
  }
  return events;
}

/**
 * #2452 Muse: the REAL `muse serve` 1.3.0 captures (a workflow child that is
 * approved, denied, and stopped), each replayed through the actual adapter
 * with its host replaced by a stream double (`muse-serve-replay.ts`), with
 * Station answering exactly as the capture's probe did.
 */
async function replayMuseServeCaptures(): Promise<CanonicalRuntimeEvent[]> {
  const events: CanonicalRuntimeEvent[] = [];
  const scenarios: Array<{
    name: MuseServeCaptureName;
    decide?: 'accept' | 'decline';
    stop?: boolean;
  }> = [
    { name: 'workflow-child-approve', decide: 'accept' },
    { name: 'workflow-child-deny', decide: 'decline' },
    { name: 'workflow-child-stop', stop: true },
  ];
  for (const [index, scenario] of scenarios.entries()) {
    const hosts: FakeMuseServeHost[] = [];
    const threadId = `thread-muse-serve-${index}`;
    const adapter = new MuseAdapter({
      serve: {
        spawnHost: () => {
          const host = new FakeMuseServeHost(['serve']);
          hosts.push(host);
          return { process: host, release: () => {} };
        },
        terminateHost: async (spawned) => {
          (spawned.process as FakeMuseServeHost).exit(0);
        },
      },
      logger: { warn: () => {}, info: () => {} },
    });
    const collected: CanonicalRuntimeEvent[] = [];
    const draining = (async () => {
      for await (const event of adapter.streamEvents()) collected.push(event);
    })();
    const started = adapter.startSession({
      provider: 'muse',
      threadId,
      modelOptions: { approvalMode: 'ask' },
    });
    while (!hosts[0]) await new Promise((settle) => setImmediate(settle));
    await replayMuseServeCapture(
      hosts[0],
      loadMuseServeCapture(scenario.name),
      {
        onDrivenRequest: (method, occurrence, captured) => {
          if (method === 'turn/start') {
            return adapter.sendTurn({ threadId, input: 'go' });
          }
          if (
            method === 'approval/decide' &&
            occurrence === 0 &&
            scenario.decide
          ) {
            return adapter.respondToRequest(
              threadId,
              String(captured.approvalId),
              scenario.decide,
            );
          }
          if (method === 'subagent/stop' && scenario.stop) {
            return adapter.stopProviderTask(
              threadId,
              String(captured.subagentId),
            );
          }
          return undefined;
        },
      },
    );
    await started;
    await new Promise((settle) => setTimeout(settle, 20));
    await adapter.stopAll();
    await draining;
    events.push(...collected);
  }
  return events;
}

/**
 * ACP: the REAL grok 1.0.77 captures (`GROK_LIVE_CAPTURE`), replayed through the ACP mapper's own extension routing with one
 * session store per capture. Another session's frames (a subagent's own
 * session streams on the same connection) are dropped, as the adapter does.
 * The union is checked, not each capture alone: each scenario exercises a
 * different kind of child (a command, a subagent, a monitor).
 */
const GROK_CHILD_WORK_CAPTURES = [
  'background-bash-interject',
  'background-subagent',
  'monitor-wake-turns',
] as const;

function replayGrokCapture(capture: string): CanonicalRuntimeEvent[] {
  const frames = readFileSync(
    new URL(`../../../${GROK_LIVE_CAPTURE}`, import.meta.url),
    'utf8',
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.capture === capture && entry.dir === 'E->C')
    .map(
      (entry) => entry.msg as { method?: string; id?: unknown; params?: any },
    );
  const own = frames.find((msg) => typeof msg.params?.sessionId === 'string')
    ?.params.sessionId;
  const events: CanonicalRuntimeEvent[] = [];
  const ctx = {
    provider: 'acp',
    session: { threadId: `thread-acp-${capture}` },
    publish: (event: CanonicalRuntimeEvent) => events.push(event),
    // A Grok session: its handshake (`grokShell`) names both Grok wires.
    state: {
      acpSubagentWires: new Set(['background-task', 'subagent-lifecycle']),
    },
  } as unknown as Parameters<typeof mapAcpExtensionNotification>[2];
  for (const msg of frames) {
    if (!msg.method || msg.id !== undefined || msg.method === 'session/update')
      continue;
    const sessionId = msg.params?.sessionId;
    if (typeof sessionId === 'string' && sessionId !== own) continue;
    mapAcpExtensionNotification(msg.method, msg.params ?? {}, ctx);
  }
  return events;
}

async function replayAcpGrokCaptures(): Promise<CanonicalRuntimeEvent[]> {
  return GROK_CHILD_WORK_CAPTURES.flatMap(replayGrokCapture);
}

/**
 * ACP sessions report different signals by engine, so the cell's signals are
 * the union. The per-format test (each format alone delivers every declared
 * signal) runs on Grok's captures, the one reporter that delivers them all;
 * Kiro's and Qwen Code's formats are held to the lifecycle they carry by
 * their own test.
 */
const ACP_FORMATS = {
  'grok 1.0.77 background tasks and subagents': replayAcpGrokCaptures,
};

/**
 * ACP: Kiro's two subagent wires, replayed through the ACP mapper exactly as
 * the adapter routes them. The frames are the kirocrew test vectors in
 * `kiro-extension-golden-frames.jsonl` (no live subagent capture exists: the
 * kirocrew live captures omit the roster because it names the host's agents).
 * Each format runs one child from running to an end.
 */
function acpGoldenFrames(): Array<{ method: string; params: any }> {
  return readFileSync(
    new URL(
      '../../services/acp/__tests__/fixtures/kiro-extension-golden-frames.jsonl',
      import.meta.url,
    ),
    'utf8',
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).msg);
}

function replayAcpFrames(
  frames: Array<{ method: string; params: any }>,
  // A Kiro session: its handshake names both Kiro subagent wires.
  wires: AcpSubagentWire[] = ['roster', 'agent-subtask'],
): CanonicalRuntimeEvent[] {
  const events: CanonicalRuntimeEvent[] = [];
  const session = {
    provider: 'acp',
    threadId: 'thread-acp',
    status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as const;
  const ctx: AcpMapperContext = {
    provider: 'acp',
    session,
    activeTurnId: 'turn-acp',
    publish: (event) => events.push(event),
    state: { acpSubagentWires: new Set(wires) },
    toolUpdateSupervisor: new AcpToolUpdateSupervisor(session, (event) =>
      events.push(event),
    ),
  };
  for (const frame of frames) {
    if (frame.method === 'session/update')
      mapAcpSessionUpdate(frame.params.update, ctx);
    else mapAcpExtensionNotification(frame.method, frame.params, ctx);
  }
  return events;
}

const ACP_LIFECYCLE_FORMATS = {
  'kiro-cli subagent/list_update': async () => {
    const [roster] = acpGoldenFrames().filter(
      (frame) => frame.method === '_kiro.dev/subagent/list_update',
    );
    // The same roster once its running child has finished.
    const finished = structuredClone(roster!);
    finished.params.subagents[0].status = { type: 'completed', message: '' };
    return replayAcpFrames([roster!, finished]);
  },
  'Kiro agent service agent-subtask': async () =>
    replayAcpFrames(
      acpGoldenFrames().filter(
        (frame) => frame.params?.update?._meta?.kiro?.kind === 'agent-subtask',
      ),
    ),
  // A Qwen Code session: its handshake (`qwen-code`) names the nested wire.
  'Qwen Code nested tool call': async () =>
    replayAcpFrames(QWEN_SUBAGENT_FRAMES, ['nested-tool-call']),
};

async function replayAcpLifecycleSubagents(): Promise<CanonicalRuntimeEvent[]> {
  return [
    ...(await ACP_LIFECYCLE_FORMATS['kiro-cli subagent/list_update']()),
    ...(await ACP_LIFECYCLE_FORMATS['Kiro agent service agent-subtask']()),
    ...(await ACP_LIFECYCLE_FORMATS['Qwen Code nested tool call']()),
  ];
}

/**
 * Codex: the REAL codex-cli 0.155.1 captures (`codex-collab-fixtures.ts`),
 * one per subagent item format — v1 `collabAgentToolCall` and v2
 * `subAgentActivity` — each a spawn the parent waits on and the child
 * completes. Replayed through `CodexAdapterTransport`'s own stdout routing,
 * because that is where a child thread's notifications used to be dropped:
 * a notifications-only replay could not see the child's stream at all.
 */
const CODEX_FORMATS = {
  'v1 collabAgentToolCall': async () =>
    replayCodexCapture(CODEX_COLLAB_V1_SPAWN_WAIT_COMPLETED).events,
  'v2 subAgentActivity': async () =>
    replayCodexCapture(CODEX_COLLAB_V2_SPAWN_WAIT_COMPLETED).events,
};

async function replayCodexCollabCaptures(): Promise<CanonicalRuntimeEvent[]> {
  return [
    ...(await CODEX_FORMATS['v1 collabAgentToolCall']()),
    ...(await CODEX_FORMATS['v2 subAgentActivity']()),
  ];
}

/**
 * Station's own engine: its matrix cell is `none` (Station delegation is a
 * task, not an engine subagent). STRUCTURAL guard only: there is no captured
 * engine output to replay, so this asserts the adapter module never names the
 * child-work event at all.
 */
async function stationAdapterStructural(): Promise<CanonicalRuntimeEvent[]> {
  const source = readFileSync(
    new URL('../adapters/station-agent-adapter.ts', import.meta.url),
    'utf8',
  );
  expect(source).not.toContain('child-work.updated');
  return [];
}

const copilotTempDir = trackTempDirs({ lifetime: 'file' });

/**
 * Copilot SDK: two subagents in one turn, through the real adapter on the SDK
 * fake, in the SDK's own event shapes (`@github/copilot-sdk` 1.0.32
 * `session-events.d.ts`). No live Copilot capture exists yet (see
 * docs/decisions/copilot-sdk-engine.md). One subagent completes and its task
 * tool returns its reply; the other fails before its tool returns, so both
 * orders of the shared `toolCallId` are exercised.
 */
async function replayCopilotSdkSubagents(): Promise<CanonicalRuntimeEvent[]> {
  return replayCopilotSdkTurn(
    copilotTempDir('copilot-sdk-child-work-'),
    (session) => {
      const at = '2026-11-13T12:00:00.000Z';
      const base = () => ({
        id: session.nextEventId(),
        parentId: null,
        timestamp: at,
      });
      return [
        {
          ...base(),
          type: 'tool.execution_start',
          data: { toolCallId: 'task-1', toolName: 'task' },
        },
        {
          ...base(),
          type: 'subagent.started',
          data: {
            toolCallId: 'task-1',
            agentName: 'explore',
            agentDisplayName: 'Explore',
            agentDescription: 'Find the tests',
          },
        },
        {
          ...base(),
          type: 'tool.execution_start',
          data: { toolCallId: 'task-2', toolName: 'task' },
        },
        {
          ...base(),
          type: 'subagent.started',
          data: {
            toolCallId: 'task-2',
            agentName: 'task',
            agentDisplayName: 'Task',
            agentDescription: 'Fix the build',
          },
        },
        {
          ...base(),
          type: 'subagent.completed',
          data: {
            toolCallId: 'task-1',
            agentName: 'explore',
            agentDisplayName: 'Explore',
            totalTokens: 900,
            totalToolCalls: 4,
            durationMs: 3000,
          },
        },
        {
          ...base(),
          type: 'tool.execution_complete',
          data: {
            toolCallId: 'task-1',
            success: true,
            result: { content: 'The tests are in src/__tests__.' },
          },
        },
        {
          ...base(),
          type: 'subagent.failed',
          data: {
            toolCallId: 'task-2',
            agentName: 'task',
            agentDisplayName: 'Task',
            error: 'The build tool is missing.',
            totalTokens: 120,
          },
        },
      ] satisfies SessionEvent[];
    },
  );
}

/**
 * A remote task's work runs at the vendor: one whole chat turn through the
 * real adapter and service, against the Devin HTTP fake. It publishes
 * session, turn and reply events, never child work.
 */
async function remoteTaskAdapterRun(): Promise<CanonicalRuntimeEvent[]> {
  const devin = devinFake('org-abc123def456');
  const h = harness(devin.fake.fetch);
  const connectionId = await h.readyConnection(
    'devin',
    'cog_test_token_devin_0001',
    { orgId: 'org-abc123def456' },
  );
  const adapter = new RemoteTaskAdapter({
    service: h.service,
    resolveRepository: async () => undefined,
    setTimer: (run) => setTimeout(run, 0),
    clearTimer: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  const events: CanonicalRuntimeEvent[] = [];
  const controller = new AbortController();
  const reading = (async () => {
    for await (const event of adapter.streamEvents({
      signal: controller.signal,
    }))
      events.push(event);
  })().catch(() => {});
  await adapter.startSession({
    threadId: 'remote-task-conformance',
    provider: 'remote-task',
    modelId: connectionId,
  });
  const turn = await adapter.sendTurn({
    threadId: 'remote-task-conformance',
    input: 'Fix the flaky test',
    personText: 'Fix the flaky test',
  });
  const taskId = (turn.resumeCursor as { taskId: string }).taskId;
  devin.reply(taskId, 'Fixed it.');
  devin.setStatus(taskId, 'running', 'finished');
  for (let i = 0; i < 500; i += 1) {
    if (events.some((event) => event.method === 'turn.completed')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await adapter.stopAll();
  controller.abort();
  await reading;
  expect(events.some((event) => event.method === 'turn.completed')).toBe(true);
  return events;
}

/**
 * The `opencode` cell is declared for OpenCode 2's own server: the 2.3.0
 * `subagent` capture replayed through `OpenCodeAdapter`'s native session (a
 * session on the ACP fallback reports `not-reported`, like `acp`).
 */
async function replayOpenCodeServeSubagent(): Promise<CanonicalRuntimeEvent[]> {
  const replay = await OpenCodeServeReplay.start({ scenario: 'subagent' });
  const promptIds = recordedPromptIds('subagent');
  const adapter = new OpenCodeAdapter({
    getConnections: async () => [
      {
        id: 'opencode',
        name: 'OpenCode',
        command: '/opt/opencode/bin/opencode',
        args: ['acp'],
        enabled: true,
      },
    ],
    // Never started: the replay's server verifies, so the session is native.
    createAcpAdapter: () =>
      ({
        provider: 'opencode',
        metadata: { displayName: 'inner', description: '', capabilities: [] },
        streamEvents: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async () => ({ done: true, value: undefined }),
          }),
        }),
        stopAll: async () => undefined,
      }) as unknown as ProviderAdapterShape,
    nativeEnabled: () => true,
    pool: replayLeaser(replay),
    versionProbe: {
      probe: async () => ({ major: 2, minor: 3, patch: 0, text: '2.3.0' }),
    },
    findBinary: async () => '/opt/opencode/bin/opencode',
    binaryIdentity: async () => 'binary-identity',
    findProjectCode: async () => [],
    launchEnv: async () => ({ TMPDIR: '/replay/tmp' }),
    newMessageId: () => {
      const id = promptIds.shift();
      if (!id) throw new Error('the replay has no more recorded prompt ids');
      return id;
    },
  });
  const events: CanonicalRuntimeEvent[] = [];
  const draining = (async () => {
    for await (const event of adapter.streamEvents()) events.push(event);
  })();
  try {
    await adapter.startSession({
      threadId: 'thread-opencode',
      provider: 'opencode',
      cwd: '/replay/proj',
      metadata: { connectionId: 'opencode' },
    });
    const { turnId } = await adapter.sendTurn({
      threadId: 'thread-opencode',
      input: 'DO_TASK now',
    });
    const deadline = Date.now() + 5_000;
    while (
      !events.some(
        (event) => event.method === 'turn.completed' && event.turnId === turnId,
      )
    ) {
      if (Date.now() > deadline)
        throw new Error('the OpenCode subagent replay did not complete');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await adapter.stopAll();
    await draining;
    await replay.close();
  }
  return events;
}

const DRIVERS: Record<string, Driver> = {
  station: { run: stationAdapterStructural },
  claude: {
    run: replayClaudeCaptures,
    formats: CLAUDE_FORMATS,
  },
  codex: {
    run: replayCodexCollabCaptures,
    formats: CODEX_FORMATS,
  },
  // #2452: the muse cell is declared for `muse serve`; the exec fallback's
  // own claim (it reports `not-reported`, never child work) is checked below.
  muse: {
    run: replayMuseServeCaptures,
  },
  acp: {
    run: async () => [
      ...(await replayAcpLifecycleSubagents()),
      ...(await replayAcpGrokCaptures()),
    ],
    formats: ACP_FORMATS,
  },
  'remote-task': { run: remoteTaskAdapterRun },
  'copilot-sdk': { run: replayCopilotSdkSubagents },
  opencode: { run: replayOpenCodeServeSubagent },
};

/**
 * The child work a replay produced, read exactly as the server projection
 * reads it: `child-work.updated` deltas, plus any legacy `claude-code` task
 * tuple through the contract's one translator (the projection still reads
 * them, for pre-#2457 history). No driver emits one — asserted below — so the
 * translator cannot manufacture a signal here.
 */
function childWorkDeltas(events: CanonicalRuntimeEvent[]): ChildWorkDelta[] {
  return events.flatMap((event) => {
    if (event.method === 'child-work.updated') return [event.delta];
    if (event.method !== 'extension.notification') return [];
    const legacy = childWorkDeltaFromLegacyClaudeTaskNotification(
      event,
      event.threadId,
    );
    return legacy ? [legacy] : [];
  });
}

function itemsOf(delta: ChildWorkDelta): ChildWorkItem[] {
  if (delta.kind === 'snapshot') return delta.running;
  if (delta.kind === 'upsert') return [delta.item];
  return [];
}

function observedSignals(deltas: ChildWorkDelta[]): Set<SubagentSignal> {
  const signals = new Set<SubagentSignal>();
  // Lifecycle is ONE child's start and end: a settle for a key that a
  // snapshot from the same reporter listed as running. Any running snapshot
  // plus any unrelated settle proves nothing about either.
  const listedRunning = new Set(
    deltas.flatMap((delta) =>
      delta.kind === 'snapshot'
        ? delta.running
            .filter(
              (item) =>
                item.reporterThreadId === delta.reporterThreadId &&
                item.producer === delta.producer,
            )
            .map((item) => childWorkKey(item))
        : [],
    ),
  );
  if (
    deltas.some(
      (delta) =>
        delta.kind === 'settle' && listedRunning.has(childWorkKey(delta)),
    )
  ) {
    signals.add('lifecycle');
  }
  for (const delta of deltas) {
    if (delta.kind === 'upsert' && delta.item.progress) {
      signals.add('progress');
    }
    if (
      (delta.kind === 'settle' && delta.usage) ||
      (delta.kind === 'upsert' && delta.item.usage)
    ) {
      signals.add('usage');
    }
    if (
      delta.kind === 'settle' &&
      (delta.result?.summary || delta.result?.handle)
    ) {
      signals.add('result');
    }
    if (
      itemsOf(delta).some((item) => item.depth !== undefined) ||
      (delta.kind === 'settle' && delta.identity?.depth !== undefined)
    ) {
      signals.add('nesting');
    }
  }
  return signals;
}

/**
 * Declared signals the adapter does not yet deliver: registered, tracked gaps
 * rather than passes. Each one is a `test.fails`, so it turns red the moment
 * the signal IS delivered — the cue to delete the entry.
 */
const KNOWN_SIGNAL_GAPS: Record<
  string,
  Partial<Record<SubagentSignal, string>>
> = {};

const ADAPTERS_DIR = new URL('../adapters/', import.meta.url);

/**
 * Whether `source` BUILDS a child-work event: an object literal property
 * `method: 'child-work.updated'` in code, found by parsing the file with the
 * TypeScript compiler. A comment, or the string anywhere else, does not
 * count; either quote style does.
 *
 * An emitter that builds `method` from a named constant is not recognised:
 * this is a structural check of LITERAL method assignments.
 *
 * STRUCTURAL ONLY (#2457 review D3): this proves the module constructs such
 * an event, not that a given replay reached that line at runtime — the
 * drivers publish through adapter-owned queues (Codex replays through its
 * transport), where no per-module spy can see the emit. The runtime half is
 * each driver producing this engine's `child-work.updated` events at all.
 */
function buildsChildWorkEvent(source: string, fileName: string): boolean {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === 'method' &&
      ts.isStringLiteralLike(node.initializer) &&
      node.initializer.text === 'child-work.updated'
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * The adapter modules that can emit child work (see `buildsChildWorkEvent`).
 * A driver's child work can only have come from one of these, which is what
 * ties a cell's `adapterModule` to the code a replay ran (#2457 review V4).
 */
function childWorkEmittingModules(): string[] {
  return readdirSync(ADAPTERS_DIR)
    .filter((name) => name.endsWith('.ts'))
    .filter((name) =>
      buildsChildWorkEvent(
        readFileSync(new URL(name, ADAPTERS_DIR), 'utf8'),
        name,
      ),
    )
    .sort();
}

/**
 * Engines whose emitted child work offers a control its matrix
 * `subagentControl` cell does not declare wired (or the reverse), keyed to
 * the tracking issue. Each is a `test.fails`.
 */
const KNOWN_CONTROL_GAPS: Record<string, string> = {};

/** Every control any delta offers, on an item or a settle's identity. */
function offeredControls(deltas: ChildWorkDelta[]): string[] {
  return deltas.flatMap((delta) => {
    const controls = [
      ...itemsOf(delta).map((item) => item.controls),
      delta.kind === 'settle' ? delta.identity?.controls : undefined,
    ];
    return controls.flatMap((control) =>
      control ? [control.stop ?? 'controls-without-stop'] : [],
    );
  });
}

describe('#2456 child-work conformance tripwire', () => {
  test("the projection's unmapped-engine set is exactly the engines whose declared lifecycle is a known gap", () => {
    const lifecycleGaps = Object.fromEntries(
      Object.entries(KNOWN_SIGNAL_GAPS).flatMap(([key, gaps]) =>
        gaps?.lifecycle ? [[key, gaps.lifecycle]] : [],
      ),
    );
    expect(STATION_UNMAPPED_SUBAGENT_ENGINES).toEqual(lifecycleGaps);
  });

  test('the emitter check reads code, not text: a comment or a stray string is not an emitter; either quote style is', () => {
    const at = 'probe.ts';
    expect(
      buildsChildWorkEvent("// publishes method: 'child-work.updated'\n", at),
    ).toBe(false);
    expect(
      buildsChildWorkEvent("const label = 'child-work.updated';\n", at),
    ).toBe(false);
    expect(
      buildsChildWorkEvent("publish({ kind: 'child-work.updated' });\n", at),
    ).toBe(false);
    expect(
      buildsChildWorkEvent('publish({ method: "child-work.updated" });\n', at),
    ).toBe(true);
    expect(
      buildsChildWorkEvent("publish({ method: 'child-work.updated' });\n", at),
    ).toBe(true);
  });

  test('the modules that emit child work are exactly the declared cells’ adapter modules (structural)', () => {
    const declared = Object.values(ENGINE_CAPABILITY_MATRICES).flatMap(
      (matrix) =>
        matrix.subagentObservability.state === 'declared'
          ? [matrix.subagentObservability.adapterModule]
          : [],
    );
    expect(childWorkEmittingModules()).toEqual([...new Set(declared)].sort());
  });

  test('there is exactly one driver per matrix engine key', () => {
    expect(Object.keys(DRIVERS).sort()).toEqual(
      Object.keys(ENGINE_CAPABILITY_MATRICES).sort(),
    );
  });

  for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
    const cell = matrix.subagentObservability;
    const driver = DRIVERS[key];
    // A control is what a client renders a stop button from, so the emitted
    // child work and the matrix must agree: a `none` cell offers no control
    // on any delta, and a `wired` cell's stop is actually offered.
    const control = matrix.subagentControl;
    const controlTest = KNOWN_CONTROL_GAPS[key] ? test.fails : test;
    controlTest(
      `${key}: emitted controls match subagentControl \`${control.state}\`${
        KNOWN_CONTROL_GAPS[key] ? ` (known gap ${KNOWN_CONTROL_GAPS[key]})` : ''
      }`,
      async () => {
        const runs = [driver.run, ...Object.values(driver.formats ?? {})];
        const stopOffered =
          control.state === 'wired' && control.stop.state === 'available';
        for (const run of runs) {
          const offered = offeredControls(childWorkDeltas(await run()));
          if (stopOffered) {
            expect(offered.length).toBeGreaterThan(0);
          } else {
            expect(offered).toEqual([]);
          }
        }
      },
    );
    if (cell.state === 'none') {
      test(`${key}: declared none — real output emits no child work`, async () => {
        const events = await driver.run();
        // The replay must actually have reached the mapper; an empty stream
        // would pass the assertion below vacuously. Station's driver is the
        // labelled structural exception (no engine output to replay).
        if (key !== 'station') expect(events.length).toBeGreaterThan(0);
        expect(childWorkDeltas(events)).toEqual([]);
      });
      continue;
    }
    test(`${key}: the cell's adapter module exists and is where this engine's child work is emitted`, async () => {
      expect(existsSync(new URL(cell.adapterModule, ADAPTERS_DIR))).toBe(true);
      expect(childWorkEmittingModules()).toContain(cell.adapterModule);
      // The replay really produced child work, for this engine, and (by the
      // emitter-set test below) only a declared cell's module can emit it.
      const emitted = (await driver.run()).filter(
        (event) => event.method === 'child-work.updated',
      );
      expect(emitted.length).toBeGreaterThan(0);
      expect(new Set(emitted.map((event) => event.provider))).toEqual(
        new Set([key]),
      );
    });
    const gaps = KNOWN_SIGNAL_GAPS[key] ?? {};
    const expected = cell.signals.filter((signal) => !gaps[signal]);
    test(`${key}: observed signals are the declared ones, less registered gaps`, async () => {
      const observed = observedSignals(childWorkDeltas(await driver.run()));
      expect([...observed].sort()).toEqual([...expected].sort());
    });
    for (const [format, run] of Object.entries(driver.formats ?? {})) {
      test(`${key} (${format}): this format alone delivers every declared signal`, async () => {
        const observed = observedSignals(childWorkDeltas(await run()));
        expect([...observed].sort()).toEqual([...expected].sort());
      });
    }
    for (const [signal, issue] of Object.entries(gaps)) {
      test.fails(`${key}: delivers declared ${signal} (known gap ${issue})`, async () => {
        const observed = observedSignals(childWorkDeltas(await driver.run()));
        expect(observed.has(signal as SubagentSignal)).toBe(true);
      });
    }
  }

  for (const [format, run] of Object.entries(ACP_LIFECYCLE_FORMATS)) {
    test(`acp (${format}): this lifecycle-only format alone delivers lifecycle`, async () => {
      const observed = observedSignals(childWorkDeltas(await run()));
      expect([...observed]).toEqual(['lifecycle']);
    });
  }

  test('#2452 muse exec fallback: real exec output emits no child work, only its not-reported view', async () => {
    const events = await replayMuseCaptures();
    // The replay must actually have reached the mapper.
    expect(events.some((event) => event.method === 'tool.completed')).toBe(
      true,
    );
    const deltas = childWorkDeltas(events);
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas.every((delta) => delta.kind === 'not-reported')).toBe(true);
    expect(offeredControls(deltas)).toEqual([]);
  });

  test('#2457: no driver emits a pre-contract Claude task tuple', async () => {
    for (const [key, driver] of Object.entries(DRIVERS)) {
      const runs = [driver.run, ...Object.values(driver.formats ?? {})];
      for (const run of runs) {
        const tuples = (await run()).filter(
          (event) =>
            event.method === 'extension.notification' &&
            event.namespace === LEGACY_CLAUDE_TASK_NAMESPACE &&
            (event.type === 'task/registry' || event.type === 'task/settled'),
        );
        expect(tuples, key).toEqual([]);
      }
    }
  });

  test('the Claude task-subagents capture is the two-task shape the claims rest on', async () => {
    const deltas = childWorkDeltas(
      replayClaudeTaskCapture('task-subagents').events,
    );
    const settled = deltas.filter((delta) => delta.kind === 'settle');
    const returned = settled.filter(
      (delta) => delta.result?.source === 'tool-return',
    );
    expect(returned).toMatchObject([
      { result: { source: 'tool-return', summary: 'FOREGROUND DONE' } },
    ]);
    // The foreground tool return enriches the same child after its status updates.
    expect(
      settled.filter((delta) => delta.result?.source !== 'tool-return'),
    ).toHaveLength(4);
    expect(new Set(settled.map((delta) => delta.childId)).size).toBe(2);
    expect(
      deltas.some(
        (delta) =>
          delta.kind === 'snapshot' &&
          delta.running.some((item) => item.depth === 1),
      ),
    ).toBe(true);
  });
});
