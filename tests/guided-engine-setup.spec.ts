import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentMetadata } from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { expect } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { test } from './helpers/fixture-audit';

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
      const json = (data: unknown) => ({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data }),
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
      const capture = async (stage: string) => {
        const name = `${stage}-${width}-${theme}.png`;
        const path = testInfo.outputPath(name);
        await page.screenshot({
          path: testInfo.outputPath(name),
          fullPage: true,
          animations: 'disabled',
        });
        if (process.env.STATION_GUIDED_SETUP_CAPTURE_DIR) {
          await mkdir(process.env.STATION_GUIDED_SETUP_CAPTURE_DIR, {
            recursive: true,
          });
          await copyFile(
            path,
            join(process.env.STATION_GUIDED_SETUP_CAPTURE_DIR, name),
          );
        }
      };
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
      await capture('chooser');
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
      await capture('installer-review');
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
      await capture('station-tools');
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(page).toHaveURL(/\/customize\/engines\/antigravity$/);
      // The engine's page has one title: its name with its state beside it.
      const title = page.getByRole('heading', { level: 1 });
      await expect(title).toHaveCount(1);
      await expect(title).toContainText('Google Antigravity');
      await expect(title.locator('.status-pill')).toBeVisible();
      // The way back is the page's own eyebrow, at both widths, and the engine
      // is listed. At 1440 the toolbar's breadcrumb carries an Engines link
      // too, so the link is the one inside the page.
      await page
        .getByRole('main')
        .getByRole('link', { name: 'Engines', exact: true })
        .click();
      await expect(page).toHaveURL(/\/customize\/engines$/);
      await expect(
        page.getByText('Google Antigravity', { exact: true }).first(),
      ).toBeVisible();
      await capture('connected-engine');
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
    const json = (data: unknown) => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    });
    const terminal = {
      projectSlug: '.engine-install',
      projectId: '.engine-install',
      bindingKey: 'install:antigravity',
      terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
      operationId: '00000000-0000-4000-8000-000000000001',
      status: 'exited',
      exitCode: 127,
    };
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
            terminalId: terminal.terminalId,
            status: 'exited',
            replayThrough: 1,
            readOnly: true,
            maxOutstandingOutputFrames: 128,
          }),
        );
        const output = Buffer.from(
          '$ reviewed-installer\r\nsh: 1: npm: not found\r\n',
        );
        const frame = Buffer.alloc(13 + output.length);
        frame.writeUInt8(2, 0);
        frame.writeUInt32BE(request.channel, 1);
        frame.writeBigUInt64BE(1n, 5);
        output.copy(frame, 13);
        socket.send(frame);
      });
    });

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
