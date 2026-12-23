import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  LanguageModelV3,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider';
import {
  type AgentJournal,
  type AgentJournalContext,
  type AgentJournalProtocol,
  type AgentTurnLease,
  createAgentRuntime,
  openSqliteAgentJournal,
  runWithAgentTurn,
} from '@kontourai/agent-runtime';
import { openAtomicCrashPointStore } from '@kontourai/monument/testing';
import { APP_SETTINGS_REGISTRY } from '@kontourai/station-contracts/settings-registry';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  type DurableEngine,
  durableEngines,
} from '../../../__test-utils__/durable-engine-registry.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { registerPostToolInbox } from '../../../services/orchestration/post-tool-inbox.js';
import {
  type AuthorizedTurnCorrelation,
  runWithAuthorizedTurnCorrelation,
} from '../../conversation/authorized-turn-correlation.js';
import type { ITool } from '../../types.js';
import {
  flushDurableAgentMemory,
  persistDurableAuthoredMessage,
} from '../durable-agent-memory.js';

import { waitDurableToolApproval } from '../durable-agent-tools.js';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
const finish = (tool = false): LanguageModelV3StreamPart => ({
  type: 'finish',
  finishReason: {
    unified: tool ? 'tool-calls' : 'stop',
    raw: tool ? 'tool_calls' : 'stop',
  },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
});
async function fixture(
  engine: DurableEngine,
  replay: 'safe' | 'unsafe',
  body: () => Promise<unknown>,
  controls: {
    beforeTool?: () => Promise<boolean>;
    partial?: ReturnType<typeof gate>;
    now?: () => number;
    tools?: ITool[];
    /** Runs the turn as an authorized orchestration turn. */
    correlation?: AuthorizedTurnCorrelation;
  } = {},
) {
  const dir = mkdtempDisposableSync(
    join(tmpdir(), 'native-agent-conformance-'),
  );
  cleanup.push(() => dir.remove());
  const db = new DatabaseSync(join(dir.path, 'journal.sqlite'));
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON',
  );
  cleanup.push(() => db.close());
  const crash = await openAtomicCrashPointStore<
    AgentJournalProtocol,
    AgentJournalContext,
    DatabaseSync
  >({
    open: async (options) =>
      openSqliteAgentJournal({
        database: db,
        participants: options?.participants,
      }),
    dispose: async () => {},
  });
  cleanup.push(() => crash.dispose());
  let dead = false;
  const owner = {
    id: 'first',
    pid: 123,
    identityKind: 'exact' as const,
    birth: 'first',
  };
  const successor = { ...owner, id: 'next', birth: 'next' };
  const liveness = (candidate: { id: string }) =>
    dead && candidate.id === owner.id ? ('dead' as const) : ('live' as const);
  let holdIntent = false;
  const intentEntered = gate();
  const partialSeen = gate();
  const journal: AgentJournal = {
    close: async () => {},
    execute: async (command, context) => {
      if (
        holdIntent &&
        command.type === 'effectPlan' &&
        command.intent.kind === 'tool'
      ) {
        holdIntent = false;
        const held = crash.holdNextCommit();
        void held.entered.then(() => intentEntered.resolve());
      }
      return crash.storage.execute(command, context);
    },
  };
  const runtime = createAgentRuntime({
    journal,
    owner,
    liveness,
    implementation: 'native-conformance/1',
    now: controls.now,
  });
  const key = {
    scopeId: 'native',
    conversationId: 'conversation',
    invocationId: 'turn',
  };
  const lease = await runtime.start({
    key,
    input: 'authored',
    implementation: 'native-conformance/1',
  });
  const storage = new FileMemoryAdapter({ projectHomeDir: dir.path });
  await storage.createConversation({
    id: key.conversationId,
    resourceId: 'assistant',
    userId: 'owner',
    title: 'Conformance',
    metadata: {},
  });
  const calls: unknown[] = [];
  const results: unknown[] = [];
  const raw: LanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'scripted',
    modelId: 'native',
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error('stream required');
    },
    doStream: async (options) => {
      calls.push(options.prompt);
      const afterTool = options.prompt.some(
        (message) => message.role === 'tool',
      );
      const parts: LanguageModelV3StreamPart[] = afterTool
        ? [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 'answer' },
            { type: 'text-delta', id: 'answer', delta: 'DONE' },
            { type: 'text-end', id: 'answer' },
            finish(),
          ]
        : [
            { type: 'stream-start', warnings: [] },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'probe',
              input: '{}',
            },
            finish(true),
          ];
      if (calls.length > 3) throw new Error('Unexpected native model loop');
      return {
        stream: new ReadableStream({
          async start(controller) {
            if (controls.partial && calls.length === 1) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({ type: 'text-start', id: 'partial' });
              controller.enqueue({
                type: 'text-delta',
                id: 'partial',
                delta: 'PARTIAL',
              });
              await controls.partial.promise;
              controller.enqueue({ type: 'text-end', id: 'partial' });
              controller.enqueue(finish());
            } else for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
  const bound = engine.bind(raw);
  const makeAgent = () =>
    bound.createAgent({
      purpose: 'agent-run',
      agentId: 'assistant',
      name: 'Assistant',
      instructions: 'Use probe once.',
      memoryAdapter: storage,
      tools: controls.tools ?? [
        {
          name: 'probe',
          description: 'Probe',
          parameters: z.object({}),
          replay,
          execute: body,
        },
      ],
      hooks: {
        beforeToolCall: controls.beforeTool ?? (async () => true),
        afterToolCall: async (tool) => {
          results.push(tool);
        },
      },
    });
  const within = <T>(work: () => T): T =>
    controls.correlation
      ? runWithAuthorizedTurnCorrelation(controls.correlation, work)
      : work();
  const consume = async (current: AgentTurnLease) =>
    runWithAgentTurn(current, () =>
      within(async () => {
        await persistDurableAuthoredMessage(
          current,
          storage,
          'authored',
          'owner',
        );
        const agent = await makeAgent();
        const response = await agent.streamText('authored', {
          userId: 'owner',
          conversationId: key.conversationId,
        });
        void response.text?.catch(() => {});
        void response.usage?.catch(() => {});
        void response.finishReason?.catch(() => {});
        const chunks = [];
        for await (const chunk of response.fullStream) {
          chunks.push(chunk);
          if (chunk.type === 'text-delta' && chunk.text === 'PARTIAL')
            partialSeen.resolve();
        }
        // Some SDK versions report an error part, others reject the text promise.
        const text = await response.text;
        await response.usage;
        await response.finishReason;
        await flushDurableAgentMemory(current);
        return { text, chunks };
      }),
    );
  return {
    lease,
    armBeforeIntent: () => {
      holdIntent = true;
    },
    intentEntered: intentEntered.promise,
    partialSeen: partialSeen.promise,
    crash,
    db,
    calls,
    results,
    storage,
    consume,
    async recover() {
      dead = true;
      await crash.reopen();
      const next = createAgentRuntime({
        journal,
        owner: successor,
        liveness,
        implementation: 'native-conformance/1',
        now: controls.now,
      });
      const recovered = await next.recover(key);
      if (typeof recovered === 'string')
        throw new Error(`Recovery prerequisite: ${recovered}`);
      return recovered;
    },
  };
}
it('every selectable engine framework has a conformance registry entry', () => {
  const runtime = APP_SETTINGS_REGISTRY.find(
    (setting) => setting.key === 'runtime',
  );
  expect(runtime?.descriptor).toMatchObject({ kind: 'enum' });
  const values =
    runtime?.descriptor.kind === 'enum' ? runtime.descriptor.values : [];
  expect(values.length).toBeGreaterThan(0);
  expect(durableEngines.map((engine) => engine.id)).toEqual(
    expect.arrayContaining([...values]),
  );
});

for (const engine of durableEngines) {
  const framework = engine.id;
  for (const replay of ['safe', 'unsafe'] as const) {
    it(`${framework}: interrupted ${replay} body recovers through the real tool loop`, async () => {
      const entered = gate();
      const release = gate();
      let executions = 0;
      const f = await fixture(engine, replay, async () => {
        executions++;
        if (executions === 1) {
          entered.resolve();
          await release.promise;
        }
        return 'EFFECT';
      });
      const old = f.consume(f.lease).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      cleanup.push(async () => {
        release.resolve();
        await old;
      });
      await Promise.race([
        entered.promise,
        old.then((outcome) => {
          if ('error' in outcome) throw outcome.error;
          throw new Error(
            'The native loop returned before tool entry: ' +
              JSON.stringify(outcome),
          );
        }),
      ]);
      const recovered = await f.recover();
      const answer = await f.consume(recovered);
      expect(answer.text).toBe('DONE');
      expect(executions).toBe(replay === 'safe' ? 2 : 1);
      expect(f.calls).toHaveLength(2);
      const finalPrompt = JSON.stringify(f.calls.at(-1));
      expect(finalPrompt).toContain(
        replay === 'safe' ? 'EFFECT' : 'indeterminate',
      );
      release.resolve();
      await old;
    });
  }
  it(`${framework}: completed model and tool tapes replay without repeating external effects`, async () => {
    let executions = 0;
    const f = await fixture(engine, 'unsafe', async () => {
      executions++;
      return 'EFFECT';
    });
    expect((await f.consume(f.lease)).text).toBe('DONE');
    expect((await f.consume(await f.recover())).text).toBe('DONE');
    expect(executions).toBe(1);
    expect(f.calls).toHaveLength(2);
  });
}

for (const engine of durableEngines) {
  const framework = engine.id;
  it(`${framework}: a crash before tool intent re-enters the native step once`, async () => {
    let effects = 0;
    const f = await fixture(engine, 'unsafe', async () => ++effects);
    f.armBeforeIntent();
    const old = f.consume(f.lease).catch((error) => error);
    await Promise.race([
      f.intentEntered,
      old.then((value) => {
        throw new Error(
          `Native loop returned before the held tool intent: ${String(value)}`,
        );
      }),
    ]);
    expect(effects).toBe(0);
    const recovered = await f.recover();
    await old;
    expect((await f.consume(recovered)).text).toBe('DONE');
    expect(effects).toBe(1);
    expect(f.calls).toHaveLength(2);
  });
  it(`${framework}: mid-stream crash retains aborted output and refuses provider redispatch`, async () => {
    const release = gate();
    const f = await fixture(engine, 'unsafe', async () => 'unused', {
      partial: release,
    });
    const old = f.consume(f.lease).catch((error) => error);
    cleanup.push(async () => {
      release.resolve();
      await old;
    });
    await f.partialSeen;
    const recovered = await f.recover();
    await expect(f.consume(recovered)).rejects.toThrow(/INDETERMINATE|BUSY/);
    expect(f.calls).toHaveLength(1);
    const effect = await recovered.effect({
      type: 'effectRead',
      id: 'model:0',
    });
    expect(effect.effect.attempts[0]).toMatchObject({
      state: 'aborted',
      output: null,
    });
    expect(effect.effect.attempts[0]?.partials.join('')).toContain('PARTIAL');
    release.resolve();
    await old;
  });
  for (const approvalTimeout of [undefined, 900_000])
    it(`${framework}: ${approvalTimeout ?? 'default'} approval timeout survives a two-minute restart and needs one explicit answer`, async () => {
      vi.stubEnv(
        'STATION_DURABLE_APPROVAL_TIMEOUT_MS',
        approvalTimeout === undefined ? undefined : String(approvalTimeout),
      );
      let now = 1_000;
      const asked = gate();
      const askedAgain = gate();
      const answer = gate();
      let effects = 0;
      const requests: Array<{ id: string; remaining: number }> = [];
      const f = await fixture(engine, 'unsafe', async () => ++effects, {
        now: () => now,
        beforeTool: () =>
          waitDurableToolApproval('volatile', 60_000, async (id, remaining) => {
            requests.push({ id, remaining });
            if (requests.length === 1) asked.resolve();
            else askedAgain.resolve();
            await answer.promise;
            return true;
          }),
      });
      const old = f.consume(f.lease).catch((error) => error);
      cleanup.push(async () => {
        answer.resolve();
        await old;
      });
      await Promise.race([
        asked.promise,
        old.then((value) => {
          throw new Error(
            'Native loop completed without requesting approval: ' +
              String(value),
          );
        }),
      ]);
      expect(requests[0]?.remaining).toBe(approvalTimeout ?? 600_000);
      vi.stubEnv('STATION_DURABLE_APPROVAL_TIMEOUT_MS', '60000');
      now += 120_000;
      const recovered = await f.recover();
      const next = f.consume(recovered);
      await Promise.race([
        askedAgain.promise,
        next.then(() => {
          throw new Error(
            'Recovery completed without an explicit approval answer',
          );
        }),
      ]);
      expect(effects).toBe(0);
      expect(requests[1]?.id).toBe(requests[0]?.id);
      expect(requests[1]?.remaining).toBe(
        (approvalTimeout ?? 600_000) - 120_000,
      );
      answer.resolve();
      expect((await next).text).toBe('DONE');
      await old;
      expect(effects).toBe(1);
    });
}

// Engine-specific expectation, declared by the registry entry: only an engine
// that accepts a native tool body it may fail to decorate supplies one.
for (const engine of durableEngines) {
  const undecoratable = engine.undecoratableTool;
  if (!undecoratable) continue;
  it(`${engine.id}: refuses a native tool whose body cannot be decorated with the durable port`, async () => {
    let executions = 0;
    const native = undecoratable(async () => {
      executions++;
      return 'EFFECT';
    });
    const f = await fixture(engine, 'unsafe', async () => 'unused', {
      tools: [native.tool],
    });
    await expect(f.consume(f.lease)).rejects.toBeInstanceOf(native.refusal);
    expect(f.calls).toHaveLength(0);
    expect(executions).toBe(0);
  });
}

/**
 * Known gaps, by engine. Strands has no post-tool steering (#6828).
 */
const STEER_GAPS: Readonly<Record<string, string>> = { strands: '#6828' };

for (const engine of durableEngines) {
  const name = `${engine.id}: a post-tool steer is staged with the durable turn and stored once at its flush`;
  const gap = STEER_GAPS[engine.id];
  if (gap) {
    it.skip(`${name} (known gap: ${gap})`, () => {});
    continue;
  }
  it(name, async () => {
    const steer = 'STEER_TEXT from the person';
    const correlation = {
      accountId: 'owner',
      sessionId: 'conversation',
      turnId: 'turn',
      correlationId: 'durable-steer',
    };
    const f = await fixture(engine, 'unsafe', async () => 'EFFECT', {
      correlation,
    });
    let offered = false;
    const storedAtDispatch: boolean[] = [];
    const unregister = registerPostToolInbox({
      owns: (sessionId, turnId) =>
        sessionId === correlation.sessionId && turnId === correlation.turnId,
      deliver: (_sessionId, _turnId, inject) => {
        if (offered) return;
        offered = true;
        inject({
          key: 'steer-1',
          text: steer,
          canDispatch: () => true,
          onNotDispatched: () => {},
          onUnconfirmed: () => {},
          onDispatched: async (persistMemory) => {
            await persistMemory();
            const stored = await f.storage.getMessages('owner', 'conversation');
            storedAtDispatch.push(JSON.stringify(stored).includes(steer));
          },
        });
      },
    });
    cleanup.push(unregister);
    expect((await f.consume(f.lease)).text).toBe('DONE');
    expect(JSON.stringify(f.calls.at(-1))).toContain(steer);
    // Staged, not written, while the turn runs.
    expect(storedAtDispatch).toEqual([false]);
    const stored = await f.storage.getMessages('owner', 'conversation');
    expect(
      stored.filter((message) => JSON.stringify(message).includes(steer)),
    ).toEqual([
      expect.objectContaining({
        id: 'inbox-steer:conversation:steer-1',
        role: 'user',
      }),
    ]);
  });
}
