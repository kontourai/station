// @vitest-environment node
/**
 * What waits while Station is off goes on by itself after the next start,
 * over real processes: the built server, killed hard and started again on the
 * same home, with a stand-in for Claude Code that contacts nobody.
 */
import {
  type ChildProcess,
  execFile,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { scaleLivenessMs } from '../../../../scripts/lib/liveness-scale.mjs';
import {
  closeFixtureServer,
  startOllamaFixture,
} from '../../../../tests/helpers/ollama-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  createSchedulerLedger,
  type StoredSchedulerJob,
} from '../../../services/scheduling/scheduler-ledger.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
// Inside the checkout (and git-ignored as dist-server-*), so the bundle's
// external packages resolve from the checkout's node_modules.
const buildDir = join(
  repoRoot,
  `dist-server-waiting-work-${process.pid}-${randomUUID().slice(0, 8)}`,
);
const BUILD_TIMEOUT_MS = scaleLivenessMs(120_000);
const BOOT_TIMEOUT_MS = scaleLivenessMs(120_000);
const makeTempDir = trackTempDirs({
  base: process.env.STATION_VITEST_HOST_TMPDIR ?? tmpdir(),
});
const children = new Set<ChildProcess>();

beforeAll(async () => {
  await promisify(execFile)(process.execPath, ['esbuild.config.mjs'], {
    cwd: repoRoot,
    env: { ...process.env, STATION_BUILD_SERVER_DIR: buildDir },
    timeout: BUILD_TIMEOUT_MS,
    windowsHide: true,
  });
}, BUILD_TIMEOUT_MS + 10_000);

/** As a power cut ends it: nothing is finished, saved or said. */
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGKILL');
  await gone;
}

afterEach(async () => {
  await Promise.all([...children].map(kill));
  children.clear();
});
afterAll(() => rmSync(buildDir, { recursive: true, force: true }));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

interface Told {
  session: string;
  resumed: string | null;
  text: string;
}

function station() {
  const root = makeTempDir('svw-');
  const home = join(root, 'home');
  ensureStationHomeSchemaSync(home);
  const engine = join(root, 'bin', 'claude');
  mkdirSync(dirname(engine));
  copyFileSync(join(here, 'fixtures', 'stand-in-claude.mjs'), `${engine}.mjs`);
  // Started by its name, as an installed program is.
  writeFileSync(
    engine,
    `#!/bin/sh\nexec "${process.execPath}" "${engine}.mjs" "$@"\n`,
  );
  chmodSync(engine, 0o755);
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), JSON.stringify(value));
  };
  write('config/app.json', {
    defaultModel: '',
    builtinAgentEngineConnectionId: null,
    attachedSessionsOutsideProjects: false,
    telemetryTier: { kontour: 'off', operator: 'off' },
    agentConnections: {
      claude: {
        name: 'Claude Code',
        enabled: true,
        config: { binaryPath: engine, provideSkills: [], useAppHome: false },
      },
    },
  });
  // Claude Code was added in Customize.
  write('config/agent-registry.json', {
    version: 2,
    revision: 1,
    engineConnections: [{ id: 'claude', source: { kind: 'native' } }],
    defaultAgents: [
      { id: 'station', kind: 'station' },
      {
        id: 'claude',
        kind: 'engine-connection',
        engineConnectionId: 'claude',
      },
    ],
  });
  /** An agent of Station's own engine, answered by this model server. */
  const ownEngine = (origin: string, model: string) => {
    write('config/providers.json', [
      {
        id: 'stand-in-model',
        type: 'ollama',
        name: 'Stand-in model',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: origin, defaultModel: model },
      },
    ]);
    write('agents/helper/agent.json', {
      name: 'Helper',
      prompt: 'Help.',
      model,
      execution: { modelConnectionId: 'stand-in-model', modelId: model },
    });
  };
  write('agents/helper/agent.json', {
    name: 'Helper',
    prompt: 'Help.',
    execution: { agentConnectionId: 'claude' },
  });

  const start = async () => {
    const env: NodeJS.ProcessEnv = {};
    // Nothing of this computer's own Station, engines or sign-ins.
    for (const [key, value] of Object.entries(process.env))
      if (!/^(STATION|OTEL|CLAUDE|ANTHROPIC|CODEX|OPENAI)_|^PORT$/.test(key))
        env[key] = value;
    const own = (name: string) => {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      return path;
    };
    const child = spawn(
      process.execPath,
      [join(buildDir, 'command-station.js')],
      {
        env: {
          ...env,
          HOME: own('user'),
          USER: 'station-test',
          LOGNAME: 'station-test',
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          CLAUDE_CONFIG_DIR: own('claude-config'),
          CODEX_HOME: own('codex-home'),
          STATION_HOME: home,
          STATION_HOST: '127.0.0.1',
          PORT: String(await freePort()),
          STATION_TEMP_ROOT: own('temp-root'),
          STATION_OWNED_PROCESS_REGISTRY: join(root, 'owned-processes'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      } satisfies SpawnOptions,
    );
    children.add(child);
    let output = '';
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-64 * 1024);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    return {
      kill: () => kill(child),
      /** Its log; throws when it ended by itself. */
      output: () => {
        if (child.exitCode !== null) throw new Error(`it ended:\n${output}`);
        return output;
      },
    };
  };

  const told = (): Told[] => {
    const log = join(root, 'bin', 'stand-in-claude.jsonl');
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  };
  const scheduler = <T>(
    use: (ledger: ReturnType<typeof createSchedulerLedger>) => T,
  ): T => {
    const ledger = createSchedulerLedger({
      directory: join(home, 'scheduler'),
    });
    try {
      return use(ledger);
    } finally {
      ledger.close();
    }
  };
  return {
    start,
    told,
    ownEngine,
    /** An automation that was due while Station was off. */
    overdue: (name: string, prompt: string, target: object) =>
      scheduler((ledger) => {
        const at = new Date(Date.now() - 90 * 60_000).toISOString();
        expect(
          ledger.create({
            name,
            prompt,
            target,
            schedule: { kind: 'cron', expr: '* * * * *', timezone: 'UTC' },
            enabled: true,
            createdAt: at,
            createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
          } as unknown as StoredSchedulerJob),
        ).toMatchObject({ kind: 'created' });
      }),
    pause: (name: string) =>
      scheduler((ledger) => ledger.update(name, { enabled: false })),
    runs: (name: string) =>
      scheduler((ledger) => {
        const logs = ledger.logs(name);
        if (logs.kind !== 'available') throw new Error(logs.kind);
        return logs.value;
      }),
    /** One row, read beside the running Station. */
    query: <T>(sql: string): T | undefined => {
      const path = join(home, 'data', 'orchestration.sqlite');
      if (!existsSync(path)) return undefined;
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database.prepare(sql).get() as T | undefined;
      } catch {
        // Its tables aren't there yet.
        return undefined;
      } finally {
        database.close();
      }
    },
    store: <T>(use: (store: EventStore, database: string) => T): T => {
      const database = join(home, 'data', 'orchestration.sqlite');
      const store = new EventStore(database);
      try {
        return use(store, database);
      } finally {
        store.close();
      }
    },
  };
}

async function eventually<T>(
  what: string,
  read: () => T | undefined | false,
  output: () => string,
): Promise<T> {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  for (;;) {
    const value = read();
    if (value) return value;
    const seen = output();
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${what}\n${seen}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

// The stand-in is started through a shell script.
describe.skipIf(process.platform === 'win32')('after a hard stop', () => {
  test(
    'an overdue automation, a waiting message and a check-back all go on by themselves',
    async () => {
      const own = station();
      own.overdue('morning', 'WORK first', {
        kind: 'dedicated',
        agent: 'helper',
      });
      const first = await own.start();
      await eventually(
        'the first run to end',
        () => own.runs('morning').length > 0,
        first.output,
      );
      await first.kill();
      own.pause('morning');
      // Overdue at the start, it ran with that start and not a minute later.
      expect(own.runs('morning')).toMatchObject([{ success: true }]);

      const conversationId = own.store((store, database) => {
        const conversation = new DatabaseSync(database)
          .prepare(
            'SELECT conversation_id FROM orchestration_conversation_sessions',
          )
          .get() as { conversation_id: string };
        const id = conversation.conversation_id;
        expect(
          store.threadInboxStore().submit({
            conversationId: id,
            clientTurnId: 'waiting-message',
            payload: {
              message: 'WORK message',
              actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            },
            now: Date.now(),
          }),
        ).toMatchObject({ kind: 'accepted' });
        expect(
          store.agentScheduleStore().insertWakeUp({
            conversationId: id,
            sessionId: id,
            actor: {
              userId: LOCAL_OPERATOR_PRINCIPAL_ID,
              attribution: 'verified-bound',
            },
            caller: {
              assurance: 'bound',
              sessionId: id,
              conversationId: id,
              principal: {
                id: LOCAL_OPERATOR_PRINCIPAL_ID,
                elevationEligible: true,
              },
            },
            note: 'WORK check-back',
            dueAtMs: Date.now() - 1_000,
            state: 'pending',
            now: Date.now(),
          }),
        ).toMatchObject({ note: 'WORK check-back' });
        return id;
      });
      own.overdue('evening', 'WORK automation', {
        kind: 'conversation',
        conversationId,
      });

      const second = await own.start();
      const went = () =>
        ['WORK message', 'WORK check-back', 'WORK automation'].filter((work) =>
          own.told().some(({ text }) => text.includes(work)),
        );
      await eventually(
        'the work that waited',
        () => went().length === 3 && own.runs('evening').length > 0,
        () => `went: ${went().join(', ')}\n${second.output()}`,
      );
      own.pause('evening');
      expect(own.runs('evening').at(0)).toMatchObject({ success: true });
      // One engine conversation, from the first message to the last.
      expect(new Set(own.told().map(({ session }) => session)).size).toBe(1);
    },
    BOOT_TIMEOUT_MS * 3,
  );

  test.each([
    { left: 'with what resumes it', resumes: true },
    { left: 'as an older Station left it, without', resumes: false },
  ])(
    'a chat cut off in its first turn goes on: $left',
    async ({ resumes }) => {
      const own = station();
      own.overdue('morning', 'ASK first', {
        kind: 'dedicated',
        agent: 'helper',
      });
      const first = await own.start();
      const conversationId = await eventually(
        'the question of the first turn',
        () =>
          own.query<{ thread_id: string }>(
            "SELECT thread_id FROM orchestration_events WHERE method = 'request.opened'",
          )?.thread_id,
        first.output,
      );
      await first.kill();
      own.pause('morning');
      own.store((store, database) => {
        if (!resumes)
          new DatabaseSync(database).exec(
            'UPDATE provider_session_state SET resume_cursor = NULL',
          );
        store.threadInboxStore().submit({
          conversationId,
          clientTurnId: 'waiting-message',
          payload: {
            message: 'WORK message',
            actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
          },
          now: Date.now(),
        });
      });

      const second = await own.start();
      const answered = await eventually(
        'the message after the hard stop',
        () => own.told().find(({ text }) => text.includes('WORK message')),
        second.output,
      );
      const [asked] = own.told();
      if (resumes) expect(answered.resumed).toBe(asked?.session);
      else {
        // The engine's own conversation can't be found again: a new one gets
        // what was said.
        expect(answered.resumed).toBeNull();
        expect(answered.text).toContain('ASK first');
      }
      await eventually(
        'its answer',
        () =>
          own.query(
            "SELECT 1 FROM orchestration_events WHERE method = 'turn.completed'",
          ),
        second.output,
      );
      expect(
        own.query(
          "SELECT payload FROM orchestration_events WHERE method = 'runtime.error'",
        ),
      ).toBeUndefined();
    },
    BOOT_TIMEOUT_MS * 3,
  );

  test(
    "a chat of Station's own engine, cut off in an answer, goes on",
    async () => {
      const own = station();
      const asked: string[] = [];
      const model = await startOllamaFixture(
        'stand-in:latest',
        undefined,
        'A title',
        (stream, body) => {
          asked.push(JSON.stringify((body as { messages: unknown }).messages));
          // The first answer is cut off in the middle.
          if (asked.length === 1) stream.text('HALF an answer');
          else {
            stream.text('A whole answer');
            stream.finish();
          }
        },
      );
      try {
        own.ownEngine(model.origin, model.model);
        own.overdue('morning', 'WORK first', {
          kind: 'dedicated',
          agent: 'helper',
        });
        const first = await own.start();
        const conversationId = await eventually(
          'half of the first answer',
          () =>
            own.query<{ thread_id: string }>(
              "SELECT thread_id FROM orchestration_events WHERE method = 'content.text-delta'",
            )?.thread_id,
          first.output,
        );
        await first.kill();
        own.pause('morning');
        own.store((store) =>
          store.threadInboxStore().submit({
            conversationId,
            clientTurnId: 'waiting-message',
            payload: {
              message: 'WORK message',
              actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            },
            now: Date.now(),
          }),
        );
        const second = await own.start();
        const count = (method: string) =>
          own.query<{ n: number }>(
            `SELECT count(*) AS n FROM orchestration_events WHERE method = '${method}'`,
          )?.n;
        await eventually(
          'the answer to the message that waited',
          () => count('turn.completed') === 1,
          second.output,
        );
        // Half an answer isn't finished or asked for again behind anybody's
        // back: that turn is over, and its run says that it doesn't know.
        expect(count('turn.aborted')).toBe(1);
        expect(own.runs('morning').at(0)).toMatchObject({
          success: false,
          state: 'indeterminate',
        });
        // The chat knows what was said before.
        expect(asked).toHaveLength(2);
        expect(asked[1]).toContain('WORK first');
        expect(asked[1]).toContain('WORK message');
      } finally {
        await closeFixtureServer(model.server);
      }
    },
    BOOT_TIMEOUT_MS * 3,
  );
});
