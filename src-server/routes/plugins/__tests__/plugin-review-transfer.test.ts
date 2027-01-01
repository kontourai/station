import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { SkillService } from '../../../services/agents/skill-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { AgentPluginLoader } from '../../../services/plugins/agent-plugin-loader.js';
import { PluginBrowserRecovery } from '../../../services/plugins/plugin-browser-recovery.js';
import { resolveInstalledPluginRoot } from '../../../services/plugins/plugin-incarnation.js';
import {
  getPluginGrants,
  grantPermissions,
  revokeGrants,
} from '../../../services/plugins/plugin-permissions.js';
import { createLogger } from '../../../utils/logger.js';
import { registerPluginInstallRoutes } from '../plugin-install-routes.js';
import { registerPluginLifecycleRoutes } from '../plugin-lifecycle-routes.js';
import { registerPluginSafeModeRoutes } from '../plugin-safe-mode-routes.js';

const temp = trackTempDirs();
const stores: EventStore[] = [];
const example = resolve('examples/unblock-review/package');
const name = 'unblock-review';
const skill = 'skills/release-review/SKILL.md';
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function station(hasActiveTurns = () => false) {
  const home = temp('station-review-');
  const source = join(home, 'review');
  cpSync(example, source, { recursive: true });
  const control = join(home, 'skills', 'local-control');
  mkdirSync(control, { recursive: true });
  writeFileSync(
    join(control, 'SKILL.md'),
    '---\nname: local-control\ndescription: Local control.\n---\nOrdinary local Skill.',
  );
  const pluginsDir = join(home, 'plugins');
  mkdirSync(pluginsDir);
  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const journal = store.createPackageMcpAdmissionJournal();
  const logger = createLogger({ name: 'review-transfer' });
  const reconcile = vi.fn(async () => {});
  const deps = {
    hasActiveTurns,
    projectHomeDir: home,
    pluginsDir,
    agentsDir: join(home, 'agents'),
    logger,
    packageMcpJournal: journal,
    reconcileEngineConnections: reconcile,
  };
  const app = new Hono();
  bindOperatorPrincipal(app);
  const recovery = new PluginBrowserRecovery(home, false);
  registerPluginSafeModeRoutes(app, {
    recovery,
    resolvePrincipal: () => ({
      id: LOCAL_OPERATOR_PRINCIPAL_ID,
      kind: 'human',
      display: 'Local operator',
    }),
  });
  registerPluginInstallRoutes(app, {
    ...deps,
    projectVisiblePlugins: () => (installed) => installed,
  });
  registerPluginLifecycleRoutes(app, { ...deps, buildPlugin: vi.fn() });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  async function preview() {
    const result = await post('/preview', { source });
    const body = (await result.json()) as {
      contentDigest: string;
      grantRevision: string;
      installationRevision: unknown;
      inertReviewId?: string;
    };
    expect(result.status, JSON.stringify(body)).toBe(200);
    return body;
  }
  async function approve() {
    const receipt = await preview();
    expect(receipt).toMatchObject({
      valid: true,
      inertReviewId: 'unblock',
      contentDigest: inspectPluginReview(source).source.packageDigest,
      permissions: { required: [], autoGranted: [], pendingConsent: [] },
      dependencies: [],
    });
    return {
      source,
      expectedInstallation: receipt.installationRevision,
      consent: {
        permissions: [],
        dependencies: [],
        grantRevision: receipt.grantRevision,
        contentDigest: receipt.contentDigest,
      },
    };
  }
  async function install() {
    const response = await post('/install', await approve());
    const body = await response.json();
    expect(body, JSON.stringify(body)).toMatchObject({
      success: true,
      plugin: { name },
    });
    const selected = resolveInstalledPluginRoot(pluginsDir, name)!;
    expect(selected.kind).toBe('incarnation');
    expect(inspectPluginReview(selected.packageRoot).source).toEqual(
      inspectPluginReview(source).source,
    );
    return selected;
  }
  async function discoveredNames() {
    const loader = new AgentPluginLoader({
      projectHomeDir: home,
      journal: () => journal,
    });
    const service = new SkillService(
      new ConfigLoader({ projectHomeDir: home }),
      logger,
      { canonicalSources: () => loader.skillSources() },
    );
    await service.discoverSkills(home);
    return service.listSkills().map((item) => item.name);
  }
  return {
    home,
    source,
    app,
    install,
    preview,
    approve,
    post,
    discoveredNames,
    recovery,
    reconcile,
    current: () => journal.currentInstallation(name),
  };
}

test('managed review install, invalid manifest, changed bytes and removal keep review Skills out of discovery', async () => {
  const a = station();
  const installed = await a.install();
  expect(a.current().state).toBe('observed');
  expect(await a.discoveredNames()).toEqual(['local-control']);
  expect(getPluginGrants(a.home, name)).toEqual([]);
  const path = join(installed.packageRoot, 'plugin.json');
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, '{');
  expect(await a.discoveredNames()).toEqual(['local-control']);
  writeFileSync(path, original);
  appendFileSync(join(installed.packageRoot, skill), 'Changed after review.');
  expect(await a.discoveredNames()).toEqual(['local-control']);
  writeFileSync(
    join(installed.packageRoot, skill),
    readFileSync(join(a.source, skill)),
  );
  const removal = await a.app.request(`/${name}`, { method: 'DELETE' });
  expect(await removal.json()).toMatchObject({ success: true });
  expect(a.current().state).toBe('not-observed');
  expect(await a.discoveredNames()).toEqual(['local-control']);
  const invalid = JSON.parse(original);
  invalid.extensions['io.kontourai.station'].review.defaults.order = 'unknown';
  writeFileSync(join(a.source, 'plugin.json'), JSON.stringify(invalid));
  const refused = await a.post('/preview', { source: a.source });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({
    valid: false,
    error: expect.stringContaining('Invalid no-code review'),
  });
});

test('ordinary managed update cannot expose review Skills through discovery even with approval for the new bytes', async () => {
  const a = station();
  await a.install();
  const before = a.current();
  const path = join(a.source, 'plugin.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  delete manifest.extensions['io.kontourai.station'].review;
  writeFileSync(path, JSON.stringify(manifest));
  const preview = await a.preview();
  expect(preview.inertReviewId).toBeUndefined();
  const attempt = await a.post('/install', {
    source: a.source,
    expectedInstallation: preview.installationRevision,
    consent: {
      permissions: [],
      dependencies: [],
      contentDigest: preview.contentDigest,
      grantRevision: preview.grantRevision,
    },
  });
  expect(attempt.ok).toBe(false);
  expect(await attempt.text()).toMatch(/cannot remove or replace the review/);
  expect(a.current()).toEqual(before);
  expect(await a.discoveredNames()).toEqual(['local-control']);
});

test('managed updates protect two Stations, reject stale approvals, compensate interruption and restore prior bytes without reviving grants', async () => {
  let busy = false;
  const a = station(() => busy),
    b = station();
  const first = await a.install(),
    other = await b.install();
  const otherRevision = b.current();
  const work = join(first.dataRoot!, 'user-work');
  writeFileSync(work, 'keep');
  const disabled = await a.app.request('/safe-mode', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, enabled: false }),
  });
  expect(await disabled.json()).toEqual({ success: true });
  expect(a.recovery.isDisabled(name)).toBe(true);
  expect(b.recovery.isDisabled(name)).toBe(false);
  expect(await a.discoveredNames()).toEqual(['local-control']);
  await grantPermissions(a.home, name, ['ui.confirm']);
  expect(getPluginGrants(a.home, name)).toContain('ui.confirm');
  const stale = await a.approve();
  await revokeGrants(a.home, name, ['ui.confirm']);
  expect(getPluginGrants(a.home, name)).toEqual([]);
  const denied = await a.post('/install', stale);
  expect(denied.ok).toBe(false);
  expect(await denied.text()).toMatch(/permissions changed/);
  const baseline = inspectPluginReview(a.source).source;
  appendFileSync(join(a.source, skill), 'Local edit.');
  const approved = await a.approve();
  const before = a.current();
  busy = true;
  const update = await a.post('/install', approved);
  const removal = await a.app.request(`/${name}`, { method: 'DELETE' });
  for (const result of [update, removal]) {
    expect(result.status).toBe(409);
    expect(await result.text()).toMatch(/turn.*running/i);
  }
  expect(a.current()).toEqual(before);
  expect(readFileSync(work, 'utf8')).toBe('keep');
  busy = false;
  a.reconcile.mockRejectedValueOnce(new Error('interrupted review update'));
  const failed = await a.post('/install', await a.approve());
  expect(failed.ok).toBe(false);
  expect(await failed.text()).toMatch(/interrupted review update/);
  expect((await a.preview()).installationRevision).toMatchObject({
    artifact: { digest: baseline.packageDigest },
  });
  const changed = await a.install();
  expect(changed.generation).not.toBe(first.generation);
  expect(changed.dataRoot).toBe(first.dataRoot);
  writeFileSync(join(a.source, skill), readFileSync(join(example, skill)));
  const undo = await a.install();
  expect(inspectPluginReview(undo.packageRoot).source).toEqual(baseline);
  expect(await a.discoveredNames()).toEqual(['local-control']);
  expect(
    await (await a.app.request(`/${name}`, { method: 'DELETE' })).json(),
  ).toMatchObject({ success: true });
  expect(readFileSync(work, 'utf8')).toBe('keep');
  expect(existsSync(first.packageRoot)).toBe(true);
  const again = await a.install();
  expect(again.dataRoot).not.toBe(first.dataRoot);
  expect(getPluginGrants(a.home, name)).toEqual([]);
  expect(await a.discoveredNames()).toEqual(['local-control']);
  expect(b.current()).toEqual(otherRevision);
  expect(inspectPluginReview(other.packageRoot).source).toEqual(baseline);
  expect(await b.discoveredNames()).toEqual(['local-control']);
});
