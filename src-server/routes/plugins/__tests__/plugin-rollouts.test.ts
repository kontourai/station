import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computePluginTreeDigest } from '@kontourai/station-shared/plugin-tree-digest';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { PluginBrowserRecovery } from '../../../services/plugins/plugin-browser-recovery.js';
import {
  PLUGIN_ROLLOUT_SERVICE_PRINCIPAL_ID,
  readPluginInstallAttributions,
  recordPluginInstallAttribution,
} from '../../../services/plugins/plugin-install-attribution.js';
import { installPluginFromSource } from '../../../services/plugins/plugin-install-transaction.js';
import {
  readPluginGrantRevision,
  revokeGrants,
} from '../../../services/plugins/plugin-permissions.js';
import { selectRelease } from '../../../services/plugins/plugin-release-feed.js';
import {
  captureSelection,
  checkWindow,
} from '../../../services/plugins/plugin-rollout-checks.js';
import { createLogger, type Logger } from '../../../utils/logger.js';
import { capturePluginConfigurationMutation } from '../plugin-configuration-activation.js';
import { registerPluginRolloutRoutes } from '../plugin-rollout-routes.js';
import { operatorPluginVisibility } from './plugin-visibility-test-support.js';

const tmp = trackTempDirs();
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64');
const policy = {
  source: '/app',
  publicKey,
  mode: 'inherit',
  channel: 'stable',
  protect: true,
  window: 'idle',
  rehearse: true,
} as const;
function index(releases: object[], expires = Date.now() + 3600000) {
  const payload = JSON.stringify({
    plugin: 'drops',
    expires: new Date(expires).toISOString(),
    releases,
  });
  return JSON.stringify({
    payload,
    signature: sign(
      null,
      Buffer.from('station-releases/v1\n' + payload),
      keys.privateKey,
    ).toString('base64'),
  });
}
function release(version: string, digest = 'sha256:' + 'a'.repeat(64)) {
  return {
    version,
    tag: 'v' + version,
    digest,
    notes: 'Reminder checks',
    compatibleFrom: '^1',
    data: 'preserve',
  };
}
test('chooses a compatible signed release for each channel and refuses invalid feeds', () => {
  const raw = index([
    release('1.1.0'),
    release('1.2.0-beta.1'),
    release('2.0.0'),
  ]);
  expect(selectRelease(raw, 'drops', '1.0.0', policy)?.version).toBe('1.1.0');
  expect(
    selectRelease(raw, 'drops', '1.0.0', { ...policy, channel: 'preview' })
      ?.version,
  ).toBe('1.2.0-beta.1');
  expect(() =>
    selectRelease(
      raw.replace('Reminder', 'Modified'),
      'drops',
      '1.0.0',
      policy,
    ),
  ).toThrow(/signature/);
  expect(() => selectRelease(raw, 'other', '1.0.0', policy)).toThrow(/Wrong/);
  expect(() =>
    selectRelease(index([release('1.1.0')], 0), 'drops', '1.0.0', policy),
  ).toThrow(/expired/);
  expect(() =>
    selectRelease(index([release('2.0.0')]), 'drops', '1.0.0', policy),
  ).toThrow(/compatibility/);
});
test('automation protection checks the contributed agent, including dedicated jobs', async () => {
  const runtime = {
    busy: () => false,
    probe: vi.fn(),
    jobs: async () =>
      [
        {
          enabled: true,
          target: { kind: 'dedicated', agent: 'drops' },
          schedule: { kind: 'at', timeMs: Date.now() + 600000 },
        },
      ] as any,
  };
  const selection = { plan: { agents: [{ slug: 'drops' }] } } as any;
  expect(await checkWindow(runtime, selection, policy, true)).toMatch(
    /30-minute/,
  );
  expect(
    await checkWindow(runtime, selection, { ...policy, protect: false }, true),
  ).toBeNull();
});
async function fixture() {
  const home = tmp('rollout-');
  const store = new EventStore(join(home, 'events.sqlite'));
  const journal = store.createPackageMcpAdmissionJournal();
  const source = join(home, 'app');
  mkdirSync(source);
  const pluginsDir = join(home, 'plugins');
  mkdirSync(pluginsDir);
  const write = (version: string, permissions = ['agents.invoke']) => {
    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'drops',
        version,
        extensions: {
          'io.kontourai.station': { schemaVersion: '1.0', permissions },
        },
      }),
    );
    const digest = computePluginTreeDigest(source)!;
    writeFileSync(source + '.releases.json', index([release(version, digest)]));
    return digest;
  };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;
  const deps = {
    logger,
    pluginsDir,
    projectHomeDir: home,
    agentsDir: join(home, 'agents'),
    packageMcpJournal: journal,
    buildPlugin: vi.fn(async () => {}),
  };
  const timers: NodeJS.Timeout[] = [];
  const flags = { busy: false, broken: false, operator: true };
  const capture = () => captureSelection(home, journal, 'drops');
  const probe = vi.fn(async () => {
    const version = capture().manifest.version;
    return {
      structuredContent: {
        result: {
          ok: !flags.broken || version === '1.0.0',
          version,
          fingerprint: 'b'.repeat(64),
        },
      },
    };
  });
  const app = new Hono();
  const visibility = operatorPluginVisibility(home);
  const register = (target: Hono) =>
    registerPluginRolloutRoutes(target, {
      ...deps,
      recovery: new PluginBrowserRecovery(home, false),
      visibility: {
        resolvePrincipal: () =>
          flags.operator
            ? visibility.resolvePrincipal()
            : { ...visibility.resolvePrincipal(), id: 'someone-else' },
      },
      runtime: {
        timers,
        jobs: async () => [],
        probe,
        busy: () => flags.busy,
      },
    })!;
  const manager = register(app);
  const mounted = withOperatorPrincipal(app);
  const request = async (body: object, status = 200) => {
    const response = await mounted.request(`/drops/releases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as any;
    expect(response.status, JSON.stringify(result)).toBe(status);
    return result.data ?? result;
  };
  const read = () => request({ action: 'read' });
  const send = async (action: string, fields: object = {}, status = 200) =>
    request({ action, revision: (await read()).revision, ...fields }, status);
  const save = async (patch: object = {}, status = 200) =>
    send(
      'save',
      { defaultMode: 'automatic', policy: { ...policy, source, ...patch } },
      status,
    );
  const close = () => {
    for (const timer of timers) clearInterval(timer);
    store.close();
  };
  try {
    const contentDigest = write('1.0.0');
    await capturePluginConfigurationMutation(
      undefined,
      (beginConfigurationMutation, _receipt, activationSession) =>
        installPluginFromSource(
          source,
          [],
          { ...deps, beginConfigurationMutation },
          {
            activationSession,
            consent: {
              kind: 'operator-decision',
              permissions: ['agents.invoke'],
              contentDigest,
              dependencies: [],
              grantRevision: readPluginGrantRevision(home, 'drops'),
            },
          },
        ),
    );
    const digest = write('1.1.0');
    return {
      flags,
      mounted,
      request,
      read,
      send,
      save,
      close,
      capture,
      manager,
      /** A later start of the same Station over this home. */
      restart: () => register(new Hono()),
      digest,
      probe,
      source,
      home,
      write,
    };
  } catch (error) {
    close();
    throw error;
  }
}
test('the operator and policy gates protect real installation, publication and restore', async () => {
  const f = await fixture();
  try {
    f.flags.operator = false;
    await f.request({ action: 'read' }, 403);
    f.flags.operator = true;
    await f.save({ source: f.home }, 409);
    await f.save({ channel: 'development' }, 409);
    await f.save();
    await f.request({ action: 'forget', revision: 'initial' }, 409);
    expect(
      (await f.mounted.request('/drops/update', { method: 'POST' })).status,
    ).toBe(409);
    const scope = f.capture().revision.dataScope;
    f.flags.busy = true;
    await f.manager.tick();
    expect((await f.read()).message).toContain('active turns');
    expect(f.probe).not.toHaveBeenCalled();
    f.flags.busy = false;
    await f.save();
    await f.manager.tick();
    expect(await f.read()).toMatchObject({
      version: '1.1.0',
      previous: '1.0.0',
      rehearsed: expect.any(String),
    });
    expect(f.capture().revision.dataScope).toBe(scope);
    expect(await f.send('rollback')).toMatchObject({
      version: '1.0.0',
      policy: { mode: 'pinned' },
    });
    await f.manager.tick();
    expect(f.capture().manifest.version).toBe('1.0.0');
    expect((await f.send('forget')).policy).toBeUndefined();
  } finally {
    f.close();
  }
});
test('failed rehearsal restores and pins the previous code, preserving data', async () => {
  const f = await fixture();
  try {
    const previous = f.capture().revision;
    f.flags.broken = true;
    await f.save({ mode: 'notify' });
    expect((await f.send('check')).candidate.digest).toBe(f.digest);
    const result = await f.send('apply', { digest: f.digest });
    expect(result.message).toMatch(/Verification failed/);
    expect(result.policy.mode).toBe('pinned');
    expect(f.probe).toHaveBeenCalledTimes(3);
    expect(f.capture().revision).toMatchObject({
      artifact: previous.artifact,
      dataScope: previous.dataScope,
    });
  } finally {
    f.close();
  }
});
test('digest mismatch, changed access and a revoked grant all stop before replacing the app', async () => {
  const f = await fixture();
  try {
    const previous = f.capture().revision;
    await f.save();
    await f.send('check');
    writeFileSync(join(f.source, 'extra.txt'), 'changed');
    expect((await f.send('apply', { digest: f.digest }, 409)).error).toMatch(
      /digest/,
    );
    const digest = f.write('1.2.0', ['agents.invoke', 'tools.invoke']);
    await f.send('check');
    expect((await f.send('apply', { digest }, 409)).error).toMatch(/access/);
    await revokeGrants(f.home, 'drops', ['agents.invoke']);
    expect((await f.send('check', {}, 409)).error).toMatch(/permissions/i);
    expect(f.capture().revision).toEqual(previous);
  } finally {
    f.close();
  }
});

test('private plugin errors reach neither the response nor saved update status', async () => {
  const f = await fixture();
  try {
    await f.save({ mode: 'notify' });
    await f.send('check');
    f.probe.mockRejectedValueOnce(new Error('private watch payload'));
    const refusal = await f.send('apply', { digest: f.digest }, 409);
    expect(refusal.error).toMatch(/Update failed/);
    expect(JSON.stringify([refusal, await f.read()])).not.toContain(
      'private watch payload',
    );
    expect(f.capture().manifest.version).toBe('1.0.0');
  } finally {
    f.close();
  }
});

test.each([
  ['off', false, 'pinned'],
  ['on', true, 'automatic'],
] as const)(
  'Plugin updates graduation: a saved preview choice (%s) decides once whether followed apps keep updating',
  async (_state, enabled, mode) => {
    const f = await fixture();
    try {
      await f.save({ mode: 'automatic' });
      // The choice an older build saved through its own preview.
      const olderBuild = new FeaturePreviewRegistry(
        f.home,
        createLogger({ name: 'plugin-rollouts-test', level: 'error' }),
      );
      olderBuild.bind({
        id: 'plugin-updates',
        label: 'Plugin updates',
        description: 'An older build.',
      });
      await olderBuild.setEnabled('plugin-updates', enabled);
      const restarted = f.restart();
      await restarted.tick();
      expect((await f.read()).policy).toMatchObject({ mode });
      // Pinned, the scheduled check leaves the installed version alone.
      expect(f.capture().manifest.version).toBe(enabled ? '1.1.0' : '1.0.0');
      // Followed again after the upgrade, the next start leaves it alone.
      await f.save({ mode: 'automatic' });
      await f.restart().tick();
      expect((await f.read()).policy).toMatchObject({ mode: 'automatic' });
    } finally {
      f.close();
    }
  },
);

/**
 * Authority model v2 §4.3: a background update keeps the installation's
 * original installer, or names the rollout service when none was recorded.
 * It never leaves the installer blank.
 */
test('a background update records the original installer, or the rollout service, never a blank', async () => {
  for (const original of [null, LOCAL_OPERATOR_PRINCIPAL_ID]) {
    const f = await fixture();
    try {
      if (original)
        await recordPluginInstallAttribution(f.home, ['drops'], original);
      expect(readPluginInstallAttributions(f.home)('drops').installedBy).toBe(
        original,
      );
      await f.save();
      await f.manager.tick();
      expect(f.capture().manifest.version).toBe('1.1.0');
      expect(readPluginInstallAttributions(f.home)('drops')).toMatchObject({
        scope: { kind: 'station', id: 'station' },
        installedBy: original ?? PLUGIN_ROLLOUT_SERVICE_PRINCIPAL_ID,
        installedAt: expect.stringMatching(/^\d{4}-/),
      });
    } finally {
      f.close();
    }
  }
});
