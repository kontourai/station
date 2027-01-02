import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { basename, delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import type {
  OrchestrationConversationEventWindow,
  OrchestrationSessionDetail,
  OrchestrationSessionEventPage,
} from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type {
  DelegatedTaskFollowUpHandle,
  DelegatedTaskHandle,
  DelegatedTaskSnapshot,
  ForegroundMessageInput,
  ForegroundMessageReceipt,
} from '@kontourai/station-sdk/client';
import { expect } from '@playwright/test';
import {
  e2eOperatorAuthorizationHeaders,
  readE2EOperatorCredential,
} from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  createRepository,
  type LiveStation,
  prepareLiveStationBuild,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import {
  closeFixtureServer,
  type OllamaFixtureStream,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { pairBrowser } from './live/helpers/station-instance.mjs';

const execFileAsync = promisify(execFile);
const MODEL = 'native-restart-fixture:latest';
const REPLY = 'The restart fixture retained the conversation.';
const PROMPTS = [
  'Remember the exact token COPPER-574 in this Project.',
  'Repeat the token I gave you in the previous turn.',
  'After the server restart, which token and Project are we discussing?',
] as const;

interface ModelMessage {
  role?: string;
  content?: string | Array<{ text?: string }>;
}
interface ModelRequest {
  messages?: ModelMessage[];
}

type ConversationResumeReceipt = ForegroundMessageReceipt & {
  currentSessionId: string;
  status: 'dispatched';
};
function textOf(message: ModelMessage): string {
  return typeof message.content === 'string'
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? '').join('\n');
}
async function api<T>(
  live: LiveStation,
  path: string,
  method = 'GET',
  data?: unknown,
): Promise<T> {
  const response = await fetch(`${live.api}${path}`, {
    method,
    headers: {
      ...e2eOperatorAuthorizationHeaders(readE2EOperatorCredential(live.home)),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json();
  // Keep only the bounded error fields from this controlled API exchange;
  // credentials, request headers, and full runtime records are never logged.
  const error = JSON.stringify({
    code: body?.code ?? body?.error?.code,
    message:
      typeof body?.error === 'string' ? body.error : body?.error?.message,
  }).slice(0, 2_000);
  expect(
    response.ok,
    `${method} ${path}: HTTP ${response.status} ${error}`,
  ).toBe(true);
  return body as T;
}
async function completed(
  live: LiveStation,
  handle:
    | Pick<ForegroundMessageReceipt, 'sessionId' | 'providerTurnId'>
    | DelegatedTaskFollowUpHandle
    | DelegatedTaskHandle
    | Pick<OrchestrationConversationEventWindow, 'currentSessionId'>,
  prompt: string,
) {
  const sessionId =
    'currentSessionId' in handle ? handle.currentSessionId : handle.sessionId;
  expect(sessionId).toBeTruthy();
  let events: CanonicalRuntimeEvent[] = [];
  await expect
    .poll(
      async () => {
        events = (
          await api<{ data: CanonicalRuntimeEvent[] }>(
            live,
            `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/events`,
          )
        ).data;
        const started = events.find(
          (event) => event.method === 'turn.started' && event.prompt === prompt,
        );
        const turnId =
          'providerTurnId' in handle ? handle.providerTurnId : started?.turnId;
        return (
          Boolean(turnId) &&
          started?.turnId === turnId &&
          events.some(
            (event) =>
              event.method === 'turn.completed' && event.turnId === turnId,
          )
        );
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  return events;
}

async function cli(live: LiveStation, args: string[]): Promise<string> {
  const command =
    process.platform === 'win32'
      ? ([
          process.execPath,
          ['--import', 'tsx', 'scripts/station-cli.ts', ...args],
        ] as const)
      : (['./station', args] as const);
  const { stdout } = await execFileAsync(
    command[0],
    [...command[1], '--json', `--api-base=${live.api}`, `--model=${MODEL}`],
    {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
        STATION_ROOT: stationRootForLiveHome(live.home),
        STATION_HOME: live.home,
        STATION_API_CREDENTIAL: readE2EOperatorCredential(live.home),
      },
    },
  );
  return stdout;
}

function delegationResult<
  T extends DelegatedTaskHandle | ConversationResumeReceipt,
>(stdout: string, kind: 'create' | 'continue'): T {
  const result = JSON.parse(stdout) as { ok: boolean; kind: string; data: T };
  expect(result.ok).toBe(true);
  expect(result.kind).toBe(`delegate.${kind}`);
  expect(result.data.status).toBe('dispatched');
  if (kind === 'create') {
    expect('taskId' in result.data && result.data.taskId).toBeTruthy();
  } else {
    expect(
      'providerTurnId' in result.data && result.data.providerTurnId,
    ).toBeTruthy();
    expect(result.data).not.toHaveProperty('taskId');
  }
  expect(result.data.currentSessionId).toBeTruthy();
  return result.data;
}

test('delegated Chat preserves one unknown outcome through a same-home restart', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(600_000);
  const live = await allocateLiveStation('station-unknown-', 'chat-unknown');
  const root = stationRootForLiveHome(live.home);
  const project = join(root, 'project');
  const streams: OllamaFixtureStream[] = [];
  let calls = 0;
  const fixture = await startOllamaFixture(
    MODEL,
    () => calls++,
    undefined,
    (stream) => {
      stream.text('');
      streams.push(stream);
    },
  );
  const lifecycle = { deterministicReadiness: false };
  try {
    await createRepository(project, 'main');
    await prepareLiveStationBuild(live, process.env);
    await startStation(live, false, {
      ...lifecycle,
      logFile: testInfo.outputPath('before.log'),
    });
    await api(live, '/api/connections', 'POST', {
      id: 'observation-model',
      kind: 'model',
      type: 'ollama',
      name: 'Observation fixture',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: fixture.origin, defaultModel: MODEL },
      status: 'ready',
      prerequisites: [],
    });
    await api(live, '/api/projects', 'POST', {
      slug: 'observation-project',
      name: 'Observation Project',
      workingDirectory: project,
    });
    await api(live, '/agents', 'POST', {
      slug: 'observation-agent',
      name: 'Observation Agent',
      prompt: 'Answer briefly.',
      execution: { modelConnectionId: 'observation-model', modelId: MODEL },
    });
    await expect
      .poll(
        async () => {
          const catalog = await api<{
            catalogState?: string;
            data: EnrichedAgentProjection[];
          }>(live, '/api/agents');
          return (
            catalog.catalogState !== 'reconciling' &&
            catalog.data.some(
              (agent) =>
                agent.slug === 'observation-agent' && agent.available !== false,
            )
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await pairBrowser(page, {
      home: live.home,
      serverPort: live.serverPort,
      uiOrigin: live.ui,
    });
    const start = async (prompt: string) => {
      const previous = streams.length;
      const deadline = Date.now() + 30_000;
      const delegate = async (): Promise<string> => {
        try {
          return await cli(live, [
            'delegate',
            '--agent=observation-agent',
            '--project=observation-project',
            prompt,
          ]);
        } catch (error) {
          // Station can refresh its Agents once more after setup. It refuses
          // the request before starting any work, so only this refusal is
          // safe to ask again.
          if (
            !String(error).includes('Agent catalog is refreshing') ||
            Date.now() > deadline
          )
            throw error;
          expect(streams).toHaveLength(previous);
          await delay(500);
          return delegate();
        }
      };
      const handle = delegationResult<DelegatedTaskHandle>(
        await delegate(),
        'create',
      );
      await expect
        .poll(() => streams.length, { timeout: 30_000 })
        .toBe(previous + 1);
      return { handle, stream: streams[previous]! };
    };
    const control = async (prompt: string) => {
      const { handle, stream } = await start(prompt);
      stream.text(REPLY);
      stream.finish();
      await completed(live, handle, prompt);
    };
    await control('Check the first response.');
    const prompt = 'Read the design.';
    const { handle, stream } = await start(prompt);
    const id = encodeURIComponent(handle.sessionId);
    const path = `/api/orchestration/sessions/${id}`;
    const read = async () =>
      (await api<{ data: OrchestrationSessionDetail }>(live, path)).data;
    const started = (await read()).events.find(
      (e) => e.method === 'turn.started' && e.prompt === prompt,
    );
    expect(started).toMatchObject({
      dispatchOrigin: 'delegation',
      threadId: handle.sessionId,
      turnId: expect.any(String),
      invocationId: expect.any(String),
    });
    const turnId = started!.turnId!;
    const invocationId = started!.invocationId!;
    const destination = `${live.ui}/?dock=open&chat=${encodeURIComponent(handle.conversationId)}`;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(destination);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect(transcript).toContainText(prompt, { timeout: 30_000 });
    const partial = 'Partial answer for the design.';
    stream.text(partial);
    await expect(transcript).toContainText(partial);
    // Refuse just this accepted turn's completion in the disposable Station.
    // Leave the warning, loss receipt and all other events writable.
    const db = new DatabaseSync(
      join(live.home, 'data', 'orchestration.sqlite'),
      { timeout: 5000 },
    );
    let boundaryId: string;
    try {
      const rows = db
        .prepare(
          "SELECT boundary_id FROM orchestration_turn_boundaries WHERE purpose='turn' AND state='accepted' AND thread_id=? AND provider_turn_id=?",
        )
        .all(handle.sessionId, turnId);
      expect(rows).toHaveLength(1);
      boundaryId = String(rows[0]!.boundary_id);
      db.exec('CREATE TABLE fixture_finish(thread TEXT, turn TEXT)');
      db.prepare('INSERT INTO fixture_finish VALUES(?,?)').run(
        handle.sessionId,
        turnId,
      );
      db.exec(`CREATE TRIGGER refuse_fixture_completion BEFORE INSERT ON orchestration_events
        WHEN NEW.method='turn.completed' AND EXISTS (SELECT 1 FROM fixture_finish WHERE thread=NEW.thread_id AND turn=NEW.turn_id)
        BEGIN SELECT RAISE(ABORT,'fixture completion refused'); END;`);
      stream.finish();
      await expect
        .poll(
          async () =>
            (await read()).events.some(
              (e) =>
                e.method === 'runtime.warning' &&
                e.code === 'adapter-event-stream-interrupted',
            ),
          { timeout: 30_000 },
        )
        .toBe(true);
    } finally {
      db.exec(
        'DROP TRIGGER IF EXISTS refuse_fixture_completion; DROP TABLE IF EXISTS fixture_finish;',
      );
      db.close();
    }
    const warning =
      'Station could not record how this turn ended. Check the result before sending more work.';
    const verify = async (phase: string) => {
      const detail = await read();
      const { data } = await api<{
        data: OrchestrationSessionDetail['session'][];
      }>(live, '/api/orchestration/sessions/read-model');
      const row = data.find((item) => item.threadId === handle.sessionId);
      expect(row).toBeDefined();
      const summaries = [detail.session, row!];
      const { data: history } = await api<{
        data: OrchestrationSessionEventPage;
      }>(live, `${path}/event-page?afterSequence=0&limit=100`);
      expect(history.hasMore).toBe(false);
      const { data: run } = await api<{ data: unknown }>(
        live,
        `/api/orchestration/runs/${id}`,
      );
      expect
        .soft(run)
        .toMatchObject({ status: 'outcome_unknown', retryEligible: false });
      const lost = { boundaryId, providerTurnId: turnId, invocationId };
      for (const summary of [...summaries, history.session]) {
        expect.soft(summary.lifecycleState).toBe('blocked');
        expect.soft(summary.hasActiveTurn).toBe(false);
        expect.soft(summary.turnObservationLost).toMatchObject(lost);
        expect.soft(summary.blockedReason).toContain('Check the result');
        expect.soft(summary.conversationActivity?.openTurn).toBeUndefined();
      }
      const events = history.events.map(({ event }) => event);
      const receipts = events.filter(
        (event) =>
          event.method === 'session.state-changed' && event.turnObservationLost,
      );
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        turnId,
        invocationId,
        turnObservationLost: lost,
      });
      expect(events.filter((e) => e.method === 'turn.started')).toHaveLength(1);
      expect(
        events.some(
          (e) =>
            e.method === 'session.state-changed' && e.interruptedTurnBoundary,
        ),
      ).toBe(false);
      expect(
        events.filter((e) =>
          ['turn.completed', 'turn.aborted', 'runtime.error'].includes(
            e.method,
          ),
        ),
      ).toHaveLength(0);
      expect(
        events.some(
          (e) => e.method === 'content.text-delta' && e.delta === partial,
        ),
      ).toBe(true);
      expect(
        detail.events.some((e) => e.eventId === receipts[0]!.eventId),
      ).toBe(true);
      await expect(transcript).toContainText(partial, { timeout: 30_000 });
      await expect.soft(transcript).toContainText(warning);
      await expect
        .soft(page.getByRole('button', { name: /^Details — Blocked/ }))
        .toBeVisible();
      const attention = page
        .getByRole('main')
        .getByRole('region', { name: /^Needs you/ });
      await expect
        .soft(
          attention.getByRole('button', {
            name: `Answer: ${prompt}`,
            exact: true,
          }),
        )
        .toBeVisible();
      const chatRow = page
        .getByRole('complementary', { name: 'Chats' })
        .getByRole('region', { name: /^Needs you/ })
        .getByTestId('inbox-row')
        .filter({ hasText: prompt });
      await expect.soft(chatRow).toHaveAttribute('data-status-rung', 'blocked');
      await expect.soft(chatRow).toContainText('Blocked');
      // The resting dock is too short for a rail. Resize it as a reader would
      // so the prompt, partial response and keyboard target all fit.
      const handleBox = await page
        .getByRole('separator', { name: 'Resize chat dock', exact: true })
        .boundingBox();
      if (!handleBox) throw new Error('Chat dock resize handle is missing');
      const x = handleBox.x + handleBox.width / 2;
      await page.mouse.move(x, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, 330, { steps: 5 });
      await page.mouse.up();
      await expect(
        page.getByRole('navigation', { name: 'Conversation turns' }),
      ).toBeVisible();
      const tick = page
        .getByRole('navigation', { name: 'Conversation turns' })
        .getByRole('button', { name: /Read the design.*Outcome unknown/ });
      await expect(tick).toBeVisible();
      await tick.focus();
      await expect(tick).toBeFocused();
      const preview = page
        .getByRole('tooltip')
        .filter({ hasText: 'Outcome unknown' });
      await expect(preview).toBeVisible();
      await tick.press('Escape');
      await expect(preview).toBeHidden();
      await expect(tick).toBeFocused();
      await expect
        .soft(transcript.getByText(partial, { exact: true }))
        .toHaveCount(1);
      await expect
        .soft(
          transcript.getByRole('button', {
            name: /^(Continue|Retry|Send again)$/,
          }),
        )
        .toHaveCount(0);
      await expect
        .soft(page.getByRole('button', { name: 'Stop', exact: true }))
        .toHaveCount(0);
      expect.soft(calls).toBe(2);
      const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
      if (directory) {
        const file = `unknown-${phase}.png`;
        await page.locator('#chat-dock').screenshot({
          path: testInfo.outputPath(file),
          animations: 'disabled',
        });
        copyFileSync(testInfo.outputPath(file), join(directory, file));
      }
      return receipts[0]!.eventId;
    };
    const receipt = await verify('before');
    // Start the reader cold after restart, with the same paired browser.
    await page.goto('about:blank');
    await stopStation(live);
    await startStation(live, false, {
      ...lifecycle,
      logFile: testInfo.outputPath('after.log'),
    });
    await page.goto(destination);
    expect(await verify('after')).toBe(receipt);
    await control('Check the last response.');
    expect(calls).toBe(3);
  } finally {
    try {
      await stopStation(live);
      rmSync(root, { recursive: true, force: true });
    } finally {
      await closeFixtureServer(fixture.server);
    }
  }
});

const restartProfiles = (['voltagent', 'strands'] as const).flatMap(
  (runtimeFramework) =>
    (['foreground', 'delegated'] as const).map((origin) => ({
      runtimeFramework,
      origin,
    })),
);
for (const { runtimeFramework, origin } of restartProfiles) {
  test.describe(`${runtimeFramework}/${origin}`, () => {
    let active: LiveStation | undefined;
    let fixtureServer: Server | null = null;
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterEach(async ({}, testInfo) => {
      testInfo.setTimeout(180_000);
      let stopFailure: unknown;
      try {
        if (active) await stopStation(active);
      } catch (error) {
        stopFailure = error;
      }
      await closeFixtureServer(fixtureServer);
      fixtureServer = null;
      if (active && !stopFailure) {
        rmSync(stationRootForLiveHome(active.home), {
          recursive: true,
          force: true,
        });
        active = undefined;
      }
      if (stopFailure)
        throw new Error(
          'Nested Station stop failed; retained its diagnostic home.',
          { cause: stopFailure },
        );
    });
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test('CLI continues its supported Project conversation after server restart', async ({}, testInfo) => {
      testInfo.setTimeout(420_000);
      const live = await allocateLiveStation(
        `station-native-${runtimeFramework}-${origin}-`,
        `native-${runtimeFramework}-${origin}`,
      );
      active = live;
      const ownedRoot = stationRootForLiveHome(live.home);
      const repository = join(ownedRoot, 'project');
      const projectSlug = 'native-restart-project';
      const agentSlug = 'native-restart-agent';
      const lifecycle = { deterministicReadiness: false };
      const requests: ModelRequest[] = [];
      const evidenceRoot = join(
        '.kontourai/native-context-browser',
        basename(process.env.STATION_E2E_OUTPUT_DIR ?? 'manual'),
        `${runtimeFramework}-${origin}`,
      );
      mkdirSync(evidenceRoot, { recursive: true });
      await createRepository(repository, 'native-restart');
      // startStation persists the runtime setting and boots on it (#3909).
      await startStation(live, true, { ...lifecycle, runtimeFramework });
      const fixture = await startOllamaFixture(
        MODEL,
        (body) => {
          requests.push(body as ModelRequest);
          mkdirSync(testInfo.outputDir, { recursive: true });
          writeFileSync(
            testInfo.outputPath('model-requests.json'),
            JSON.stringify(requests, null, 2),
          );
          writeFileSync(
            join(evidenceRoot, 'model-requests.json'),
            JSON.stringify(requests, null, 2),
          );
        },
        REPLY,
      );
      fixtureServer = fixture.server;
      await api(live, '/api/connections', 'POST', {
        id: 'native-restart-model',
        kind: 'model',
        type: 'ollama',
        name: 'Native restart fixture',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: fixture.origin, defaultModel: MODEL },
        status: 'ready',
        prerequisites: [],
      });
      await api(live, '/api/projects', 'POST', {
        slug: projectSlug,
        name: 'Native restart Project',
        workingDirectory: repository,
      });
      const created = await api<{ data: AgentSpec & { slug: string } }>(
        live,
        '/agents',
        'POST',
        {
          slug: agentSlug,
          name: 'Native restart Agent',
          prompt: 'Answer in one short sentence.',
          execution: {
            modelConnectionId: 'native-restart-model',
            modelId: MODEL,
          },
        },
      );
      expect(created.data.slug).toBe(agentSlug);
      expect(created.data.execution).toMatchObject({
        modelConnectionId: 'native-restart-model',
        modelId: MODEL,
      });
      await expect
        .poll(
          async () => {
            const catalog = await api<{
              catalogState?: string;
              data: EnrichedAgentProjection[];
            }>(live, '/api/agents');
            const agent = catalog.data.find(
              (candidate) => candidate.slug === agentSlug,
            );
            return {
              stable: catalog.catalogState !== 'reconciling',
              present: Boolean(agent),
              // The public catalog stamps false only for unavailable Agents;
              // active native Agents omit the field (same as agentRunnability).
              runnable: agent !== undefined && agent.available !== false,
              ...(agent ? { slug: agent.slug, name: agent.name } : {}),
              ...(agent?.unavailableReason
                ? { reason: agent.unavailableReason }
                : {}),
            };
          },
          { timeout: 30_000 },
        )
        .toMatchObject({ stable: true, present: true, runnable: true });
      expect(await api(live, '/api/system/runtime')).toEqual({
        runtime: runtimeFramework,
      });
      const target: ForegroundMessageInput['target'] = {
        environment: { kind: 'current' },
        agent: agentId(agentSlug),
        model: { override: MODEL },
        workspace: { kind: 'project', projectSlug },
      };
      const first =
        origin === 'foreground'
          ? (
              await api<{ data: ForegroundMessageReceipt }>(
                live,
                '/api/orchestration/chat',
                'POST',
                {
                  target,
                  clientTurnId: 'native-restart-first',
                  message: PROMPTS[0],
                } satisfies ForegroundMessageInput,
              )
            ).data
          : delegationResult<DelegatedTaskHandle>(
              await cli(live, [
                'delegate',
                `--agent=${agentSlug}`,
                `--project=${projectSlug}`,
                PROMPTS[0],
              ]),
              'create',
            );
      expect(first.conversationId).toBeTruthy();
      if ('providerTurnId' in first) expect(first.providerTurnId).toBeTruthy();
      else {
        expect(first.taskId.startsWith('task:')).toBe(true);
        expect(first.project).toMatchObject({
          slug: projectSlug,
          path: repository,
        });
      }
      expect(first.resolution?.workspace).toMatchObject({
        kind: 'project',
        projectSlug,
        cwd: repository,
      });
      await completed(live, first, PROMPTS[0]);
      const second =
        origin === 'foreground'
          ? (
              await api<{ data: ForegroundMessageReceipt }>(
                live,
                '/api/orchestration/chat',
                'POST',
                {
                  target,
                  conversationId: first.conversationId,
                  clientTurnId: 'native-restart-second',
                  message: PROMPTS[1],
                } satisfies ForegroundMessageInput,
              )
            ).data
          : delegationResult<ConversationResumeReceipt>(
              await cli(live, [
                'delegate',
                `--session=${first.conversationId}`,
                PROMPTS[1],
              ]),
              'continue',
            );
      expect(second.conversationId).toBe(first.conversationId);
      if ('providerTurnId' in second) {
        expect(second.providerTurnId).toBeTruthy();
        expect(second.resolution.workspace).toEqual(
          first.resolution?.workspace,
        );
      }
      await completed(live, second, PROMPTS[1]);

      await stopStation(live);
      // Do not ask the launcher to restore a lost runtime choice on restart.
      await startStation(live, false, lifecycle);
      const { data: config } = await api<{ data: Pick<AppConfig, 'runtime'> }>(
        live,
        '/config/app',
      );
      // A fresh home omits the default VoltAgent setting. Strands must persist.
      const { runtime = 'voltagent' } = config;
      expect(runtime).toBe(runtimeFramework);
      expect(await api(live, '/api/system/runtime')).toEqual({
        runtime: runtimeFramework,
      });
      // Cross the entry surface after restart: ordinary chat resumes through
      // delegate's Conversation selector; a delegated task resumes through
      // chat. Neither supplies replacement Project/cwd bindings.
      const args =
        origin === 'foreground'
          ? ['delegate', `--session=${first.conversationId}`, PROMPTS[2]]
          : [
              'chat',
              agentSlug,
              `--session=${first.conversationId}`,
              PROMPTS[2],
            ];
      let stdout: string;
      try {
        stdout = await cli(live, args);
      } catch (error) {
        try {
          const snapshot = await api<{
            data: OrchestrationConversationEventWindow;
          }>(
            live,
            `/api/orchestration/conversations/${encodeURIComponent(first.conversationId)}/event-window?turnLimit=3`,
          );
          await testInfo.attach('failed-cli-durable-turns', {
            contentType: 'application/json',
            body: JSON.stringify({
              conversationId: snapshot.data.conversationId,
              currentSessionId: snapshot.data.currentSessionId,
              events: snapshot.data.events.map(({ event }) => ({
                method: event.method,
                threadId: event.threadId,
                turnId: event.turnId,
              })),
            }),
          });
        } catch (inspectionError) {
          await testInfo.attach('failed-cli-durable-read', {
            contentType: 'text/plain',
            body: String(inspectionError).slice(0, 2_000),
          });
        }
        throw error;
      }
      let third: {
        conversationId: string;
        sessionId: string;
        currentSessionId?: string;
      };
      let thirdEvents: CanonicalRuntimeEvent[];
      if (origin === 'delegated') {
        // session-client.ts emits one pretty JSON result, not the delegated
        // {ok,kind,data} envelope or NDJSON. No exported result type exists.
        const result = JSON.parse(stdout) as {
          conversationId: string;
          sessionId: string;
          providerTurnId: string;
          finishReason?: string;
          text?: string;
        };
        expect(result.conversationId).toBe(first.conversationId);
        expect(result.sessionId).toBeTruthy();
        expect(result.providerTurnId).toBeTruthy();
        expect(result.text).toBe(REPLY);
        const snapshot = await api<{
          data: OrchestrationConversationEventWindow;
        }>(
          live,
          `/api/orchestration/conversations/${encodeURIComponent(first.conversationId)}/event-window?turnLimit=3`,
        );
        expect(snapshot.data.conversationId).toBe(first.conversationId);
        expect(result.sessionId).toBe(snapshot.data.currentSessionId);
        thirdEvents = await completed(live, result, PROMPTS[2]);
        third = {
          ...result,
          currentSessionId: snapshot.data.currentSessionId,
        };
      } else {
        const result = delegationResult<ConversationResumeReceipt>(
          stdout,
          'continue',
        );
        expect(result.conversationId).toBe(first.conversationId);
        expect(result).not.toHaveProperty('taskId');
        thirdEvents = await completed(live, result, PROMPTS[2]);
        third = result;
      }
      if ('taskId' in first) {
        // The durable task binding belongs to the Conversation root;
        // children intentionally do not duplicate legacy task metadata.
        const observed = await api<{ data: DelegatedTaskSnapshot }>(
          live,
          `/api/orchestration/delegations/${encodeURIComponent(first.taskId)}`,
        );
        expect(observed.data).toMatchObject({
          taskId: first.taskId,
          conversationId: first.conversationId,
          sessionId: third.sessionId,
          status: 'completed',
        });
      } else {
        // Continuing through the delegate entry point must not mint Task
        // supervision authority for an ordinary Conversation.
        await expect(
          cli(live, ['delegate', 'status', first.conversationId]),
        ).rejects.toThrow('does not match a delegated-task binding');
      }
      expect(
        thirdEvents.some(
          (event) =>
            (event.method === 'session.started' ||
              event.method === 'session.configured') &&
            event.metadata?.projectSlug === projectSlug,
        ),
      ).toBe(true);
      expect(
        thirdEvents.some(
          (event) =>
            (event.method === 'session.configured' &&
              event.cwd === repository) ||
            (event.method === 'session.started' &&
              event.metadata?.cwd === repository),
        ),
      ).toBe(true);
      const thirdRequests = requests.filter((body) => {
        const lastUser = body.messages
          ?.filter((message) => message.role === 'user')
          .at(-1);
        return lastUser && textOf(lastUser).trim().endsWith(PROMPTS[2]);
      });
      expect(thirdRequests).toHaveLength(1);
      const messages = thirdRequests[0]!.messages ?? [];
      const conversation = messages.filter(
        (message) => message.role !== 'system',
      );
      expect(conversation.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
        'user',
      ]);
      for (const [index, prompt] of PROMPTS.entries()) {
        expect(
          textOf(conversation[index * 2]!)
            .trim()
            .endsWith(prompt),
        ).toBe(true);
      }
      expect(textOf(conversation[1]!).trim()).toBe(REPLY);
      expect(textOf(conversation[3]!).trim()).toBe(REPLY);
      await testInfo.attach('conversation-restart', {
        contentType: 'application/json',
        body: JSON.stringify({
          runtimeFramework,
          origin,
          first,
          second,
          third,
          projectSlug,
          repository,
        }),
      });
    });
  });
}
