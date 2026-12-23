/**
 * #6294: GitHub automation observations graduated (2026-12-21) through the
 * REAL `configureRuntimeSupportServices`. The scheduler service is replaced
 * only to capture the `automationPoller` the composition hands it; the
 * retired-choice settle, Automation store, shared ledger and observation
 * poller are real. GitHub is a local fixture behind a stubbed global `fetch`
 * (the transport's default), so no request leaves the process.
 *
 * A home whose saved preview choice was not "on" never polled, so startup
 * pauses each enabled source once before any tick may ask GitHub; a saved
 * "on" keeps observing. The service suite proves the poller's own decisions.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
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
const { FeaturePreviewRegistry, featurePreviewStatePath } = await import(
  '../../../services/feature-previews/feature-preview-registry.js'
);
const { automationConfigurationFingerprint } = await import(
  '../../../services/automation/automation-intent.js'
);
const { QUALIFICATION_RULE, workflowRun } = await import(
  '../../../services/automation/__tests__/fixtures/workflow-run-fixture.js'
);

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
      configLoader: {
        getProjectHomeDir: () => home,
        readAppConfigSync: () => ({}),
      },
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
  return { poller, services };
}

const routeChoice = (services: ReturnType<typeof compose>['services']) =>
  services.automationPreview?.select({
    enabled: () => 'on',
    disabled: () => 'off',
  });

/** The retired preview's saved entry, once startup has settled it. */
const settled = () =>
  vi.waitFor(() =>
    expect(
      JSON.parse(readFileSync(featurePreviewStatePath(home), 'utf-8'))[
        'github-automation-observations'
      ],
    ).toMatchObject({ migratedTo: 'graduated' }),
  );

function githubFixture() {
  const runAt = Date.now() - 60_000;
  const fetcher = vi.fn(async (_url: string | URL | Request) =>
    Response.json({
      total_count: 1,
      workflow_runs: [
        workflowRun({ conclusion: 'failure', updatedAt: iso(runAt) }),
      ],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

test('never saved on: the source is paused once before any tick asks GitHub, and Turn on observes', async () => {
  const fetcher = githubFixture();
  const { poller, services } = compose();
  const tick = (now: number) =>
    poller.poll({ now, signal: new AbortController().signal });
  const start = Date.now();

  // Observations need no setting: the routes read them as on.
  expect(routeChoice(services)).toBe('on');
  await settled();
  expect(services.automationStore.read().sources).toEqual([
    expect.objectContaining({ id: 'source-1', enabled: false }),
  ]);
  await tick(start);
  expect(fetcher).not.toHaveBeenCalled();
  expect(existsSync(join(home, 'automation', 'automation.sqlite'))).toBe(false);

  // Turn on (the operator's own choice) observes from the next tick.
  await services.automationStore.setEnabled({
    kind: 'source',
    id: 'source-1',
    expectedFingerprint: automationConfigurationFingerprint(
      services.automationStore.read(),
    ),
    enabled: true,
  });
  await tick(start + 60_000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(RUNS_URL);
  expect(services.automationLedger.get().listDeliveries(10)).toHaveLength(1);
});

test('saved on: the source keeps observing', async () => {
  const olderBuild = new FeaturePreviewRegistry(home, {
    info: () => undefined,
  } as never);
  olderBuild.bind({
    id: 'github-automation-observations',
    label: 'GitHub automation observations',
    description: 'The observations preview.',
  });
  await olderBuild.setEnabled('github-automation-observations', true);
  const fetcher = githubFixture();
  const { poller, services } = compose();
  await settled();
  expect(services.automationStore.read().sources).toEqual([
    expect.objectContaining({ id: 'source-1', enabled: true }),
  ]);
  await poller.poll({ now: Date.now(), signal: new AbortController().signal });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(services.automationLedger.get().listDeliveries(10)).toHaveLength(1);
});
