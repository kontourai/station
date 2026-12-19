import { chmod, mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ExternalSessionHistoryImport,
  ExternalSessionHistoryPage,
  ExternalSessionHistorySettings,
  ExternalSessionHistorySettingsUpdate,
} from '@kontourai/station-contracts/orchestration';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ClaudeTranscriptSessionSource } from '../../providers/sessions/claude-transcript-session-source.js';
import { CodexRolloutSessionSource } from '../../providers/sessions/codex-rollout-session-source.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import { AttachedSessionFollowService } from '../../services/orchestration/attached-session-follow-service.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import {
  ExternalSessionHistorySettingsStore,
  externalSessionHistorySettingsPath,
} from '../../services/orchestration/external-session-history-settings.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../tools/station-control-shared.js';
import { createLogger } from '../../utils/logger.js';
import { createExternalSessionHistoryRoutes } from '../external-session-history.js';
import { createFeaturePreviewRoutes } from '../system/feature-previews.js';

// Fixture provider stores only: Claude reads a temp config dir and Codex a
// temp Codex home, never the real home directory.
const temp = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const operation = (n: number) => n.toString(16).padStart(32, '0');
const logger = createLogger({ name: 'external-history-test', level: 'error' });

async function writeCodexRollout(codexHome: string, cwd: string) {
  const directory = join(codexHome, 'sessions', '2026', '04', '01');
  await mkdir(directory, { recursive: true });
  const file = join(directory, 'rollout-codex-older.jsonl');
  const envelope = (type: string, payload: Record<string, unknown>) =>
    JSON.stringify({ timestamp: '2026-04-01T00:00:01.000Z', type, payload });
  await writeFile(
    file,
    `${[
      JSON.stringify({
        timestamp: '2026-04-01T00:00:00.000Z',
        type: 'session_meta',
        payload: {
          id: 'codex-older',
          session_id: 'codex-older',
          cwd,
          source: 'cli',
        },
      }),
      envelope('event_msg', { type: 'task_started', turn_id: 't1' }),
      envelope('response_item', {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Codex question' }],
      }),
      envelope('response_item', {
        type: 'message',
        id: 'message-1',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Codex answer' }],
      }),
      envelope('event_msg', { type: 'task_complete', turn_id: 't1' }),
    ].join('\n')}\n`,
  );
  const early = new Date('2026-04-01T00:20:00.000Z');
  await utimes(file, early, early);
}

async function fixture({
  turns = 3,
  maxEvents = 64,
}: {
  turns?: number;
  maxEvents?: number;
} = {}) {
  const home = temp('station-external-history-lifecycle-');
  const cwd = join(home, 'work');
  const transcripts = join(home, 'projects', 'work');
  const codexHome = join(home, 'codex-home');
  await mkdir(cwd);
  await mkdir(transcripts, { recursive: true });
  const rows: string[] = [];
  for (let turn = 0; turn < turns; turn++) {
    rows.push(
      JSON.stringify({
        sessionId: 'older-session',
        cwd,
        timestamp: `2026-04-01T00:0${turn}:00.000Z`,
        type: 'user',
        uuid: `u${turn}`,
        message: { role: 'user', content: `Question ${turn}` },
      }),
      JSON.stringify({
        sessionId: 'older-session',
        cwd,
        timestamp: `2026-04-01T00:0${turn}:30.000Z`,
        type: 'assistant',
        uuid: `a${turn}`,
        message: { content: [{ type: 'text', text: `Answer ${turn}` }] },
      }),
    );
  }
  const file = join(transcripts, 'older-session.jsonl');
  await writeFile(file, `${rows.join('\n')}\n`);
  const early = new Date('2026-04-01T00:10:00.000Z');
  await utimes(file, early, early);
  await writeCodexRollout(codexHome, cwd);

  const settings = new ExternalSessionHistorySettingsStore({
    homeDir: home,
    logger,
    acpListing: () => false,
  });
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanups.push(async () => store.close());

  /** The caller every request carries; tests change it between requests. */
  const caller = { owner: true, agent: false };
  const owner = {
    get current() {
      return caller.owner;
    },
    set current(value: boolean) {
      caller.owner = value;
    },
  };
  const mount = () => {
    const source = new ClaudeTranscriptSessionSource({
      configDir: home,
      maxEvents,
    });
    const codex = new CodexRolloutSessionSource({ homeDir: codexHome });
    const follow = new AttachedSessionFollowService({
      sources: [source, codex],
      eventStore: store,
      eventBus: new EventBus(),
      listProjects: () => [],
    });
    cleanups.push(() => follow.stop());
    const app = new Hono();
    app.use('*', async (c, next) => {
      const principal = {
        credential: 'device',
        authority: 'device-credential' as const,
        source: 'session' as const,
        ...(caller.owner ? { standing: 'owner-device' as const } : {}),
      };
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
      bindRuntimeLocalOperator(c.req.raw, principal);
      await next();
    });
    app.route(
      '/external-history',
      createExternalSessionHistoryRoutes({
        follow,
        settings,
        isOwnerCurrent: () => caller.owner,
      }),
    );
    return { app, source, codex, follow };
  };

  const list = async (app: Hono, provider = 'claude') => {
    const response = await app.request(
      `/external-history?provider=${provider}`,
    );
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: ExternalSessionHistoryPage;
    };
    expect(data.sessions).toHaveLength(1);
    return data.sessions[0].id;
  };

  /** Changes the setting through its route, as Settings does. */
  const change = async (
    app: Hono,
    patch: ExternalSessionHistorySettingsUpdate,
    headers: Record<string, string> = {},
  ) =>
    app.request('/external-history/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(patch),
    });

  /** Imports until the server reports no more pages, as the SDK does. */
  const importAll = async (app: Hono, id: string, first: number) => {
    let n = first;
    let result: ExternalSessionHistoryImport;
    do {
      const response = await app.request(
        `/external-history/${id}/import?operationId=${operation(n++)}`,
        { method: 'POST' },
      );
      expect(response.status).toBe(200);
      ({ data: result } = (await response.json()) as {
        data: ExternalSessionHistoryImport;
      });
    } while (result.more);
    return result;
  };

  const transcriptEvents = () =>
    store
      .listEvents()
      .filter(({ payload }) => payload.method === 'content.text-delta');

  return {
    home,
    file,
    settings,
    store,
    owner,
    caller,
    mount,
    list,
    change,
    importAll,
    transcriptEvents,
  };
}

/** The setting on with only Claude Code consented, through the route. */
async function claudeOnly(f: Awaited<ReturnType<typeof fixture>>, app: Hono) {
  const response = await f.change(app, {
    enabled: true,
    providers: { claude: true },
  });
  expect(response.status).toBe(200);
}

test('everything is off by default: no route reads a provider store or writes a record', async () => {
  const f = await fixture();
  const { app, source, codex } = f.mount();
  const settings = await app.request('/external-history/settings');
  expect(settings.status).toBe(200);
  await expect(settings.json()).resolves.toEqual({
    success: true,
    data: {
      enabled: false,
      providers: {
        claude: false,
        codex: false,
        opencode: false,
        grok: false,
        acp: false,
      },
      acpListing: false,
    },
  });
  // Consent alone does not open anything while the setting is off.
  expect(
    (await f.change(app, { providers: { claude: true, codex: true } })).status,
  ).toBe(200);
  const spies = [
    vi.spyOn(source, 'discover'),
    vi.spyOn(source, 'read'),
    vi.spyOn(codex, 'discover'),
    vi.spyOn(codex, 'read'),
  ];
  const id = 'f'.repeat(64);
  for (const [path, method] of [
    ['/external-history', 'GET'],
    ['/external-history?provider=claude', 'GET'],
    ['/external-history?provider=codex', 'GET'],
    [`/external-history/${id}/transcript`, 'GET'],
    [`/external-history/${id}/import?operationId=${operation(1)}`, 'POST'],
    [`/external-history/${id}/import/${operation(1)}`, 'DELETE'],
  ] as const) {
    const response = await app.request(path, { method });
    expect(response.status, `${method} ${path}`).toBe(404);
    // The code and preview ID clients of the retired preview already read.
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'external-session-history',
      reason: 'history_off',
      settingsPath:
        '/settings?view=host-runtime&highlight=external-session-history',
    });
  }
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('with the setting on, a consented provider is read and an unconsented one is refused unread', async () => {
  const f = await fixture();
  const { app, codex } = f.mount();
  await claudeOnly(f, app);
  const codexDiscover = vi.spyOn(codex, 'discover');
  const codexRead = vi.spyOn(codex, 'read');

  // All engines: only the consented provider is listed.
  const all = await app.request('/external-history');
  expect(all.status).toBe(200);
  const { data } = (await all.json()) as { data: ExternalSessionHistoryPage };
  expect(data.sessions.map(({ provider }) => provider)).toEqual(['claude']);
  await f.list(app, 'claude');

  const refused = await app.request('/external-history?provider=codex');
  expect(refused.status).toBe(404);
  await expect(refused.json()).resolves.toMatchObject({
    code: 'feature_preview_disabled',
    reason: 'provider_not_consented',
    provider: 'codex',
  });
  expect(codexDiscover).not.toHaveBeenCalled();
  expect(codexRead).not.toHaveBeenCalled();

  // No consented provider at all refuses an all-engines listing too.
  await f.change(app, { providers: { claude: false } });
  const none = await app.request('/external-history');
  expect(none.status).toBe(404);
  await expect(none.json()).resolves.toMatchObject({
    reason: 'provider_not_consented',
  });
  expect(codexDiscover).not.toHaveBeenCalled();
});

test('withdrawing a provider mid-session stops browsing it on the next request; others keep working', async () => {
  const f = await fixture();
  const { app, source, codex } = f.mount();
  await f.change(app, {
    enabled: true,
    providers: { claude: true, codex: true },
  });
  const codexId = await f.list(app, 'codex');
  const claudeId = await f.list(app, 'claude');
  expect(
    (await app.request(`/external-history/${codexId}/transcript`)).status,
  ).toBe(200);
  const before = (await (await app.request('/external-history')).json()) as {
    data: ExternalSessionHistoryPage;
  };
  expect(before.data.sessions.map(({ provider }) => provider).sort()).toEqual([
    'claude',
    'codex',
  ]);

  await f.change(app, { providers: { codex: false } });
  const codexDiscover = vi.spyOn(codex, 'discover');
  const codexRead = vi.spyOn(codex, 'read');
  for (const [path, method] of [
    ['/external-history?provider=codex', 'GET'],
    [`/external-history/${codexId}/transcript`, 'GET'],
    [`/external-history/${codexId}/import?operationId=${operation(1)}`, 'POST'],
  ] as const) {
    const response = await app.request(path, { method });
    expect(response.status, `${method} ${path}`).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      reason: 'provider_not_consented',
      provider: 'codex',
    });
  }
  expect(codexDiscover).not.toHaveBeenCalled();
  expect(codexRead).not.toHaveBeenCalled();
  expect(f.store.readSessions()).toEqual([]);

  // An all-engines listing drops the withdrawn provider, even from a page
  // cached while it was consented.
  const all = await app.request('/external-history');
  const { data } = (await all.json()) as { data: ExternalSessionHistoryPage };
  expect(data.sessions.map(({ provider }) => provider)).toEqual(['claude']);
  const claudeRead = vi.spyOn(source, 'read');
  expect(
    (await app.request(`/external-history/${claudeId}/transcript`)).status,
  ).toBe(200);
  expect(claudeRead).toHaveBeenCalled();
  expect(codexRead).not.toHaveBeenCalled();
});

test('withdrawing the provider mid-import stops it before anything from that read is saved', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  const entered = deferred();
  const release = deferred();
  const read = source.read.bind(source);
  vi.spyOn(source, 'read').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return read(...args);
  });
  const pending = app.request(
    `/external-history/${id}/import?operationId=${operation(1)}`,
    { method: 'POST' },
  );
  await entered.promise;
  // The master switch stays on: only this provider's consent is withdrawn.
  expect((await f.change(app, { providers: { claude: false } })).status).toBe(
    200,
  );
  release.resolve();
  const response = await pending;
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toMatchObject({
    code: 'feature_preview_disabled',
    reason: 'provider_not_consented',
    provider: 'claude',
  });
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('turning the setting off stops browsing on the next request', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  const discover = vi.spyOn(source, 'discover');
  const read = vi.spyOn(source, 'read');
  await f.change(app, { enabled: false });
  expect((await app.request('/external-history?provider=claude')).status).toBe(
    404,
  );
  expect((await app.request(`/external-history/${id}/transcript`)).status).toBe(
    404,
  );
  expect(
    (
      await app.request(
        `/external-history/${id}/import?operationId=${operation(1)}`,
        { method: 'POST' },
      )
    ).status,
  ).toBe(404);
  expect(discover).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(f.store.readSessions()).toEqual([]);

  // Losing owner standing is refused the same way, before any read.
  await f.change(app, { enabled: true });
  f.owner.current = false;
  expect((await app.request(`/external-history/${id}/transcript`)).status).toBe(
    403,
  );
  expect(read).not.toHaveBeenCalled();
});

test('only the owner, in person and not an agent, can read or change the setting', async () => {
  const f = await fixture();
  const { app } = f.mount();
  const saved = () =>
    readFile(externalSessionHistorySettingsPath(f.home), 'utf8').catch(
      () => 'absent',
    );
  const before = await saved();

  f.caller.owner = false;
  expect((await app.request('/external-history/settings')).status).toBe(403);
  const refused = await f.change(app, {
    enabled: true,
    providers: { claude: true },
  });
  expect(refused.status).toBe(403);
  expect(await saved()).toBe(before);

  // The owner's credential used by an agent tool cannot change it either.
  f.caller.owner = true;
  const agent = await f.change(
    app,
    { enabled: true, providers: { claude: true } },
    { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
  );
  expect(agent.status).toBe(403);
  expect(await saved()).toBe(before);
  expect(f.settings.read().enabled).toBe(false);

  // An unknown provider or field is refused and saves nothing.
  const unknown = await app.request('/external-history/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providers: { cursor: true } }),
  });
  expect(unknown.status).toBe(400);
  expect(await saved()).toBe(before);

  const allowed = await f.change(app, {
    enabled: true,
    providers: { claude: true },
  });
  expect(allowed.status).toBe(200);
  await expect(allowed.json()).resolves.toMatchObject({
    data: { enabled: true, providers: { claude: true, codex: false } },
  });
});

test('an unreadable setting refuses every read of provider history', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  await claudeOnly(f, app);
  await writeFile(externalSessionHistorySettingsPath(f.home), '{not json');
  const discover = vi.spyOn(source, 'discover');
  const response = await app.request('/external-history?provider=claude');
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toMatchObject({
    reason: 'history_off',
  });
  expect(discover).not.toHaveBeenCalled();
});

async function savePreviewChoice(home: string, enabled: boolean) {
  await mkdir(join(home, 'config'), { recursive: true });
  await writeFile(
    join(home, 'config', 'feature-previews.json'),
    JSON.stringify({ 'external-session-history': { enabled } }),
  );
}

test('a home whose saved preview choice was on keeps working after the upgrade', async () => {
  const f = await fixture();
  await savePreviewChoice(f.home, true);
  await expect(f.settings.migrateFromPreview()).resolves.toEqual({
    outcome: 'migrated',
    previewEnabled: true,
  });
  const { app } = f.mount();
  const settings = (await (
    await app.request('/external-history/settings')
  ).json()) as { data: ExternalSessionHistorySettings };
  // Every provider it could already reach; ACP needed the environment
  // opt-in, which is not set here.
  expect(settings.data).toEqual({
    enabled: true,
    providers: {
      claude: true,
      codex: true,
      opencode: true,
      grok: true,
      acp: false,
    },
    acpListing: false,
  });
  const id = await f.list(app, 'claude');
  await f.list(app, 'codex');
  expect((await f.importAll(app, id, 1)).threadId).toEqual(expect.any(String));

  // It runs once: a later choice is never replaced by the old preview's.
  await f.change(app, { providers: { codex: false } });
  await expect(f.settings.migrateFromPreview()).resolves.toEqual({
    outcome: 'already-saved',
  });
  expect(f.settings.read().providers.codex).toBe(false);
});

test('the preview carry-over consents ACP only when its environment opt-in is set', async () => {
  const home = temp('station-external-history-acp-');
  await savePreviewChoice(home, true);
  const settings = new ExternalSessionHistorySettingsStore({
    homeDir: home,
    acpListing: () => true,
  });
  await settings.migrateFromPreview();
  expect(settings.read()).toMatchObject({
    enabled: true,
    providers: { acp: true, claude: true },
    acpListing: true,
  });
});

for (const [name, choice] of [
  ['off', false],
  ['never saved', undefined],
] as const) {
  test(`a home whose preview choice was ${name} keeps everything off`, async () => {
    const f = await fixture();
    if (choice !== undefined) await savePreviewChoice(f.home, choice);
    await expect(f.settings.migrateFromPreview()).resolves.toEqual({
      outcome: 'migrated',
      previewEnabled: false,
    });
    expect(f.settings.read()).toEqual({
      enabled: false,
      providers: {
        claude: false,
        codex: false,
        opencode: false,
        grok: false,
        acp: false,
      },
      acpListing: false,
    });
    const { app, source } = f.mount();
    const discover = vi.spyOn(source, 'discover');
    expect(
      (await app.request('/external-history?provider=claude')).status,
    ).toBe(404);
    expect(discover).not.toHaveBeenCalled();
  });
}

test('an unreadable preview choice writes nothing, so the setting stays off and the next start retries', async () => {
  const f = await fixture();
  await mkdir(join(f.home, 'config'), { recursive: true });
  await writeFile(join(f.home, 'config', 'feature-previews.json'), '{broken');
  await expect(f.settings.migrateFromPreview()).resolves.toEqual({
    outcome: 'preview-unreadable',
  });
  await expect(
    readFile(externalSessionHistorySettingsPath(f.home)),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.settings.enabled()).toBe(false);
  await savePreviewChoice(f.home, true);
  await expect(f.settings.migrateFromPreview()).resolves.toMatchObject({
    outcome: 'migrated',
    previewEnabled: true,
  });
});

test('older clients see a read-only graduated catalog entry that mirrors the setting', async () => {
  const f = await fixture();
  const { app } = f.mount();
  const registry = new FeaturePreviewRegistry(f.home, logger);
  const catalog = new Hono();
  catalog.route(
    '/api/feature-previews',
    createFeaturePreviewRoutes(registry, logger, {
      hostSettings: true,
      externalSessionHistory: f.settings,
    }),
  );
  const entry = async () => {
    const response = await catalog.request('/api/feature-previews');
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: Array<{ id: string; enabled: boolean; graduated?: boolean }>;
    };
    return data.find(({ id }) => id === 'external-session-history');
  };
  await expect(entry()).resolves.toMatchObject({
    enabled: false,
    graduated: true,
  });
  await claudeOnly(f, app);
  await expect(entry()).resolves.toMatchObject({
    enabled: true,
    graduated: true,
  });

  // An older Settings page's switch cannot change it.
  const toggled = await catalog.request(
    '/api/feature-previews/external-session-history',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    },
  );
  expect(toggled.status).toBe(404);
  await expect(toggled.json()).resolves.toMatchObject({ persisted: false });
  expect(f.settings.read().enabled).toBe(true);

  // Hosted Stations serve no third-party history and list no entry.
  const hosted = new Hono();
  hosted.route(
    '/api/feature-previews',
    createFeaturePreviewRoutes(registry, logger),
  );
  const { data: hostedCatalog } = (await (
    await hosted.request('/api/feature-previews')
  ).json()) as { data: Array<{ id: string }> };
  expect(hostedCatalog.map(({ id }) => id)).not.toContain(
    'external-session-history',
  );
});

test('importing the same conversation again, including after a restart, adds no duplicates', async () => {
  const f = await fixture({ turns: 4, maxEvents: 3 });
  const first = f.mount();
  await claudeOnly(f, first.app);
  const id = await f.list(first.app);
  const imported = await f.importAll(first.app, id, 1);
  const events = f.store.listEvents(imported.threadId);
  const deltas = f.transcriptEvents();
  // One assistant text delta per turn: every answer arrived exactly once.
  expect(deltas).toHaveLength(4);
  expect(f.store.readSessions()).toHaveLength(1);

  const again = await f.importAll(first.app, id, 100);
  expect(again.threadId).toBe(imported.threadId);
  expect(f.store.listEvents(imported.threadId)).toHaveLength(events.length);

  // A fresh service has no in-memory follow state; persisted event ids alone
  // must keep a third import from duplicating anything.
  await first.follow.stop();
  const restarted = f.mount();
  const sameId = await f.list(restarted.app);
  expect(sameId).toBe(id);
  const third = await f.importAll(restarted.app, sameId, 200);
  expect(third.threadId).toBe(imported.threadId);
  expect(f.store.readSessions()).toHaveLength(1);
  expect(f.store.listEvents(imported.threadId).map((e) => e.id)).toEqual(
    events.map((e) => e.id),
  );
});

test('a source that becomes unreadable before its transcript is read leaves no conversation', async () => {
  const f = await fixture();
  const { app } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  await chmod(f.file, 0o000);
  try {
    const response = await app.request(
      `/external-history/${id}/import?operationId=${operation(1)}`,
      { method: 'POST' },
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'external_history_unavailable',
    });
  } finally {
    await chmod(f.file, 0o600);
  }
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('a source that becomes unreadable between import pages keeps only committed pages and fails cleanly', async () => {
  const f = await fixture({ turns: 4, maxEvents: 1 });
  const { app } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  const first = await app.request(
    `/external-history/${id}/import?operationId=${operation(1)}`,
    { method: 'POST' },
  );
  const { data } = (await first.json()) as {
    data: ExternalSessionHistoryImport;
  };
  expect(data.more).toBe(true);
  const committed = f.store.listEvents(data.threadId).map((e) => e.id);

  await chmod(f.file, 0o000);
  try {
    const failed = await app.request(
      `/external-history/${id}/import?operationId=${operation(2)}`,
      { method: 'POST' },
    );
    expect(failed.status).toBe(409);
  } finally {
    await chmod(f.file, 0o600);
  }
  expect(f.store.listEvents(data.threadId).map((e) => e.id)).toEqual(committed);

  // Readable again: the import resumes from its saved cursor without
  // duplicating what the first page committed.
  const finished = await f.importAll(app, id, 3);
  expect(finished.threadId).toBe(data.threadId);
  expect(f.transcriptEvents()).toHaveLength(4);
});

test('turning the setting off mid-import stops it before anything from that read is saved', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  const entered = deferred();
  const release = deferred();
  const read = source.read.bind(source);
  vi.spyOn(source, 'read').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return read(...args);
  });
  const pending = app.request(
    `/external-history/${id}/import?operationId=${operation(1)}`,
    { method: 'POST' },
  );
  await entered.promise;
  await f.change(app, { enabled: false });
  release.resolve();
  const response = await pending;
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toMatchObject({
    code: 'feature_preview_disabled',
  });
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('imported conversations stay in Station after the setting or its provider is turned off', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  await claudeOnly(f, app);
  const id = await f.list(app);
  const { threadId } = await f.importAll(app, id, 1);
  const saved = f.store.listEvents(threadId).map((e) => e.id);

  await f.change(app, { providers: { claude: false } });
  const read = vi.spyOn(source, 'read');
  expect((await app.request('/external-history?provider=claude')).status).toBe(
    404,
  );
  await f.change(app, { enabled: false });
  expect((await app.request('/external-history')).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
  expect(f.store.readSessionByThread(threadId)?.controlMode).toBe(
    'read-only-attached',
  );
  expect(f.store.listEvents(threadId).map((e) => e.id)).toEqual(saved);
});
