/**
 * #6294: the `github-automation-observations` preview through the REAL
 * `configureRuntimeSupportServices`. The scheduler service is replaced only
 * to capture the `automationPoller` the composition hands it; the Feature
 * Preview registry, Automation store, shared ledger and observation poller
 * are real. GitHub is a local fixture behind a stubbed global `fetch` (the
 * transport's default), so no request leaves the process.
 *
 * The service suite proves the poller's decisions with its own selector; this
 * proves composition hands the scheduler tick that poller, and hands the
 * routes the same live choice the poller reads.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationConfiguration } from '@kontourai/station-contracts/automation';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const captured = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock(
  '../../../services/scheduling/scheduler-service.js',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../services/scheduling/scheduler-service.js')
    >()),
    SchedulerService: class {
      constructor(options: unknown) {
        captured.options.push(options);
      }
    },
  }),
);

const { configureRuntimeSupportServices } = await import(
  '../runtime-route-support.js'
);
const { EventBus } = await import(
  '../../../services/orchestration/event-bus.js'
);
const { FeaturePreviewRegistry } = await import(
  '../../../services/feature-previews/feature-preview-registry.js'
);
const { QUALIFICATION_RULE, workflowRun } = await import(
  '../../../services/automation/__tests__/fixtures/workflow-run-fixture.js'
);

const PREVIEW_ID = 'github-automation-observations';
const RUNS_URL =
  'https://api.github.com/repos/kontourai/station/actions/workflows/main-qualification.yml/runs?status=completed&per_page=20';
const INTERVAL = 300_000;

const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<unknown> | unknown> = [];

type AutomationPoller = {
  poll(input: { now: number; signal: AbortSignal }): Promise<unknown>;
  close(): Promise<void> | void;
};

/** Every property a no-op whose result is the same stub (never thenable). */
function stub(): any {
  const fn: any = () => proxy;
  const proxy: any = new Proxy(fn, {
    get: (_target, key) =>
      key === 'then' || key === Symbol.toPrimitive ? undefined : proxy,
    apply: () => proxy,
  });
  return proxy;
}

const iso = (ms: number) =>
  new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

let home: string;

beforeEach(() => {
  captured.options.length = 0;
  home = makeTempDir('station-automation-observation-wiring-');
  // A credential-free source, so the poll never reaches a secret binding.
  const configuration: AutomationConfiguration = {
    schemaVersion: 1,
    sources: [
      {
        id: 'source-1',
        kind: 'github-poll',
        name: 'station',
        repository: 'kontourai/station',
        enabled: true,
        grants: [
          {
            projectId: 'station',
            agentId: 'repairer',
            actions: ['dispatch-task'],
          },
        ],
        pollIntervalMs: INTERVAL,
      },
    ],
    rules: [QUALIFICATION_RULE],
  };
  mkdirSync(join(home, 'security'), { recursive: true, mode: 0o700 });
  const path = join(home, 'security', 'automations.json');
  writeFileSync(path, JSON.stringify(configuration), { mode: 0o600 });
  chmodSync(path, 0o600);
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.unstubAllGlobals();
});

function compose() {
  const featurePreviews = new FeaturePreviewRegistry(home, {
    info: () => undefined,
    error: () => undefined,
  } as never);
  const context = new Proxy(
    {
      eventBus: new EventBus(),
      logger: {
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        error: vi.fn(),
      },
      configLoader: { getProjectHomeDir: () => home },
      featurePreviews,
      taskFollowUps: undefined,
      orchestrationEventStore: undefined,
      projectService: new Proxy(
        {
          listProjects: () => [{ id: 'station', slug: 'station' }],
        } as Record<PropertyKey, unknown>,
        { get: (target, key) => (key in target ? target[key] : stub()) },
      ),
    } as Record<PropertyKey, unknown>,
    { get: (target, key) => (key in target ? target[key] : stub()) },
  );
  const services = configureRuntimeSupportServices(context as never, stub(), {
    webPushEnabled: false,
  });
  closers.push(() => services.notificationService.shutdown());
  const options = captured.options.at(-1) as {
    builtin: { automationPoller: AutomationPoller };
  };
  const poller = options.builtin.automationPoller;
  closers.unshift(() => poller.close());
  return { poller, featurePreviews, services };
}

const routeChoice = (services: ReturnType<typeof compose>['services']) =>
  services.automationPreview?.select({
    enabled: () => 'on',
    disabled: () => 'off',
  });

test('the composed tick observes only while the preview is on, and the routes read the same choice', async () => {
  const runAt = Date.now() - 60_000;
  let disableDuringRequest = false;
  const { poller, featurePreviews, services } = compose();
  const fetcher = vi.fn(async (_url: string | URL | Request) => {
    if (disableDuringRequest)
      await featurePreviews.setEnabled(PREVIEW_ID, false);
    return Response.json({
      total_count: 1,
      workflow_runs: [
        workflowRun({ conclusion: 'failure', updatedAt: iso(runAt) }),
      ],
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const ledgerFile = join(home, 'automation', 'automation.sqlite');
  const deliveries = () =>
    services.automationLedger.get().listDeliveries(10).length;
  const tick = (now: number) =>
    poller.poll({ now, signal: new AbortController().signal });
  const start = Date.now();

  // Offered, off by default: a tick asks GitHub nothing and opens no ledger.
  expect(
    featurePreviews.list().find((preview) => preview.id === PREVIEW_ID),
  ).toMatchObject({ enabled: false });
  expect(routeChoice(services)).toBe('off');
  await tick(start);
  expect(fetcher).not.toHaveBeenCalled();
  expect(existsSync(ledgerFile)).toBe(false);

  // On after composition: the next tick lists the pinned workflow and records
  // the run; the routes see the change without a restart.
  await featurePreviews.setEnabled(PREVIEW_ID, true);
  expect(routeChoice(services)).toBe('on');
  await tick(start + 60_000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(RUNS_URL);
  expect(deliveries()).toBe(1);

  // Turned off while the next due listing is in flight: its response is
  // discarded, the cursor stays put, and later ticks ask nothing.
  disableDuringRequest = true;
  await tick(start + 60_000 + INTERVAL);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(routeChoice(services)).toBe('off');
  const afterDiscard = services.automationLedger
    .get()
    .pollState('source-1')?.lastPolledAt;
  expect(afterDiscard).toBe(start + 60_000);
  await tick(start + 60_000 + 2 * INTERVAL);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(deliveries()).toBe(1);
});
