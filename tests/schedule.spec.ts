import { nextOccurrences } from '@kontourai/ephemeris';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import {
  type SchedulerAutomationTarget,
  type SchedulerSchedule,
  schedulerJobSlugCandidates,
} from '@kontourai/station-contracts/scheduler';
import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import { expect, type Locator, type Page } from '@playwright/test';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { modelConnectionFixture } from './helpers/connection-fixtures';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { LAZY_CHUNK_ALLOWANCE_MS } from './helpers/lazy-chunk-allowance';
import {
  LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS,
  waitForLocalUiAccessReadiness,
} from './helpers/local-ui-access-readiness';
import {
  installMockOrchestrationSse,
  seedActiveChats,
} from './helpers/orchestration';
import { captureSchedule } from './helpers/schedule-screenshots';
import {
  storeConversation,
  THREAD_ID,
} from './helpers/stored-conversation-fixture';

// The pages say times in the reader's zone; the fixtures' zone is UTC. Without
// this the test reads 9:00 AM only on a computer that is set to UTC itself.
test.use({ timezoneId: 'UTC' });

type ScheduleJobRecord = {
  unattendedPrincipal: { kind: 'scheduled-job'; jobId: string };
  name: string;
  displayName?: string;
  provider: string;
  cron: string;
  // The server serves the discriminated object, not the legacy string:
  // `scheduleForJob` short-circuits on a truthy `schedule`
  // (`components/scheduler/scheduleValue.ts:32-35`), so a string left
  // `form.scheduleKind` undefined and NONE of the three schedule-kind
  // branches rendered — no cron editor, no `CronPreview`, and an
  // `Once at Invalid Date` cell in the jobs table.
  schedule: SchedulerSchedule;
  target?: SchedulerAutomationTarget;
  prompt: string;
  agent: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
  retryCount?: number;
  retryDelaySecs?: number;
};

function makeJob(
  overrides: Partial<ScheduleJobRecord> & Pick<ScheduleJobRecord, 'name'>,
): ScheduleJobRecord {
  const cron = overrides.cron ?? '0 9 * * *';
  return {
    unattendedPrincipal: { kind: 'scheduled-job', jobId: crypto.randomUUID() },
    provider: 'built-in',
    cron,
    schedule: { kind: 'cron', expr: cron } as const,
    prompt: 'Generate the daily report',
    agent: 'station',
    enabled: true,
    lastRun: '2026-04-25T15:00:00.000Z',
    nextRun: '2026-04-26T15:00:00.000Z',
    retryCount: 0,
    retryDelaySecs: 60,
    ...overrides,
  };
}

async function seedScheduleCrudApi(page: Page) {
  const fixtureNow = Date.now();
  const reportSchedule = { kind: 'cron', expr: '0 9 * * *' } as const;
  const reportTimes = nextOccurrences(reportSchedule, 7, fixtureNow).map(
    (time) => new Date(time).toISOString(),
  );
  const jobs = new Map<string, ScheduleJobRecord>([
    [
      'daily-report',
      makeJob({
        name: 'daily-report',
        schedule: reportSchedule,
        prompt: 'Generate the daily report',
        agent: 'codex',
        lastRun: undefined,
        nextRun: reportTimes[0],
      }),
    ],
  ]);
  const runCalls: string[] = [];
  /** Every create body the form sent, in order. */
  const createBodies: Array<Record<string, unknown>> = [];

  // The handshake is this Station's own, and it must advertise that the
  // host picks a display name's slug: the duplicate step below proves that
  // path, which the form takes only on this flag.
  // The shell reads the handshake with a five second budget, and a form
  // that opens without it sends a slug of its own. So the handshake is read
  // once, checked, and every later read is answered from that copy.
  let handshake:
    | Promise<{
        status: number;
        headers: Record<string, string>;
        body: { capabilities?: { schedulerJobDisplayName?: boolean } };
      }>
    | undefined;
  await page.route('**/.well-known/station/v1', async (route) => {
    handshake ??= route.fetch().then(async (response) => {
      const body = await response.json();
      if (body.capabilities?.schedulerJobDisplayName !== true)
        throw new Error(
          'this Station does not advertise schedulerJobDisplayName',
        );
      return { status: response.status(), headers: response.headers(), body };
    });
    try {
      const { status, headers, body } = await handshake;
      await route.fulfill({ status, headers, json: body });
    } catch {
      // The page closed while the handshake was in flight; nothing is left
      // to answer.
      await route.abort().catch(() => undefined);
    }
  });

  // archive#947: this suite mocks every scheduler endpoint but left `/api/system/status`
  // to the live instance, so what the page showed depended on whatever the
  // server happened to have configured. Pin chat readiness here the way the
  // other specs pin their status. Nothing about the schedule assertions changes.
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      json: {
        ready: true,
        acp: { connected: false, connections: [] },
        clis: {},
        prerequisites: [],
        providers: {
          configuredChatReady: true,
          configured: [],
          detected: { ollama: false, bedrock: false },
        },
      },
    }),
  );
  await page.route('**/api/agents', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [
          { id: 'station', slug: 'station', name: 'Station', available: true },
          { id: 'codex', slug: 'codex', name: 'Codex', available: true },
        ],
      },
    }),
  );
  await page.route('**/scheduler/providers', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: 'built-in',
            displayName: 'Built-in Scheduler',
            capabilities: ['prompt'],
          },
        ],
      },
    }),
  );
  await page.route('**/scheduler/status', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          providers: {
            'built-in': {
              id: 'built-in',
              displayName: 'Built-in Scheduler',
              running: true,
              healthy: true,
              lastTickAt: '2026-04-25T15:01:00.000Z',
            },
          },
        },
      },
    }),
  );
  await page.route('**/scheduler/stats', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          providers: {
            'built-in': {
              jobs: Array.from(jobs.values()).map((job) => ({
                name: job.name,
                total: 1,
                successes: job.enabled ? 1 : 0,
                failures: job.enabled ? 0 : 1,
                success_rate: job.enabled ? 100 : 0,
              })),
            },
          },
          summary: {
            totalJobs: jobs.size,
            totalRuns: jobs.size,
            successRate: jobs.size ? 100 : -1,
          },
        },
      },
    }),
  );
  await page.route('**/scheduler/jobs/preview-schedule**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const expr = params.get('cron');
    if (!expr) return rejectUnexpectedFixtureRequest(route);
    const timezone = params.get('timezone') ?? undefined;
    const count = Number(params.get('count') ?? 3);
    const times = nextOccurrences(
      { kind: 'cron', expr, timezone },
      count,
      fixtureNow,
    );
    return route.fulfill({
      json: {
        success: true,
        data: times.map((time) => new Date(time).toISOString()),
      },
    });
  });
  await page.route('**/scheduler/jobs?weekStart=*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const weekStart = params.get('weekStart') ?? '';
    const weekEnd = new Date(Date.parse(weekStart) + 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const dateKey = new Intl.DateTimeFormat('sv-SE', {
      timeZone: params.get('displayZone') ?? 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const report = jobs.get('daily-report');
    const times = reportTimes.filter((time) => {
      const day = dateKey.format(new Date(time));
      return weekStart <= day && day < weekEnd;
    });
    return route.fulfill({
      json: {
        success: true,
        data: report?.enabled
          ? [{ ...report, weekOccurrences: { times, truncated: false } }]
          : [],
      },
    });
  });
  await page.route('**/scheduler/jobs', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      createBodies.push(body);
      // As the scheduler does: an explicit slug that is taken is refused; a
      // create that names only a display name gets the first unused slug.
      const name: string | undefined = body.name
        ? jobs.has(body.name)
          ? undefined
          : body.name
        : schedulerJobSlugCandidates(body.displayName).find(
            (candidate) => !jobs.has(candidate),
          );
      if (!name) {
        await route.fulfill({
          status: 409,
          json: {
            success: false,
            code: 'job_name_taken',
            error: body.name
              ? `Job '${body.name}' already exists`
              : `Too many automations already have names like '${body.displayName}'. Choose a different name.`,
          },
        });
        return;
      }
      const job = makeJob({
        name,
        ...(body.displayName ? { displayName: body.displayName } : {}),
        provider: body.provider ?? 'built-in',
        cron: body.cron ?? '* * * * *',
        ...(body.schedule ? { schedule: body.schedule } : {}),
        ...(body.target ? { target: body.target } : {}),
        prompt: body.prompt ?? '',
        // A job that runs in its own chat names its agent in `target`, as
        // the server stores it; a made-up agent left the duplicate's Create
        // disabled whenever the host answered the chat capability first.
        agent: body.agent ?? body.target?.agent ?? 'station',
        retryCount: body.retryCount ?? 0,
        retryDelaySecs: body.retryDelaySecs ?? 60,
      });
      jobs.set(job.name, job);
      await route.fulfill({
        json: {
          success: true,
          data: { output: `Job '${job.name}' created`, name: job.name },
        },
      });
      return;
    }
    await route.fulfill({
      json: { success: true, data: Array.from(jobs.values()) },
    });
  });
  await page.route('**/scheduler/jobs/**', async (route) => {
    const request = route.request();
    const pathParts = new URL(request.url()).pathname.split('/');
    const target = decodeURIComponent(pathParts[3] ?? '');
    const action = pathParts[4];

    if (target === 'preview-schedule') {
      await route.fallback();
      return;
    }

    const current = jobs.get(target);
    if (current && ['PUT', 'DELETE'].includes(request.method())) {
      expect(new URL(request.url()).searchParams.get('jobId')).toBe(
        current.unattendedPrincipal.jobId,
      );
    }

    if (action === 'run' && request.method() === 'POST') {
      runCalls.push(target);
      await route.fulfill({ json: { success: true, data: current } });
      return;
    }
    if (
      (action === 'enable' || action === 'disable') &&
      request.method() === 'PUT'
    ) {
      if (current) {
        jobs.set(target, { ...current, enabled: action === 'enable' });
      }
      await route.fulfill({ json: { success: true, data: jobs.get(target) } });
      return;
    }
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      if (current) {
        const cron = body.cron ?? current.cron;
        jobs.set(target, {
          ...current,
          ...body,
          cron,
          schedule: { kind: 'cron', expr: cron } as const,
        });
      }
      await route.fulfill({ json: { success: true, data: jobs.get(target) } });
      return;
    }
    if (request.method() === 'DELETE') {
      jobs.delete(target);
      await route.fulfill({ json: { success: true } });
      return;
    }
    await route.fulfill({ status: 404, json: { success: false } });
  });
  await page.route('**/api/runs', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );

  return { runCalls, createBodies };
}

async function fillCron(
  page: Page,
  cron: [string, string, string, string, string],
) {
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await page
    .getByRole('group', { name: 'Custom schedule type', exact: true })
    .getByRole('button', { name: 'Cron', exact: true })
    .click();
  const labels = ['minute', 'hour', 'day', 'month', 'weekday'];
  for (const [index, value] of cron.entries()) {
    await page.getByLabel(labels[index], { exact: true }).fill(value);
  }
}

test.describe('Automation save recovery', () => {
  test.use({ timezoneId: 'America/Denver' });

  test('cancel and a pending or refused save create no duplicates and retain the local time zone', async ({
    page,
  }) => {
    const { createBodies, runCalls } = await seedScheduleCrudApi(page);
    await page.goto('/automations');
    const open = page.getByRole('button', {
      name: 'New automation',
      exact: true,
    });
    const dialog = page.getByRole('dialog', { name: 'New automation' });
    const name = dialog.getByLabel('Name', { exact: true });
    await open.click();
    await name.fill('Cancelled report');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(createBodies).toHaveLength(0);

    await open.click();
    await name.fill('Morning report');
    const prompt = dialog.getByLabel('What should it do?');
    await prompt.fill('Summarize new issues');
    await expect(dialog.getByLabel('Time in America/Denver')).toBeVisible();
    const create = dialog.getByRole('button', {
      name: 'Create automation',
      exact: true,
    });
    let resolve!: () => void;
    const promise = new Promise<void>((release) => {
      resolve = release;
    });
    let attempts = 0;
    await page.route('**/scheduler/jobs', async (route) => {
      if (route.request().method() !== 'POST' || ++attempts > 1)
        return route.fallback();
      await promise;
      await route.fulfill({
        status: 409,
        json: {
          success: false,
          persisted: false,
          code: 'job_name_taken',
          error: 'Name taken',
        },
      });
    });
    try {
      await create.click();
      await expect.poll(() => attempts).toBe(1);
      await expect(create).toBeDisabled();
      await expect(create).toHaveAttribute('aria-busy', 'true');
      const box = await create.boundingBox();
      if (!box) throw new Error('Create disappeared');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      expect(createBodies).toHaveLength(0);
    } finally {
      resolve();
    }
    await expect(name).toBeFocused();
    await expect(
      dialog.getByText('Another automation already uses this name.'),
    ).toBeVisible();
    await expect(prompt).toHaveValue('Summarize new issues');
    await name.fill('Morning summary');
    await create.click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.getByTestId('job-row-morning-summary')).toBeVisible();
    expect(attempts).toBe(2);
    expect(createBodies).toHaveLength(1);
    expect(createBodies[0]).toMatchObject({
      schedule: { kind: 'cron', timezone: 'America/Denver' },
    });
    expect(runCalls).toHaveLength(0);
  });
});

test.describe('Schedule Page', () => {
  // The rows name a time zone only when it is not the viewer's.
  test.use({ timezoneId: 'America/Denver' });

  test('the full-height phone form keeps actions pinned and weekday and preset targets at least 44px tall', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedScheduleCrudApi(page);
    await page.goto('/automations');
    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'New automation' });
    await dialog.getByRole('button', { name: 'Weekly', exact: true }).click();
    const weekdays = dialog
      .getByRole('group', { name: 'Run on days' })
      .getByRole('button');
    await expect(weekdays).toHaveCount(7);
    await expect
      .poll(async () => (await dialog.boundingBox())?.height ?? 0)
      .toBeGreaterThan(784);
    for (const day of await weekdays.all()) {
      const box = await day.boundingBox();
      expect(box?.width).toBe(44);
      expect(box?.height).toBe(44);
      expect((box?.x ?? 390) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
    }
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    const create = dialog.getByRole('button', {
      name: 'Create automation',
      exact: true,
    });
    await expect(cancel).toBeInViewport();
    await expect(create).toBeInViewport();
    const y = (await create.boundingBox())?.y;
    await dialog.getByLabel('What should it do?').hover();
    await page.mouse.wheel(0, 550);
    await expect(dialog.getByLabel('Name')).toBeInViewport();
    await expect.poll(async () => (await create.boundingBox())?.y).toBe(y);
    await expect(cancel).toBeInViewport();

    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const presets = dialog.getByRole('group', { name: 'Schedule preset' });
    await presets.scrollIntoViewIfNeeded();
    const options = presets.getByRole('button');
    await expect(options).toHaveCount(6);
    for (const option of await options.all()) {
      // The shared control extends its hit area beyond the button. Check
      // both edges where the next row could intercept a tap.
      const target = await option.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        return {
          fits: button.scrollWidth <= button.clientWidth,
          reachable: [-21.5, 21.5].every((offset) =>
            button.contains(document.elementFromPoint(x, y + offset)),
          ),
        };
      });
      expect.soft(target, await option.innerText()).toEqual({
        fits: true,
        reachable: true,
      });
    }
    await presets.getByRole('button', { name: 'Every few hours' }).click();
    await expect(dialog.getByLabel('Hours between runs')).toBeVisible();

    await page.setViewportSize({ width: 320, height: 640 });
    await presets.getByRole('button', { name: 'Weekdays' }).click();
    await presets.getByRole('button', { name: 'Custom' }).click();
    const weekday = dialog.getByRole('textbox', { name: 'weekday' });
    await expect(weekday).toHaveValue('1-5');
    const fields = dialog.getByRole('textbox', {
      name: /^(minute|hour|day|month|weekday)$/,
    });
    await expect(fields).toHaveCount(5);
    const rows = () =>
      fields.evaluateAll(
        (inputs) =>
          new Set(inputs.map((el) => el.getBoundingClientRect().top)).size,
      );
    expect(await rows()).toBeLessThanOrEqual(2);
    expect(
      await weekday.evaluate((field) => field.scrollWidth - field.clientWidth),
    ).toBe(0);
    await weekday.fill('1-8');
    await expect(weekday).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText('range must be 0-7')).toBeVisible();
    await weekday.fill('1-7');
    await expect(weekday).not.toHaveAttribute('aria-invalid', 'true');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(rows).toBe(1);
  });

  test('lists active automations, then paused ones, each by the name people read, with what happens next', async ({
    page,
  }) => {
    // The shell's startup wait has its own budget, longer than the runner's
    // default per-test timeout; the journey's assertions keep theirs.
    test.setTimeout(LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS + 60_000);
    await seedScheduleCrudApi(page);
    const listed = [
      makeJob({
        name: 'aa-paused',
        displayName: 'Alpha report',
        enabled: false,
        nextRun: undefined,
      }),
      makeJob({ name: 'b-active', displayName: 'Zulu report' }),
      makeJob({
        name: 'z-active',
        displayName: 'Mike report',
        nextRun: '2026-04-27T15:00:00.000Z',
      }),
    ];
    // Registered after the seed, so it answers the list read first.
    await page.route('**/scheduler/jobs', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: listed } })
        : route.fallback(),
    );
    await page.goto('/automations');
    await waitForLocalUiAccessReadiness(page);

    const list = page.getByRole('list', { name: 'All automations' });
    // The shell is up, but the Automations view is a lazy chunk: its first
    // appearance gets the shared lazy-chunk allowance. Later checks keep theirs.
    await expect(list.getByRole('listitem').first()).toBeVisible({
      timeout: LAZY_CHUNK_ALLOWANCE_MS,
    });
    await expect(list.locator('.automations-row__name')).toHaveText([
      'Mike report',
      'Zulu report',
      'Alpha report',
    ]);
    // The slug is never what a row says.
    await expect(list).not.toContainText('z-active');
    const mike = page.getByTestId('job-row-z-active');
    await expect(mike.locator('.automations-row__status')).toHaveText('Active');
    await expect(mike.getByText(/^Every day at 9:00\sAM, UTC$/)).toBeVisible();
    await expect(mike).toContainText(/Next: /);
    const alpha = page.getByTestId('job-row-aa-paused');
    await expect(alpha.locator('.automations-row__status')).toHaveText(
      'Paused',
    );
    await expect(alpha).toContainText("Won't run while paused");
    // No column headers or tabs: the rows say it all.
    await expect(page.getByRole('columnheader')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(0);
  });

  test('an empty agent catalog leads from scheduled jobs to the provider field without losing the draft', async ({
    page,
  }) => {
    await seedScheduleCrudApi(page);
    await page.route('**/api/agents', (route) =>
      route.fulfill({ json: { success: true, data: [] } }),
    );
    await page.goto('/automations');
    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'New automation' });
    // This Station advertises chat automations, so the form settles on "Its
    // own chat" once the handshake answers; asserting before that raced the
    // Station-engine wording against it.
    await expect(
      dialog.getByText('Its own chat', { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText('Automations need an agent that is set up and ready.'),
    ).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Create automation', exact: true }),
    ).toBeDisabled();
    await dialog.getByLabel('Name').fill('keep-my-check');
    await dialog
      .getByLabel('What should it do?')
      .fill('Check my service each morning');
    await dialog
      .getByRole('button', { name: 'Set up a scheduled-job agent' })
      .click();
    await expect(page).toHaveURL(/\/agents\/new$/);
    const agent = page.getByRole('dialog', { name: 'New agent' });
    await agent.getByRole('button', { name: 'Change', exact: true }).click();
    await expect(
      agent.getByRole('combobox', { name: 'Provider' }),
    ).toBeVisible();
    await page.goBack();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Name')).toHaveValue('keep-my-check');
    await expect(dialog.getByLabel('What should it do?')).toHaveValue(
      'Check my service each morning',
    );
    await expect(
      dialog.getByRole('button', { name: 'Create automation', exact: true }),
    ).toBeDisabled();
  });

  test('a phone-sized job repairs its existing agent and resumes the exact draft automatically', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedScheduleCrudApi(page);
    let repaired = false;
    let publishHealth!: () => void;
    const healthPublished = new Promise<void>((resolve) => {
      publishHealth = resolve;
    });
    // The fixture supplies the runtime health event emitted after a save;
    // the real shell owns invalidation, readiness checking and route return.
    // The shell listens on the shared orchestration stream, where a general
    // event is a `station:general` frame whose data is the envelope
    // `{ event, data }` with `data` a JSON string; the response says it
    // carries general events with `X-Station-General-Stream`, or the shell
    // falls back to the legacy stream.
    await page.route('**/api/orchestration/events*', async (route) => {
      await healthPublished;
      await route.fulfill({
        contentType: 'text/event-stream',
        headers: { 'X-Station-General-Stream': '1' },
        body: `event: station:general\ndata: ${JSON.stringify({
          event: 'runtime:health-changed',
          data: '{}',
        })}\n\n`,
      });
    });
    let model = modelConnectionFixture({
      id: 'existing-model',
      name: 'My local model',
      config: { baseUrl: 'http://127.0.0.1:11434' },
    });
    await page.route('**/api/connections/models', (route) =>
      route.fulfill({ json: { success: true, data: [model] } }),
    );
    await page.route('**/api/connections/existing-model', async (route) => {
      if (route.request().method() === 'PUT') {
        model = route.request().postDataJSON() as ModelConnectionConfig;
        repaired = true;
        await route.fulfill({ json: { success: true, data: model } });
        publishHealth();
      } else await route.fulfill({ json: { success: true, data: model } });
    });
    const agent: EnrichedAgentProjection = {
      slug: agentId('station'),
      name: 'Station',
      available: false,
      unavailableReason: 'Connect a model before running this agent.',
      unavailableFix: { kind: 'model-connection' },
    };
    await page.route('**/api/agents', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              ...agent,
              available: repaired,
              unavailableReason: repaired ? undefined : agent.unavailableReason,
            },
          ],
        },
      }),
    );
    await page.goto('/automations');
    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'New automation' });
    for (const label of ['Name', 'What should it do?']) {
      const fontSize = await dialog
        .getByLabel(label)
        .evaluate((field) =>
          Number.parseFloat(getComputedStyle(field).fontSize),
        );
      expect(fontSize).toBeGreaterThanOrEqual(16);
    }
    await dialog.getByLabel('Name').fill('recovered-check');
    await dialog
      .getByLabel('What should it do?')
      .fill('Check the service without duplicating my agent');
    await dialog.getByRole('button', { name: 'Custom', exact: true }).click();
    await dialog
      .getByRole('button', { name: 'Exact interval', exact: true })
      .click();
    await dialog.getByLabel('Interval value').fill('17');
    await dialog.getByLabel('Interval unit').selectOption('minutes');
    await dialog
      .getByRole('button', { name: 'Repair this agent’s setup' })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(dialog).not.toBeVisible();
    await page
      .getByRole('link', { name: 'My local model', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers\/existing-model$/);
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Base URL', exact: true })
      .fill('http://127.0.0.1:11435');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/automations$/);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Name')).toHaveValue('recovered-check');
    await expect(dialog.getByLabel('What should it do?')).toHaveValue(
      'Check the service without duplicating my agent',
    );
    await expect(dialog.getByLabel('Interval value')).toHaveValue('17');
    await expect(dialog.getByLabel('Interval unit')).toHaveValue('minutes');
    expect(model.id).toBe('existing-model');
    expect(model.config.baseUrl).toBe('http://127.0.0.1:11435');
    await dialog
      .getByRole('button', { name: 'Create automation', exact: true })
      .click();
    await expect(page.getByTestId('job-row-recovered-check')).toBeVisible();
  });

  test('covers add, edit, duplicate, run, pause, resume and delete from the row menu', async ({
    page,
  }) => {
    // The shell's startup wait has its own budget, which is longer than the
    // runner's default per-test timeout; the journey's actions keep theirs.
    test.setTimeout(LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS + 60_000);
    const { runCalls, createBodies } = await seedScheduleCrudApi(page);
    await page.goto('/automations');
    await waitForLocalUiAccessReadiness(page);

    await expect(
      page.getByRole('heading', { name: 'Automations', exact: true, level: 1 }),
    ).toBeVisible();
    const daily = page.getByTestId('job-row-daily-report');
    await expect(daily).toBeVisible();
    await expect(daily.locator('.automations-row__status')).toHaveText(
      'Active',
    );
    // One automation: no filter until there are more than 15.
    await expect(page.getByPlaceholder('Filter automations…')).toHaveCount(0);

    const menu = async (label: string, item: string) => {
      await page.getByRole('button', { name: `Actions for ${label}` }).click();
      await page.getByRole('menuitem', { name: item, exact: true }).click();
    };

    await menu('daily-report', 'Duplicate');
    const duplicateDialog = page.getByRole('dialog', {
      name: 'New automation',
    });
    await expect(
      duplicateDialog.locator('.searchable-choice__trigger'),
    ).toContainText('Codex');
    await expect(duplicateDialog.getByLabel('Name')).toHaveValue(
      'daily-report copy',
    );
    // The same name as the job it copies: the copy gets its own hidden slug
    // instead of a refusal the person cannot get past.
    await duplicateDialog.getByLabel('Name').fill('daily-report');
    await duplicateDialog
      .getByRole('button', { name: 'Create automation', exact: true })
      .click();
    await expect(duplicateDialog).toBeHidden();
    await expect(page.getByTestId('job-row-daily-report-2')).toContainText(
      'daily-report',
    );
    // The host picked that slug: the form sent only the name people read.
    expect(createBodies.at(-1)).toMatchObject({ displayName: 'daily-report' });
    expect(createBodies.at(-1)).not.toHaveProperty('name');
    await expect(daily).toBeVisible();

    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    // Plain words; the hidden slug `weekly-brief` is what routes and runs use.
    await page.getByPlaceholder('Daily briefing').fill('Weekly brief');
    await page.getByLabel('What should it do?').fill('Summarize weekly work');
    await fillCron(page, ['30', '8', '*', '*', '1']);
    await page
      .getByRole('button', { name: 'Create automation', exact: true })
      .click();
    const weekly = page.getByTestId('job-row-weekly-brief');
    await expect(weekly).toBeVisible();

    await menu('Weekly brief', 'Edit');
    const editDialog = page.getByRole('dialog', {
      name: 'Edit Weekly brief',
      exact: true,
    });
    const instructions = 'Summarize weekly work and risks';
    await editDialog
      .getByRole('textbox', { name: 'What should it do?', exact: true })
      .fill(instructions);
    await expect(
      editDialog.getByText(/^Mondays at \d{1,2}:\d{2}/),
    ).toBeVisible();
    const saveChanges = editDialog.getByRole('button', {
      name: 'Save changes',
      exact: true,
    });
    await expect(saveChanges).toBeEnabled();
    const saveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/scheduler/jobs/weekly-brief',
    );
    await saveChanges.press('Enter');
    const saved = await saveResponse;
    expect(saved.ok()).toBe(true);
    expect(saved.request().postDataJSON()).toMatchObject({
      prompt: instructions,
    });
    await expect(editDialog).toBeHidden({ timeout: 15_000 });
    // The name opens the automation's own page, which shows the edited
    // instructions; the way back in the top bar returns to the list.
    await weekly
      .getByRole('link', { name: 'Weekly brief', exact: true })
      .click();
    await expect(page).toHaveURL(/\/automations\/weekly-brief$/);
    await expect(page.getByText(instructions)).toBeVisible();
    await page
      .locator('.app-toolbar__breadcrumb')
      .getByRole('link', { name: 'Automations', exact: true })
      .click();
    await expect(page).toHaveURL(/\/automations$/);
    await expect(weekly).toBeVisible();

    await menu('Weekly brief', 'Run now');
    await expect.poll(() => runCalls).toEqual(['weekly-brief']);

    await menu('Weekly brief', 'Pause');
    await expect(weekly.locator('.automations-row__status')).toHaveText(
      'Paused',
    );
    await expect(weekly).toContainText("Won't run while paused");
    await menu('Weekly brief', 'Resume');
    await expect(weekly.locator('.automations-row__status')).toHaveText(
      'Active',
    );

    await menu('Weekly brief', 'Duplicate');
    await expect(page.getByPlaceholder('Daily briefing')).toHaveValue(
      'Weekly brief copy',
    );
    await page
      .getByRole('button', { name: 'Create automation', exact: true })
      .click();
    await expect(page.getByTestId('job-row-weekly-brief-copy')).toBeVisible();

    await menu('Weekly brief copy', 'Delete');
    await expect(page.getByRole('alertdialog')).toContainText(
      'Delete “Weekly brief copy”?',
    );
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(page.getByTestId('job-row-weekly-brief-copy')).toHaveCount(0);
  });
});

for (const width of [360, 390]) {
  test(`the new form holds still while Station answers, at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await seedScheduleCrudApi(page);
    await page.goto('/automations');
    await expect(page.getByTestId('job-row-daily-report')).toBeVisible();
    // What the form asks is answered only when the places were read once.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let held = 0;
    for (const asked of [
      '**/.well-known/station/v1',
      '**/scheduler/jobs/preview-schedule*',
    ])
      await page.route(asked, async (route) => {
        held += 1;
        await answered;
        await route.fallback();
      });
    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    const form = page.getByRole('dialog', { name: 'New automation' });
    const waiting = form.getByRole('status', {
      name: 'Loading where results go',
    });
    const places = async () => {
      const top = async (target: Locator) =>
        Math.round((await target.boundingBox())?.y ?? Number.NaN);
      return {
        results: await top(
          form.getByRole('heading', { name: 'Where results go' }),
        ),
        when: await top(form.getByRole('heading', { name: 'When' })),
        time: await top(form.getByText('Time', { exact: true })),
        name: await top(form.getByLabel('Name', { exact: true })),
        cancel: await top(form.getByRole('button', { name: 'Cancel' })),
        create: await top(
          form.getByRole('button', { name: 'Create automation' }),
        ),
      };
    };
    // Once the sheet has come up, and before anything is answered.
    await expect(waiting).toBeVisible();
    let before = await places();
    await expect
      .poll(async () => {
        const last = before;
        before = await places();
        return JSON.stringify(last) === JSON.stringify(before);
      })
      .toBe(true);
    await expect(waiting).toBeVisible();
    expect(held).toBeGreaterThan(0);
    await captureSchedule(testInfo, 'automation-form-waiting', form);
    answer();
    await expect(form.getByText('Its own chat')).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await expect(form.getByText('Add instructions')).toBeVisible();
    await expect(form.getByText(/^Next:/)).toBeVisible();
    await captureSchedule(testInfo, 'automation-form-answered', form);
    expect(await places()).toEqual(before);
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`automation form and proposal at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await seedScheduleCrudApi(page);
    await page.goto('/automations/daily-report');
    await expect(
      page.getByRole('heading', { name: 'When', exact: true }),
    ).toBeVisible();
    const detailCadence = page.getByText(/^Every day at 9:00 AM/);
    await expect(detailCadence).toHaveClass('schedule-read-back__rule');
    await expect(detailCadence).toHaveCSS('font-weight', '600');
    const detailForecast = page.getByText(/^Next:/);
    await expect(detailForecast).toHaveClass('schedule-read-back__next');
    const detailTimes =
      // "9:00" and "AM" are kept on one line by a no-break space.
      (await detailForecast.textContent())
        ?.replace(/\u00a0/g, ' ')
        .split(' · ') ?? [];
    expect(detailTimes).toHaveLength(3);
    expect(detailTimes.every((time) => time.includes('9:00 AM'))).toBe(true);
    if (viewport.width === 390) {
      // Stacked under the page's column, Who runs it reaches the same edge.
      const column = await page.locator('.automation-page__main').boundingBox();
      const who = await page.locator('.automation-page__who').boundingBox();
      expect(who?.width).toBeCloseTo(column?.width ?? 0, 0);
    }
    await captureSchedule(testInfo, 'automation-page', page.getByRole('main'));
    await page.goto('/automations');
    await expect(page.getByTestId('job-row-daily-report')).toBeVisible();
    const upcoming = viewport.width === 390 ? 'Next up' : 'Next 7 days';
    await expect(
      page
        .getByRole('list', { name: upcoming })
        .getByText('daily-report')
        .first(),
    ).toBeVisible();
    await captureSchedule(testInfo, 'automations-list', page.getByRole('main'));
    await page
      .getByRole('button', { name: 'New automation', exact: true })
      .click();
    const form = page.getByRole('dialog', { name: 'New automation' });
    await form
      .getByLabel('What should it do?')
      .fill(
        'Summarise last week’s reviews and list anything that still needs attention.',
      );
    await form.getByRole('button', { name: 'Weekly', exact: true }).click();
    const weekdays = form
      .getByRole('group', { name: 'Run on days' })
      .getByRole('button');
    await expect(weekdays).toHaveCount(7);
    for (const day of await weekdays.all()) {
      const box = await day.boundingBox();
      expect(box?.width).toBe(44);
      expect(box?.height).toBe(44);
    }
    const timeLabel = form.getByText('Time', { exact: true });
    await expect(timeLabel).toBeVisible();
    const timeLabelStyle = await timeLabel.evaluate((label) => {
      const view = getComputedStyle(label);
      return [view.color, view.fontSize];
    });
    const readBackRule = form.getByText(/^Weekdays at 8:00 AM/);
    await expect(readBackRule).toHaveCSS('font-weight', '600');
    const valueStyle = await readBackRule.evaluate((value) => {
      const view = getComputedStyle(value);
      return [view.color, view.fontSize];
    });
    expect(timeLabelStyle[0]).not.toBe(valueStyle[0]);
    const formForecast = form.getByText(/^Next:/);
    await expect(formForecast).toHaveClass('schedule-read-back__next');
    const formTimes =
      (await formForecast.textContent())
        ?.replace(/\u00a0/g, ' ')
        .split(' · ') ?? [];
    expect(formTimes).toHaveLength(3);
    expect(
      formTimes.every((time) => /(?:Mon|Tue|Wed|Thu|Fri).*8:00 AM/.test(time)),
    ).toBe(true);
    await expect(
      form.getByRole('link', { name: 'Change in Customize › Agents' }),
    ).toHaveClass('inline-link');
    await form.locator('.station-dialog__body').evaluate((body) => {
      body.scrollTop = 0;
    });
    await expect(
      form.getByText('What should it do?', { exact: true }),
    ).toBeInViewport();
    await captureSchedule(testInfo, 'automation-form', form);
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();

    await mockChatShell(page);
    await installMockOrchestrationSse(page);
    await storeConversation(page);
    await seedActiveChats(page, [
      {
        sessionId: THREAD_ID,
        conversationId: THREAD_ID,
        agentSlug: 'station',
        projectSlug: 'default',
        projectName: 'Default',
        model: 'model-selected',
        title: 'Stored pricing review',
        provider: 'bedrock',
        orchestrationSessionStarted: true,
      },
    ]);
    await page.route(
      `**/api/orchestration/sessions/${THREAD_ID}/worktree-settlement`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              json: {
                success: true,
                data: { settlement: null, worktree: null },
              },
            })
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(
      `**/api/orchestration/agent-schedule/${THREAD_ID}`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              json: {
                success: true,
                data: {
                  wakeUps: [],
                  jobs: [],
                  jobProposals: [
                    {
                      id: 'proposal-weekly-review',
                      conversationId: THREAD_ID,
                      state: 'open',
                      createdAt: '2026-12-06T12:00:00.000Z',
                      updatedAt: '2026-12-06T12:00:00.000Z',
                      rationale:
                        'You asked for a summary before the weekly review.',
                      job: {
                        displayName: 'Weekly review brief',
                        schedule: { kind: 'every', everyMs: 604800000 },
                        target: {
                          kind: 'conversation',
                          conversationId: THREAD_ID,
                        },
                        prompt: [
                          'Summarise the changes awaiting review.',
                          'Group them by project.',
                          'Link to the open reviews.',
                          'Note who still needs to respond.',
                          'Show which approvals are complete.',
                          'List any dependencies between reviews.',
                          'Identify checks that are still running.',
                          'Call out changes waiting on another team.',
                          'Include links to supporting notes.',
                          'Order the updates by time.',
                          'Mention changes that can wait until next week.',
                          'Close with the three most urgent decisions.',
                        ].join('\n'),
                      },
                    },
                  ],
                },
              },
            })
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.goto(`/?chat=${THREAD_ID}&dock=open&maximize=true`);
    const card = page.getByRole('region', { name: 'Weekly review brief' });
    await expect(card.getByText('Proposed', { exact: true })).toBeVisible();
    await expect(card.getByText(/This chat/)).toBeVisible();
    await expect(card.getByText(/First run about 7 days/)).toBeVisible();
    await expect(card.getByRole('button', { name: 'Not now' })).toBeVisible();
    if (viewport.width === 390) {
      const action = card.getByRole('button', {
        name: 'Create automation',
        exact: true,
      });
      await expect
        .poll(async () => (await action.boundingBox())?.width ?? 0)
        .toBeGreaterThan(260);
      await expect(card.locator('dt').nth(1)).toHaveCSS('margin-top', '8px');
    }
    await expect(card.locator('.action-row__status')).toHaveCount(0);
    const actionX = (
      await card
        .getByRole('button', { name: 'Create automation' })
        .boundingBox()
    )?.x;
    const factsX = (await card.locator('dl').boundingBox())?.x;
    expect(actionX).toBe(factsX);
    await captureSchedule(testInfo, 'automation-proposal', card);
    await expect(
      card.getByRole('button', { name: 'Show all', exact: true }),
    ).toHaveCount(0);
    const instructions = card.getByRole('region', { name: 'What it does' });
    await expect(instructions).toContainText(
      'Close with the three most urgent decisions.',
    );
    expect(
      await instructions.evaluate((node) => node.scrollHeight),
    ).toBeGreaterThan(await instructions.evaluate((node) => node.clientHeight));
    await instructions.focus();
    await expect(instructions).toBeFocused();
    await instructions.press('PageDown');
    await expect
      .poll(() => instructions.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await card.getByRole('button', { name: 'Edit first', exact: true }).click();
    await expect(form.getByLabel('Name')).toHaveValue('Weekly review brief');
    await expect(
      form.getByRole('button', { name: 'This chat', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await form.getByLabel('Name').fill('Renamed brief');
    await expect(
      form.getByRole('button', { name: 'Create edited copy', exact: true }),
    ).toBeVisible();
    await expect(form.locator('.station-dialog__subtitle')).toHaveText(
      'The original proposal stays open.',
    );
    await expect(form.getByText('Every 7 days', { exact: true })).toHaveCSS(
      'font-weight',
      '600',
    );
    await expect(form.getByText(/^First run about/)).toHaveClass(
      'schedule-read-back__next',
    );
    await expect(
      form.getByText('Uses this chat’s agent: Station', { exact: true }),
    ).toBeVisible();
    await captureSchedule(testInfo, 'automation-edited-copy', form);
  });
}
