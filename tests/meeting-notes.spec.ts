/** Installed Meeting Notes journeys. The audio path uses the real record store
 * and Agent with a local model fixture. Its optional macOS speech path downloads
 * the pinned tools and transcribes synthetic speech in the isolated E2E home.
 * Text, graph and indexed search exercise fixture responses.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Response as BrowserResponse, expect } from '@playwright/test';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';

import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';

const __filename = fileURLToPath(import.meta.url);
const PROJECT_DIR = join(dirname(__filename), '..');
const PLUGIN_DIR = join(PROJECT_DIR, 'examples', 'meeting-notes');
const API = resolveE2EApiBase();

const PLUGIN_NAME = 'meeting-notes';
const PROJECT_SLUG = 'meeting-notes-e2e';

let workspaceDir: string;

async function deleteProject(): Promise<void> {
  try {
    await authenticatedE2EFetch(`${API}/api/projects/${PROJECT_SLUG}`, {
      method: 'DELETE',
    });
  } catch {}
}

async function deletePlugin(): Promise<void> {
  try {
    await authenticatedE2EFetch(`${API}/api/plugins/${PLUGIN_NAME}`, {
      method: 'DELETE',
    });
  } catch {}
}

const PERSONAL_ROOT = {
  id: 'root:personal',
  scope: { kind: 'personal' },
  adapterId: 'kit-default-store',
  storeRoot: '/mock/knowledge/personal',
  displayName: 'Personal knowledge store',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const RAW_RECORD = {
  id: 'rec_raw_1',
  type: 'raw',
  title: 'Meeting transcript — 2026-01-01T00:00:00.000Z',
  body: 'Alice: we should ship K5 this week.\nBob: agreed, roadmap first.',
  category: 'meeting-transcript',
  links: [],
  provenance: { agent: 'station.meeting-notes.capture' },
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const COMPILED_RECORD = {
  id: 'rec_compiled_1',
  type: 'compiled',
  title: 'Weekly sync',
  body: 'Discussed roadmap.\n\nAction items:\n- Ship K5',
  category: 'meeting-note',
  links: [{ target_id: 'rec_raw_1', kind: 'source' }],
  provenance: {
    agent: 'station.meeting-notes.compile',
    source_ids: ['rec_raw_1'],
  },
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const GRAPH_FIXTURE = {
  nodes: [
    {
      id: 'rec_raw_1',
      type: 'raw',
      title: RAW_RECORD.title,
      category: 'meeting-transcript',
    },
    {
      id: 'rec_compiled_1',
      type: 'compiled',
      title: COMPILED_RECORD.title,
      category: 'meeting-note',
    },
  ],
  edges: [{ source: 'rec_compiled_1', target: 'rec_raw_1', kind: 'source' }],
};

function jsonBody(data: unknown): string {
  return JSON.stringify({ success: true, data });
}

/** Every `/api/knowledge/*` route this plugin's three tabs touch, mocked in
 * one place (the "capture" record-POST branch inspects the request body to
 * distinguish the raw-transcript call from the compile call, since both hit
 * the same `POST .../records` path). */
async function mockKnowledgeRoutes(
  page: import('@playwright/test').Page,
): Promise<void> {
  await page.route('**/api/knowledge/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;
    const method = request.method();

    if (pathname === '/api/knowledge/roots' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody([PERSONAL_ROOT]),
      });
    }

    if (
      pathname === '/api/knowledge/roots/root%3Apersonal/records' &&
      method === 'POST'
    ) {
      const payload = request.postDataJSON() as { type?: string };
      const data = payload?.type === 'compiled' ? COMPILED_RECORD : RAW_RECORD;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody(data),
      });
    }

    if (
      pathname ===
        '/api/knowledge/roots/root%3Apersonal/records/rec_compiled_1' &&
      method === 'GET'
    ) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody(COMPILED_RECORD),
      });
    }

    if (
      pathname === '/api/knowledge/roots/root%3Apersonal/records/rec_raw_1' &&
      method === 'GET'
    ) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody(RAW_RECORD),
      });
    }

    if (
      pathname === '/api/knowledge/roots/root%3Apersonal/graph' &&
      method === 'GET'
    ) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody(GRAPH_FIXTURE),
      });
    }

    if (pathname === '/api/knowledge/index/search' && method === 'POST') {
      const payload = request.postDataJSON() as { query?: string };
      if (payload?.query === 'NO_EMBEDDER_TRIGGER') {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: 'No embedding provider connection is configured',
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: jsonBody([
          {
            recordId: 'rec_compiled_1',
            rootId: 'root:personal',
            score: 0.93,
            title: COMPILED_RECORD.title,
            excerpt: 'Discussed roadmap. Action items: Ship K5',
            category: 'meeting-note',
          },
        ]),
      });
    }

    return rejectUnexpectedFixtureRequest(route);
  });

  // The compile agent invoke — mocked regardless of the plugin-namespaced
  // resolved agent slug (e.g. `meeting-notes:compile`).
  await page.route('**/agents/**/invoke', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        response: {
          title: 'Weekly sync',
          summary: 'Discussed roadmap.',
          actionItems: ['Ship K5'],
        },
      }),
    }),
  );
}

test.describe('Meeting Notes plugin', () => {
  test.describe.configure({ mode: 'serial' });

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
  test.beforeAll(async ({}, testInfo) => {
    // A cold plugin build may legitimately approach the child process's
    // 120-second ceiling. Keep Playwright from killing the hook at its 30s
    // default while the bounded build is still healthy.
    testInfo.setTimeout(150_000);
    // Build only the plugin sources outside Station, as an external author would.
    workspaceDir = mkdtempSync(join(tmpdir(), 'meeting-notes-e2e-workspace-'));
    const standalone = join(workspaceDir, PLUGIN_NAME);
    cpSync(PLUGIN_DIR, standalone, {
      recursive: true,
      filter: (path) =>
        path !== join(PLUGIN_DIR, 'dist') &&
        path !== join(PLUGIN_DIR, 'node_modules'),
    });
    buildExamplePlugin(standalone, 120_000);

    await deletePlugin();
    await deleteProject();

    const install = await installPluginWithConsent(API, standalone);
    expect(install.success).toBe(true);
    expect(install.plugin.name).toBe(PLUGIN_NAME);
    expect(install.plugin.hasBundle).toBe(true);

    const project = await (
      await authenticatedE2EFetch(`${API}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Meeting Notes E2E',
          slug: PROJECT_SLUG,
          workingDirectory: workspaceDir,
        }),
      })
    ).json();
    expect(project.success).toBe(true);

    const layout = await (
      await authenticatedE2EFetch(
        `${API}/api/projects/${PROJECT_SLUG}/layouts/from-plugin`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plugin: PLUGIN_NAME }),
        },
      )
    ).json();
    expect(layout.success).toBe(true);
    expect(layout.data.slug).toBe('meeting-notes');
  });

  test.afterAll(async () => {
    await deleteProject();
    await deletePlugin();
    if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
  });

  test('capture: saves a raw transcript, then compiles a linked note with a provenance link', async ({
    page,
  }) => {
    const recordPosts: Array<{ type?: string }> = [];
    await mockKnowledgeRoutes(page);
    await page.route(
      '**/api/knowledge/roots/root%3Apersonal/records',
      async (route) => {
        if (route.request().method() === 'POST') {
          recordPosts.push(route.request().postDataJSON());
        }
        return route.fallback();
      },
    );

    await page.goto(`/projects/${PROJECT_SLUG}/layouts/meeting-notes`);

    const captureTab = page.getByRole('button', { name: 'Capture' });
    await expect(captureTab).toBeVisible({ timeout: 20_000 });

    await page.getByTestId('mn-root-select').selectOption('root:personal');
    await page
      .getByTestId('mn-transcript')
      .fill('Alice: we should ship K5 this week.\nBob: agreed, roadmap first.');

    const saveButton = page.getByTestId('mn-save-transcript');
    await expect(saveButton).toBeEnabled();
    await saveButton.click();

    await page.getByText('Transcript record details', { exact: true }).click();
    await expect(page.getByText('rec_raw_1', { exact: true })).toBeVisible();
    await expect(page.getByTestId('mn-raw-record')).toContainText('rec_raw_1', {
      timeout: 15_000,
    });

    const compileButton = page.getByTestId('mn-compile');
    await expect(compileButton).toBeEnabled();
    await compileButton.click();

    await page.getByText('Note and source details', { exact: true }).click();
    await expect(
      page.getByText('rec_compiled_1', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('rec_raw_1', { exact: true })).toBeVisible();
    await expect(page.getByTestId('mn-compiled-record')).toContainText(
      'rec_compiled_1',
      { timeout: 15_000 },
    );
    // Provenance link asserted in the UI...
    await expect(page.getByTestId('mn-compiled-record')).toContainText(
      'rec_raw_1',
    );
    await expect(page.getByTestId('mn-compiled-record')).toContainText(
      'source',
    );

    // ...and in the actual request bodies sent to the record-CRUD route.
    expect(recordPosts).toHaveLength(2);
    expect(recordPosts[0]).toMatchObject({
      type: 'raw',
      body: 'Alice: we should ship K5 this week.\nBob: agreed, roadmap first.',
      provenance: { agent: 'station.meeting-notes.capture' },
    });
    expect(recordPosts[1]).toMatchObject({
      type: 'compiled',
      title: 'Weekly sync',
      links: [{ target_id: 'rec_raw_1', kind: 'source' }],
      provenance: {
        agent: 'station.meeting-notes.compile',
        source_ids: ['rec_raw_1'],
      },
    });
  });

  test('an installed assistant records browser audio and saves a linked note through the compiler Agent', async ({
    page,
  }, info) => {
    const real = process.env.STATION_REAL_SPEECH === '1';
    info.setTimeout(real ? 300_000 : 60_000);
    async function write(path: string, body: unknown, method = 'POST') {
      const response = await authenticatedE2EFetch(`${API}/api/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      expect(result.success, JSON.stringify(result)).toBe(true);
      return result.data;
    }
    const speech = (enabled: boolean) =>
      write('feature-previews/local-speech', { enabled }, 'PUT');
    const assistant = (enabled: boolean) =>
      write(
        `plugins/${PLUGIN_NAME}/settings`,
        {
          settings: {
            meetingAssistant: enabled,
            summaryTemplate: enabled
              ? 'Highlight technical decisions from the team.'
              : '',
          },
        },
        'PUT',
      );
    const url = `/projects/${PROJECT_SLUG}/layouts/meeting-notes`;
    async function openCapture() {
      await page.goto(url);
      // The Project shell renders its tabs before loading the plugin bundle.
      await page
        .getByRole('button', { name: 'Capture', exact: true })
        .waitFor();
      await page
        .getByRole('status', { name: 'Loading extension layout' })
        .waitFor({ state: 'hidden' });
      await expect(page.getByTestId('mn-transcript')).toBeVisible();
    }
    await openCapture();
    await expect(page.getByLabel('Meeting assistant')).toHaveCount(0);
    const requests: unknown[] = [];
    const port = process.env.STATION_MEETING_TEST_OLLAMA_PORT;
    if (port && (!real || !/^\d{4,5}$/.test(port)))
      throw new Error(
        'Local model proof requires a loopback port and STATION_REAL_SPEECH=1.',
      );
    const model = port ? 'qwen2.5:3b' : 'station-meeting-test:latest';
    const connectionId = 'meeting-notes-fixture';
    const fixture = port
      ? { origin: `http://127.0.0.1:${port}`, server: null }
      : await startOllamaFixture(
          model,
          (body) => requests.push(body),
          JSON.stringify({
            title: 'Weekly sync',
            summary: 'Discussed the update.',
            actionItems: ['Ship on Friday'],
          }),
        );
    try {
      const root = await write('knowledge/roots', {
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: join(workspaceDir, 'records'),
      });
      try {
        await write('connections', {
          id: connectionId,
          kind: 'model',
          type: 'ollama',
          name: 'Meeting Notes fixture',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: fixture.origin, defaultModel: model },
          status: 'ready',
          prerequisites: [],
        });
        await assistant(true);
        await openCapture();
        await expect(
          page.getByText(/Enable Local speech in Settings/),
        ).toBeVisible();
        await speech(true);
        let wave = '';
        let call = '';
        if (real) {
          const file = join(workspaceDir, 'meeting.wav');
          execFileSync(
            '/usr/bin/say',
            [
              '-o',
              file,
              '--data-format=LEI16@16000',
              'Welcome to the Station meeting. We will ship the update on Friday. Thank you for joining this meeting.',
            ],
            { windowsHide: true },
          );
          wave = readFileSync(file).toString('base64');
          const other = join(workspaceDir, 'remote.wav');
          execFileSync(
            '/usr/bin/say',
            [
              '-o',
              other,
              '--data-format=LEI16@16000',
              'I will write the release notes and send them to the team today.',
            ],
            { windowsHide: true },
          );
          call = readFileSync(other).toString('base64');
          await write('media-tools/download', { consent: true });
          await expect
            .poll(
              async () => {
                const status = await (
                  await authenticatedE2EFetch(`${API}/api/media-tools/status`)
                ).json();
                return status.data.components.map(
                  (c: { resolution: { status: string } }) =>
                    c.resolution.status,
                );
              },
              { timeout: 180_000, intervals: [1000, 3000] },
            )
            .toEqual(['ready', 'ready', 'ready']);
        } else {
          await page.route('**/api/transcription', (route) =>
            route.fulfill({
              json: {
                success: true,
                data: {
                  status: 'transcribed',
                  durationMs: 1000,
                  segments: [
                    {
                      startMs: 0,
                      endMs: 1000,
                      text: 'Station meeting',
                      tokens: [],
                    },
                  ],
                },
              },
            }),
          );
        }
        // Synthetic media inputs. Chromium still encodes both actual streams.
        await page.addInitScript(
          ({ wave, call }) => {
            for (const [method, encoded] of [
              ['getUserMedia', wave],
              ['getDisplayMedia', call],
            ]) {
              Object.defineProperty(navigator.mediaDevices, method, {
                value: async () => {
                  document.documentElement.dataset[method] = 'requested';
                  const ctx = new AudioContext();
                  await ctx.resume();
                  const sink = ctx.createMediaStreamDestination();
                  const audio = ctx.createBufferSource();
                  audio.buffer = encoded
                    ? await ctx.decodeAudioData(
                        Uint8Array.from(atob(encoded), (x) => x.charCodeAt(0))
                          .buffer,
                      )
                    : ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
                  audio.connect(sink);
                  audio.onended = () => {
                    document.documentElement.dataset[method] = 'ended';
                  };
                  audio.start(ctx.currentTime + 0.2);
                  return sink.stream;
                },
              });
            }
          },
          { wave, call },
        );
        await openCapture();
        await page.getByTestId('mn-root-select').selectOption(root.id);
        await page
          .getByLabel('Summary template')
          .selectOption({ label: 'Team template' });
        await page.getByLabel('Save and compile automatically').check();
        // Exercise the same untrusted presence hint delivered by the extension.
        await page.getByLabel('Watch for meetings').check();
        const presence = (joined: boolean) =>
          page.evaluate((active) => {
            window.dispatchEvent(
              new CustomEvent('station:meeting', {
                detail: {
                  call: active ? { id: 'fixture', service: 'Zoom' } : null,
                },
              }),
            );
          }, joined);
        await presence(true);
        const prompt = page.getByRole('heading', {
          name: 'Zoom call detected',
        });
        await expect(prompt).toBeVisible();
        await page.getByRole('button', { name: 'Open recorder' }).click();
        await expect(prompt).toBeFocused();
        for (const attribute of [
          'data-get-user-media',
          'data-get-display-media',
        ]) {
          expect(await page.locator('html').getAttribute(attribute)).toBeNull();
        }
        await page
          .getByRole('button', { name: 'Record until I leave' })
          .click();
        for (const attribute of [
          'data-get-user-media',
          'data-get-display-media',
        ]) {
          await expect(page.locator('html')).toHaveAttribute(
            attribute,
            'ended',
            { timeout: 15000 },
          );
        }
        const invocation = page.waitForResponse('**/agents/compile/invoke', {
          timeout: real ? 90000 : 30000,
        });
        const uploads: BrowserResponse[] = [];
        page.on('response', (response) => {
          if (new URL(response.url()).pathname === '/api/transcription')
            uploads.push(response);
        });
        await presence(false);
        await expect(
          page.getByRole('button', { name: 'Keep recording' }),
        ).toBeVisible();
        const response = await invocation;
        expect(uploads).toHaveLength(2);
        for (const upload of uploads) {
          expect(upload.ok()).toBe(true);
          const audio = upload.request();
          expect(audio.headers()['content-type']).toContain('audio/webm');
          // Chromium exposes Blob bytes to routed fixtures. For real uploads
          // verify the distinct decoded speech in the stored record below.
          if (!real)
            expect(audio.postDataBuffer()?.length).toBeGreaterThan(100);
        }
        expect(response.ok(), await response.text()).toBe(true);
        expect(response.request().postDataJSON().input).toContain(
          'Highlight technical decisions from the team.',
        );
        if (!port) {
          expect(JSON.stringify(requests)).toContain('technical decisions');
          expect(JSON.stringify(requests)).toContain('untrusted data');
        }
        await expect(page.getByTestId('mn-transcript')).toHaveValue(
          /Mic: .*meeting/i,
        );
        await expect(page.getByTestId('mn-transcript')).toHaveValue(/Call: /);
        await expect(
          page.getByTestId('mn-compiled-record'),
          await response.text(),
        ).toBeVisible();
        await page
          .getByText('Note and source details', { exact: true })
          .click();
        await expect(
          page.getByTestId('mn-compiled-record').locator('code').first(),
        ).toBeVisible();
        const [note, source] = await page
          .getByTestId('mn-compiled-record')
          .locator('code')
          .allTextContents();
        const read = async (id: string) =>
          (
            await (
              await authenticatedE2EFetch(
                `${API}/api/knowledge/roots/${encodeURIComponent(root.id)}/records/${encodeURIComponent(id)}`,
              )
            ).json()
          ).data;
        const raw = await read(source);
        const compiled = await read(note);
        expect(raw.body).toMatch(/Mic: .*meeting/i);
        if (real) {
          expect(raw.body).toMatch(/Call: .*release notes/i);
          expect(raw.body).toMatch(/Friday/i);
        }
        expect(compiled).toMatchObject({
          links: [{ kind: 'source', target_id: source }],
        });
        expect(compiled.body).toMatch(/Friday/i);
        if (port) {
          await page
            .getByRole('button', { name: 'Library', exact: true })
            .click();
          await page.getByTestId('mn-root-select').selectOption(root.id);
          await page.getByTestId(`mn-graph-node-${source}`).click();
          await page
            .getByLabel('Ask about this meeting')
            .fill(
              'When will the update ship? Quote the exact full line with the date.',
            );
          await page
            .getByRole('button', { name: 'Ask about transcript' })
            .click();
          await expect(page.locator('.mn-review blockquote')).toContainText(
            /Friday/i,
            { timeout: 30000 },
          );
        } else {
          expect(compiled.title).toBe('Weekly sync');
          await page
            .locator('.mn-review summary')
            .filter({ hasText: 'Ship on Friday' })
            .click();
          await page.getByLabel('Follow-up title').fill('Review, then ship');
          await page
            .getByLabel('Reminder in local time')
            .fill('2031-03-17T11:30');
          const download = page.waitForEvent('download');
          await page.getByRole('button', { name: 'Download reminder' }).click();
          const file = await download;
          expect(file.suggestedFilename()).toBe('meeting-follow-up.ics');
          const event = readFileSync(await file.path(), 'utf8');
          expect(event).toContain('SUMMARY:Review\\, then ship');
          expect(event).toContain('BEGIN:VALARM');
          const created = page.waitForResponse(
            (r) =>
              new URL(r.url()).pathname === '/api/tasks' &&
              r.request().method() === 'POST',
          );
          await page
            .getByRole('button', { name: `Create Task in ${PROJECT_SLUG}` })
            .click();
          const response = await created;
          expect(response.ok(), await response.text()).toBe(true);
          expect(response.request().postDataJSON()).toEqual({
            projectId: PROJECT_SLUG,
            title: 'Review, then ship',
          });
          const task = (await response.json()).data;
          expect(task.title).toBe('Review, then ship');
          await expect(
            page.getByRole('button', { name: `Open Task in ${PROJECT_SLUG}` }),
          ).toBeVisible();
        }
      } finally {
        const removed = await authenticatedE2EFetch(
          `${API}/api/connections/${connectionId}`,
          { method: 'DELETE' },
        );
        expect(removed.ok || removed.status === 404).toBe(true);
        await speech(false);
        await assistant(false);
        expect(
          (
            await authenticatedE2EFetch(
              `${API}/api/knowledge/roots/${encodeURIComponent(root.id)}`,
              { method: 'DELETE' },
            )
          ).ok,
        ).toBe(true);
      }
    } finally {
      await closeFixtureServer(fixture.server);
    }
  });

  test('library: graph pane renders fixture nodes/edges and a selection detail panel', async ({
    page,
  }) => {
    await mockKnowledgeRoutes(page);

    await page.goto(`/projects/${PROJECT_SLUG}/layouts/meeting-notes`);
    await page.getByRole('button', { name: 'Library' }).click();

    await page.getByTestId('mn-root-select').selectOption('root:personal');

    await expect(page.getByTestId('mn-graph-node-rec_raw_1')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByTestId('mn-graph-node-rec_compiled_1'),
    ).toBeVisible();
    await expect(page.getByTestId('mn-graph-edge')).toHaveCount(1);

    await page.getByTestId('mn-graph-node-rec_compiled_1').click();

    await expect(page.getByTestId('mn-graph-detail-title')).toHaveText(
      'Weekly sync',
      { timeout: 10_000 },
    );
    await expect(page.getByTestId('mn-graph-detail-body')).toContainText(
      'Discussed roadmap',
    );
    await expect(
      page.getByTestId('mn-graph-detail-link-rec_raw_1'),
    ).toBeVisible();
  });

  test('ask: a query returns provenance-linked answer cards, and a second query shows the honest NO_EMBEDDER state', async ({
    page,
  }) => {
    await mockKnowledgeRoutes(page);

    await page.goto(`/projects/${PROJECT_SLUG}/layouts/meeting-notes`);
    await page.getByRole('button', { name: 'Ask', exact: true }).click();

    await page
      .getByTestId('mn-ask-query')
      .fill('what did we decide about the roadmap?');
    await page.getByTestId('mn-ask-submit').click();

    const result = page.getByTestId('mn-ask-result');
    await expect(result).toBeVisible({ timeout: 15_000 });
    await expect(result).toContainText('Weekly sync');
    await expect(result).toContainText(
      'Discussed roadmap. Action items: Ship K5',
    );

    await page.getByTestId('mn-ask-source-link-rec_compiled_1').click();
    await expect(page.getByTestId('mn-ask-detail')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId('mn-ask-detail')).toContainText(
      'Weekly sync',
    );

    // A second query, engineered to surface the honest NO_EMBEDDER_ERROR
    // state — never a generic/blank failure.
    await page.getByTestId('mn-ask-query').fill('NO_EMBEDDER_TRIGGER');
    await page.getByTestId('mn-ask-submit').click();

    await expect(page.getByText('No embedding model configured')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('mn-ask-configure-embedder')).toBeVisible();
  });
});
