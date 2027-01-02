import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentMetadata } from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { expect, type Page, type TestInfo } from '@playwright/test';
import {
  INSTALLER_TERMINAL,
  installationHost,
} from '../src-ui/src/__tests__/installation-host-fixture';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { test } from './helpers/fixture-audit';

const json = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ success: true, data }),
});

// Keep the real device class and status, with a neutral label in every picture.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/system/status', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const status = await response.json();
    expect(status.devicePresentation).toBeTruthy();
    await route.fulfill({
      response,
      json: {
        ...status,
        devicePresentation: {
          ...status.devicePresentation,
          hostName: 'the Station computer',
          stationName: 'the Station computer',
        },
      },
    });
  });
});

/** Kept with the run, and beside it where somebody asked for the pictures. */
async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({
    path: testInfo.outputPath(name),
    fullPage: true,
    animations: 'disabled',
  });
  const directory = process.env.STATION_GUIDED_SETUP_CAPTURE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await copyFile(testInfo.outputPath(name), join(directory, name));
}

const noSidewaysScroll = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);

/** A host that can install Google Antigravity and hasn't yet. */
async function serveMissingEngine(page: Page) {
  await page.route('**/api/connections/agents', (route) =>
    route.fulfill(json([])),
  );
  await page.route('**/api/connections/agents/catalog', (route) =>
    route.fulfill(json([])),
  );
  await page.route('**/api/agents', (route) => route.fulfill(json([])));
  await page.route('**/acp/connections', (route) => route.fulfill(json([])));
  await page.route('**/acp/connections/unregistered', (route) =>
    route.fulfill(json([])),
  );
  await page.route('**/api/connections/antigravity', (route) =>
    route.fulfill(
      json(
        agentConnectionFixture({
          id: 'antigravity',
          name: 'Google Antigravity',
          type: 'acp',
          config: { executionClass: 'connected' },
        }),
      ),
    ),
  );
  await page.route('**/acp/registry', (route) =>
    route.fulfill(
      json([
        {
          id: 'antigravity',
          name: 'Google Antigravity',
          command: 'agy',
          args: ['acp', '--process-per-session'],
          detected: false,
          installed: false,
          source: 'core',
          hostInstall: { command: 'reviewed-installer' },
        },
      ]),
    ),
  );
}

/** What an installer printed, over the terminal's own socket. */
async function serveInstallerOutput(
  page: Page,
  status: () => 'running' | 'exited',
  text: string,
) {
  await page.route('**/api/terminal/tickets', (route) =>
    route.fulfill(
      json({ ticket: 'a'.repeat(43), expiresAt: Date.now() + 30_000 }),
    ),
  );
  await page.routeWebSocket('**/api/terminal/socket', (socket) => {
    socket.send(JSON.stringify({ type: 'authenticated' }));
    socket.onMessage((data) => {
      if (typeof data !== 'string') return;
      const request = JSON.parse(data);
      if (request.type === 'ack' && request.seq === 1) {
        socket.send(
          JSON.stringify({ type: 'ready', channel: request.channel, seq: 1 }),
        );
        return;
      }
      if (request.type !== 'attach') return;
      socket.send(
        JSON.stringify({
          type: 'attached',
          requestId: request.requestId,
          channel: request.channel,
          terminalId: INSTALLER_TERMINAL,
          status: status(),
          replayThrough: 1,
          readOnly: true,
          maxOutstandingOutputFrames: 128,
        }),
      );
      const output = Buffer.from(text);
      const frame = Buffer.alloc(13 + output.length);
      frame.writeUInt8(2, 0);
      frame.writeUInt32BE(request.channel, 1);
      frame.writeBigUInt64BE(1n, 5);
      output.copy(frame, 13);
      socket.send(frame);
    });
  });
}

// Fixture-backed UI flow. Real installer process ownership and profile writes
// are covered at the server route; this test never downloads vendor software.
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`guided engine setup at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme);
        localStorage.setItem('station:onboarding-setup-dismissed', '1');
      }, theme);
      let detected = false;
      let connected = false;
      let selected = false;
      let installerStarts = 0;
      const connection = {
        id: 'antigravity',
        name: 'Google Antigravity',
        command: 'agy',
        args: ['acp', '--process-per-session'],
        enabled: true,
        status: 'available',
        modes: [],
        sessionId: null,
        mcpServers: [],
        currentModel: null,
        capabilities: { mcpCapabilities: { http: true } },
      };
      const engine = agentConnectionFixture({
        id: 'antigravity',
        name: 'Google Antigravity',
        type: 'acp',
        config: { executionClass: 'connected' },
      });
      await page.route('**/api/connections/agents', (route) =>
        route.fulfill(json(connected ? [engine] : [])),
      );
      await page.route('**/api/connections/agents/catalog', (route) =>
        route.fulfill(json([])),
      );
      await page.route('**/api/connections/antigravity', (route) =>
        route.fulfill(json(engine)),
      );
      const agent: AgentMetadata = {
        slug: agentId('antigravity'),
        name: 'Google Antigravity',
        updatedAt: '2026-11-17T00:00:00.000Z',
        execution: { agentConnectionId: engineConnectionId('antigravity') },
      };
      await page.route('**/api/agents', (route) =>
        route.fulfill(json(connected ? [agent] : [])),
      );
      await page.route('**/acp/registry', (route) =>
        route.fulfill(
          json([
            {
              ...connection,
              detected,
              installed: connected,
              source: 'core',
              hostInstall: {
                command: 'reviewed-installer',
                docsUrl: 'https://example.test/install',
              },
            },
          ]),
        ),
      );
      await page.route('**/acp/connections', (route) =>
        route.fulfill(json(connected ? [connection] : [])),
      );
      await page.route('**/acp/connections/unregistered', (route) =>
        route.fulfill(json([])),
      );
      // By pathname: the SDK asks with a query string (`?failureKinds=…`),
      // which a glob for the bare URL does not match.
      await page.route('**/acp/installation', async (route) => {
        if (route.request().method() !== 'GET') {
          installerStarts++;
          throw new Error('This render test must not run an installer.');
        }
        await route.fulfill(json({ state: 'none', number: 'fixture.1' }));
      });
      await page.route(
        (url) =>
          url.pathname.endsWith('/acp/registry/antigravity/install-terminal'),
        async (route) => {
          await route.fulfill(
            json({
              name: 'Google Antigravity',
              command: 'reviewed-installer',
              allowed: true,
              canStop: true,
              terminal: null,
            }),
          );
        },
      );
      await page.route('**/acp/registry/recheck', async (route) => {
        detected = true;
        await route.fulfill(json({ status: 'rechecked' }));
      });
      await page.route('**/acp/registry/antigravity/install', async (route) => {
        connected = true;
        await route.fulfill(json(connection));
      });
      await page.route(
        '**/acp/connections/antigravity/station-tools',
        async (route) => {
          if (route.request().method() === 'POST') selected = true;
          await route.fulfill(
            json({ agentSlug: 'antigravity', supported: true, selected }),
          );
        },
      );
      await page.route('**/acp/connections/antigravity/sign-in', (route) =>
        route.fulfill(
          json({
            connectionId: 'antigravity',
            engineName: 'Google Antigravity',
            status: { state: 'unknown', source: 'none', checkable: false },
            methods: [],
            credentials: [],
            allowed: { signIn: true, terminal: true },
          }),
        ),
      );
      const picture = (stage: string) =>
        capture(page, testInfo, `${stage}-${width}-${theme}.png`);
      await page.goto('/customize/engines');
      await page
        .getByRole('button', { name: 'Add engine', exact: true })
        .click();
      await expect(page).toHaveURL(/\/customize\/engines\/new$/);
      await expect(
        page.getByRole('searchbox', { name: 'Find an engine' }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', {
          name: 'Google Antigravity',
          exact: true,
        }),
      ).toBeVisible();
      await page.getByRole('searchbox', { name: 'Find an engine' }).fill('agy');
      await expect(
        page.getByRole('button', {
          name: 'Google Antigravity',
          exact: true,
        }),
      ).toBeVisible();
      await picture('chooser');
      await page
        .getByRole('button', { name: 'Google Antigravity', exact: true })
        .click();
      // The step draws no title of its own: the frame's one h1 names the engine.
      await expect(
        page.getByRole('heading', { level: 1, name: 'Google Antigravity' }),
      ).toHaveCount(1);
      await page.getByRole('button', { name: /^Install on / }).click();
      const review = page.getByRole('dialog', {
        name: /^Install Google Antigravity on /,
      });
      // The command is code on its own line, never wrapped inside the sentence.
      await expect(
        review.locator('code').getByText('reviewed-installer'),
      ).toBeVisible();
      await expect.poll(() => installerStarts).toBe(0);
      await review.evaluate((panel) =>
        Promise.all(
          panel.getAnimations().map((animation) => animation.finished),
        ),
      );
      const box = await review.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(900);
      await picture('installer-review');
      await review.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page
        .getByRole('button', { name: 'Check again', exact: true })
        .click();
      await page
        .getByRole('button', {
          name: 'Connect Google Antigravity',
          exact: true,
        })
        .click();
      await expect(
        page.getByRole('status').filter({ hasText: /^Ready$/ }),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Add knowledge and docs', exact: true })
        .click();
      await expect(
        page.getByText('Knowledge and docs added for new chats.'),
      ).toBeVisible();
      await expect(
        page.getByRole('button', {
          name: 'Start a chat with Google Antigravity',
        }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      await picture('station-tools');
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(page).toHaveURL(/\/customize\/engines\/antigravity$/);
      // The engine's page has one title: its name with its state beside it.
      const title = page.getByRole('heading', { level: 1 });
      await expect(title).toHaveCount(1);
      await expect(title).toContainText('Google Antigravity');
      await expect(title.locator('.status-pill')).toBeVisible();
      // The desktop breadcrumb is in the header. On a phone it is in the page.
      await page
        .getByRole(width === 390 ? 'main' : 'banner')
        .getByRole('link', { name: 'Engines', exact: true })
        .click();
      await expect(page).toHaveURL(/\/customize\/engines$/);
      await expect(
        page.getByText('Google Antigravity', { exact: true }).first(),
      ).toBeVisible();
      await picture('connected-engine');
    });
  }
}

// The installer's raw output must be readable where the person lands from a
// link: the Add engine page opened directly, with no Coding pane loaded. The
// terminal's sizing rules once lived only in that pane's stylesheet, so here
// its grid measured 0px and the output was clipped away.
for (const width of [1440, 390]) {
  test(`a failed installer's output has a visible grid on a direct visit at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(() => {
      // Mirror the screen into the page so the replayed text can be read.
      const key = 'station-device-settings-v1';
      const settings = JSON.parse(
        localStorage.getItem(key) ?? '{"version":3,"values":{}}',
      );
      settings.values.terminalScreenReader = true;
      localStorage.setItem(key, JSON.stringify(settings));
      // The 2D renderer, so the replayed text is the same on every host.
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        kind: string,
        ...rest: unknown[]
      ) {
        if (kind === 'webgl2') return null;
        return (original as (...args: unknown[]) => unknown).call(
          this,
          kind,
          ...rest,
        );
      } as typeof original;
    });
    const terminal = {
      projectSlug: '.engine-install',
      projectId: '.engine-install',
      bindingKey: 'install:antigravity',
      terminalId: INSTALLER_TERMINAL,
      operationId: 'fixture.2',
      status: 'exited',
      exitCode: 127,
    };
    await serveMissingEngine(page);
    await page.route('**/acp/installation', async (route) => {
      if (route.request().method() !== 'GET')
        throw new Error('This render test must not run an installer.');
      await route.fulfill(
        json({
          state: 'ended',
          number: 'fixture.2',
          tool: { id: 'antigravity', name: 'Google Antigravity' },
          terminalId: terminal.terminalId,
          result: {
            exitCode: 127,
            failure: { kind: 'missing-node', tool: 'npm', exitCode: 127 },
          },
        }),
      );
    });
    // By pathname, as above: the SDK's `?failureKinds=…` query is not matched
    // by a glob for the bare URL, and the read would reach the live host.
    await page.route(
      (url) =>
        url.pathname.endsWith('/acp/registry/antigravity/install-terminal'),
      async (route) => {
        await route.fulfill(
          json({
            name: 'Google Antigravity',
            command: 'reviewed-installer',
            allowed: true,
            canStop: true,
            terminal,
            failure: { kind: 'missing-node', tool: 'npm', exitCode: 127 },
          }),
        );
      },
    );
    await serveInstallerOutput(
      page,
      () => 'exited',
      '$ reviewed-installer\r\nsh: 1: npm: not found\r\n',
    );

    await page.goto('/customize/engines/new/antigravity');
    const grid = page.locator('.station-terminal__grid');
    // The output is a detail: the notice comes first, this is one click away.
    await page
      .getByRole('button', { name: /^What the installer printed/ })
      .click({ timeout: 30_000 });
    // The first visit loads the view and the terminal on demand.
    await expect(grid).toBeVisible({ timeout: 30_000 });
    // On a phone the terminal sits below the notice, off screen.
    await grid.scrollIntoViewIfNeeded();
    await expect(page.locator('.station-terminal')).toContainText(
      'npm: not found',
      { timeout: 15_000 },
    );
    // A usable height: several rows of text, not a sliver or nothing. On a
    // phone the key row takes part of the 18rem box, which leaves about 115px.
    await expect
      .poll(async () => (await grid.boundingBox())?.height ?? 0)
      .toBeGreaterThan(80);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
  });
}

// One installation from its first moment to its end, as every page shows it:
// the record is the server's own, the process is stood in for.
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`an installer is shown from its first moment, and again after a reload, until it is stopped: ${width} ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme);
      }, theme);
      await serveMissingEngine(page);
      const installation = installationHost({
        names: { antigravity: 'Google Antigravity' },
      });
      installation.staysPreparing = true;
      await page.route('**/acp/installation', async (route) => {
        const request = route.request();
        const answer = await installation.answer(
          new URL(request.url()).pathname,
          request.method(),
          request.postData() ?? undefined,
        );
        await route.fulfill({
          status: answer?.status ?? 500,
          contentType: 'application/json',
          body: (await answer?.text()) ?? '',
        });
      });
      await page.route(
        (url) =>
          url.pathname.endsWith('/acp/registry/antigravity/install-terminal'),
        (route) => {
          const { state, terminalId, result } = installation.record;
          return route.fulfill(
            json({
              name: 'Google Antigravity',
              command: 'reviewed-installer',
              allowed: true,
              canStop: true,
              terminal: terminalId
                ? {
                    projectSlug: '.engine-install',
                    projectId: '.engine-install',
                    bindingKey: 'install:antigravity',
                    terminalId,
                    operationId: 'fixture.2',
                    status: state === 'ended' ? 'exited' : 'running',
                    exitCode: result?.exitCode ?? null,
                  }
                : null,
              ...(result?.stopped
                ? { failure: { kind: 'stopped', exitCode: null } }
                : {}),
            }),
          );
        },
      );
      await serveInstallerOutput(
        page,
        () => (installation.record.state === 'ended' ? 'exited' : 'running'),
        '$ reviewed-installer\r\nDownloading 12 of 48 MB\r\n',
      );
      const picture = (stage: string) =>
        capture(page, testInfo, `${stage}-${width}-${theme}.png`);
      const stop = page.getByRole('button', { name: 'Stop installation' });

      await page.goto('/customize/engines/new/antigravity');
      await page
        .getByRole('button', { name: /^Install on / })
        .click({ timeout: 30_000 });
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Install', exact: true })
        .click();
      // Nothing has begun yet, and it is said and can be stopped already.
      await expect(page.getByText('Preparing the installer…')).toBeVisible();
      await expect(stop).toBeVisible();
      await noSidewaysScroll(page);
      await picture('installer-preparing');

      installation.begin();
      await expect(page.getByText('Installing…', { exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.locator('.station-terminal__grid')).toBeVisible({
        timeout: 30_000,
      });
      await noSidewaysScroll(page);
      await picture('installer-running');

      await page.reload();
      await expect(page.getByText('Installing…', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await stop.click();
      await expect(page.getByText('Installation stopped.')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(stop).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Retry installation' }),
      ).toBeVisible();
      await noSidewaysScroll(page);
      await picture('installer-stopped');
      expect(installation.requested('POST')).toHaveLength(1);
      expect(installation.launches).toBe(1);
    });

    test(`Station's own download shows how far it is, also after coming back: ${width} ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme);
      }, theme);
      const id = 'kiro-kas-bundle';
      const name = 'Kiro (KAS, no CLI)';
      const engine = agentConnectionFixture({
        id,
        name,
        type: 'acp',
        config: { executionClass: 'connected' },
      });
      await page.route('**/api/connections/agents', (route) =>
        route.fulfill(json([engine])),
      );
      await page.route('**/api/connections/agents/catalog', (route) =>
        route.fulfill(json([])),
      );
      await page.route(`**/api/connections/${id}`, (route) =>
        route.fulfill(json(engine)),
      );
      await page.route('**/acp/connections', (route) =>
        route.fulfill(
          json([
            {
              id,
              name,
              command: 'station-managed:kiro-kas',
              args: [],
              enabled: true,
              status: 'available',
              modes: [],
              sessionId: null,
              mcpServers: [],
              currentModel: null,
            },
          ]),
        ),
      );
      let receivedBytes = 3_400_000;
      await page.route(`**/acp/connections/${id}/sign-in`, (route) =>
        route.fulfill(
          json({
            connectionId: id,
            engineName: name,
            status: {
              state: 'unauthenticated',
              source: 'station-vault',
              checkable: false,
            },
            credentials: [],
            allowed: { signIn: true, terminal: false },
            hostAuth: {
              status: { owner: 'station', state: 'signed-out' },
              identities: ['builder-id', 'identity-center'],
              policy: 'allowed',
              install: {
                installId: 'kiro-kas',
                version: '0.66.104',
                number: 'fixture.2',
                state: {
                  kind: 'installing',
                  startedAt: '2026-12-27T10:00:00.000Z',
                  receivedBytes,
                  totalBytes: 54_000_000,
                },
              },
              allowed: { install: true },
            },
          }),
        ),
      );
      const bar = page.getByRole('progressbar', {
        name: `Download of ${name}`,
      });
      await page.goto(`/customize/engines/${id}`);
      await expect(page.getByText('3 of 54 MB')).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText('This finishes by itself.')).toBeVisible();
      await noSidewaysScroll(page);
      await bar.scrollIntoViewIfNeeded();
      await capture(page, testInfo, `own-download-${width}-${theme}.png`);
      // Away, and back when it has got further.
      await page.goto('/customize/engines');
      await expect(bar).toHaveCount(0);
      receivedBytes = 20_000_000;
      await page.goBack();
      await expect(page.getByText('20 of 54 MB')).toBeVisible();
      await expect(bar).toHaveAttribute('value', '20000000');
    });
  }
}

// The tools beside the engines, in every state their rows can show.
const GIT_MISSING = {
  ready: false,
  install: {
    how: 'run',
    command: 'winget install --id Git.Git',
    asks: 'windows',
  },
};
const TOOL_STATES = [
  { name: 'nothing-there', git: GIT_MISSING, tool: {}, login: null },
  {
    name: 'installing-git',
    git: GIT_MISSING,
    installation: {
      state: 'running',
      number: 'fixture.1',
      tool: { id: 'git', name: 'Git' },
    },
    tool: {},
    login: null,
  },
  { name: 'fetching', tool: { received: 9_400_000 }, login: null },
  { name: 'refused', tool: { failure: 'not-as-published' }, login: null },
  { name: 'unreachable', tool: { failure: 'unreachable' }, login: null },
  { name: 'signed-out', tool: { found: 'station' }, login: null },
  { name: 'signed-in', tool: { found: 'station' }, login: 'example-account' },
] as const;
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the tools stand below the engines with an action only when needed: ${width} ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme);
      }, theme);
      await serveMissingEngine(page);
      let state: (typeof TOOL_STATES)[number] = TOOL_STATES[0];
      await page.route('**/api/connections/agents', (route) =>
        route.fulfill(
          json([
            agentConnectionFixture({
              id: 'claude',
              name: 'Claude Code',
              type: 'claude',
            }),
          ]),
        ),
      );
      await page.route('**/acp/installation', (route) =>
        route.fulfill(
          json(
            'installation' in state
              ? state.installation
              : { state: 'none', number: 'fixture.1' },
          ),
        ),
      );
      await page.route('**/api/coding/git/ready**', (route) =>
        route.fulfill(json('git' in state ? state.git : { ready: true })),
      );
      await page.route('**/api/github-tool', (route) =>
        route.fulfill(
          json({
            version: '2.108.0',
            bytes: 14_320_655,
            number: 'fixture.1',
            ...state.tool,
          }),
        ),
      );
      await page.route(
        '**/api/projects/repository-providers/github/account',
        (route) => route.fulfill(json({ login: state.login })),
      );
      const engine = page
        .getByRole('main')
        .getByText('Claude Code', { exact: true })
        .first();
      const tools = page.getByRole('region', {
        name: /^Tools on the Station computer/,
      });
      for (state of TOOL_STATES) {
        await page.goto('/customize/engines');
        await expect(tools).toBeVisible({ timeout: 30_000 });
        // The engines come first, also on a phone.
        expect((await engine.boundingBox())?.y).toBeLessThan(
          (await tools.boundingBox())?.y ?? 0,
        );
        // The account and installation can arrive after the tool names.
        const expected = {
          'nothing-there': 'Install Git',
          'installing-git': 'Installing Git…',
          fetching: 'Getting it…',
          refused: 'The download wasn’t what GitHub published',
          unreachable: 'Couldn’t reach GitHub',
          'signed-out': 'Signed out',
          'signed-in': 'Signed in as example-account',
        };
        await expect(
          tools.getByText(expected[state.name], { exact: true }),
        ).toBeVisible();
        if (state.name === 'fetching')
          await expect(tools.getByRole('progressbar')).toHaveAttribute(
            'value',
            String(state.tool.received),
          );
        // The title includes the status chip. Match the whole title so GitHub cannot pass for Git.
        const rows = tools.locator('.page-row');
        await expect(rows).toHaveCount(2);
        for (const [index, row] of (await rows.all()).entries()) {
          const title = row.locator('.page-row__title');
          await expect(title).toBeVisible();
          await expect(title).toHaveText(
            index === 0
              ? /^Git\s*(?:Not installed|Installing Git…|Installed)$/
              : /^GitHub\s*(?:Not set up|Getting it…|Signed out|Signed in)$/,
          );
          const button = row.locator('.page-row__control button');
          const installedGit = index === 0 && !('git' in state);
          await expect(button).toHaveCount(installedGit ? 0 : 1);
          if (installedGit) continue;
          const name = await title.boundingBox();
          const place = await button.boundingBox();
          expect(place?.x).toBeGreaterThan((name?.x ?? 0) + (name?.width ?? 0));
          const whole = await row.boundingBox();
          expect(place?.y).toBeLessThan(
            (whole?.y ?? 0) + (whole?.height ?? 0) / 2,
          );
        }
        await noSidewaysScroll(page);
        await tools.scrollIntoViewIfNeeded();
        await capture(
          page,
          testInfo,
          `tools-${state.name}-${width}-${theme}.png`,
        );
      }
      // Everything is fine: two calm rows, one of them without a button.
      await expect(tools.getByRole('button')).toHaveCount(1);
    });
  }
}
