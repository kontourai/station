import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type EngineAccounts,
  PROVIDER_ALLOWANCE_NOTICE_REVISION,
} from '@kontourai/station-contracts/engine-accounts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { agentConnectionFixture } from '../../../../tests/helpers/connection-fixtures.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { appHomesRootDir } from '../../../providers/app-home/app-home-profiles.js';
import {
  credentialProfileAppHomeDir,
  projectCredentialProfileRegistry,
  setCredentialProfileEnv,
} from '../../../providers/app-home/credential-profile-registry.js';
import {
  type DeviceCodeChildProcess,
  DeviceCodeLoginManager,
} from '../../../services/connections/device-code-login.js';
import type { EngineLoginCapabilities } from '../../../services/connections/engine-login-capabilities.js';
import { appHomeCleared, appHomeImport } from '../../../telemetry/metrics.js';
import { resolveHomeDir } from '../../../utils/paths.js';
import { CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES } from '../../schemas/schemas.js';
import { createAppHomeRoutes } from '../app-home.js';

const claudeAuthFixture = vi.hoisted(() => ({ fileOnly: false }));

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>();
  return {
    ...os,
    platform: () => (claudeAuthFixture.fileOnly ? 'linux' : os.platform()),
  };
});

function useClaudeProfileFile() {
  claudeAuthFixture.fileOnly = true;
  vi.stubEnv('ANTHROPIC_API_KEY', undefined);
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
  vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', undefined);
}

/**
 * The enrolment routes ask the installed CLI how it signs in. Route tests
 * inject that observation instead of spawning: what is under test here is the
 * seam, not the probe (which owns its own suite).
 */
function loginCapabilitiesStub(
  evidence: EngineLoginCapabilities['evidence'] = [
    {
      mechanism: 'device-code',
      observedCommand: ['codex', 'login', '--help'],
      observedMatch: '--device-auth',
      argument: '--device-auth',
    },
  ],
): () => Promise<EngineLoginCapabilities> {
  return async () => ({
    engine: 'codex',
    evidence,
    observedAt: '2026-09-11T00:00:00.000Z',
  });
}

afterEach(() => {
  claudeAuthFixture.fileOnly = false;
  vi.unstubAllEnvs();
  rmSync(appHomesRootDir(), { recursive: true, force: true });
});

function credentialRecoveryFixture(
  capability: 'restart_resume' | 'unsupported' = 'restart_resume',
) {
  const recovery = {
    profiles: [{ ref: 'profile-a', label: 'Canary Account Label' }],
    group: { profileRefs: ['profile-a'], enrolledProfileRefs: [] },
    policy: { automatic: false },
    application:
      capability === 'unsupported'
        ? {
            capability: 'unsupported' as const,
            outcome: 'unsupported' as const,
          }
        : {
            capability: 'restart_resume' as const,
            activeProfileRef: 'profile-a',
            outcome: 'adopted' as const,
          },
  };
  const service = {
    getConnection: vi.fn(async (id: string) =>
      id === 'missing-runtime'
        ? null
        : {
            id,
            kind: 'agent',
            enabled: true,
            capabilities: ['agent-runtime'],
            config: { provider: 'codex' },
          },
    ),
    getCredentialRecovery: vi.fn(async () => recovery),
    upsertCredentialProfile: vi.fn(async () => recovery),
    deleteCredentialProfile: vi.fn(async () => recovery),
    setCredentialProfileEnrollment: vi.fn(async () => recovery),
    setCredentialProfileEnv: vi.fn(async () => recovery),
    setCredentialRecoveryAutomaticPolicy: vi.fn(async () => recovery),
    applyCredentialProfile: vi.fn(async () => ({
      capability: 'restart_resume' as const,
      activeProfileRef: 'profile-a',
      outcome: 'rolled_back' as const,
    })),
  };
  return { recovery, service };
}

describe('App home profile routes (#896)', () => {
  test('reports profile status with the profile-scoped auth state', async () => {
    useClaudeProfileFile();
    const app = createAppHomeRoutes();

    const res = await app.request('/agent/claude/app-home');
    const body = await readJson<{
      success: boolean;
      data: {
        profileDir: string;
        exists: boolean;
        seededFrom?: string;
        authState: string;
      };
    }>(res);

    expect(body.success).toBe(true);
    expect(body.data.exists).toBe(false);
    expect(body.data.profileDir).toBe(
      join(resolveHomeDir(), 'app-homes', 'claude'),
    );
    // No profile dir yet, so no `.credentials.json` under it either.
    expect(body.data.authState).toBe('unauthenticated');
  });

  test('reports an authenticated profile-scoped auth state once credentials are imported', async () => {
    useClaudeProfileFile();
    const app = createAppHomeRoutes();
    const fakeGlobalDir = await mkdtemp(join(tmpdir(), 'station-fake-claude-'));
    try {
      await mkdir(fakeGlobalDir, { recursive: true });
      writeFileSync(
        join(fakeGlobalDir, '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: { accessToken: 'fake-token-value' },
        }),
      );
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = fakeGlobalDir;
      try {
        const importRes = await app.request('/agent/claude/app-home/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ includeCredentials: true }),
        });
        expect(importRes.status).toBe(200);
        const importBody = await readJson<{
          success: boolean;
          data: { copied: string[] };
        }>(importRes);
        expect(importBody.data.copied).toContain('.credentials.json');
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }

      const statusRes = await app.request('/agent/claude/app-home');
      const statusBody = await readJson<{
        data: { exists: boolean; seededFrom: string; authState: string };
      }>(statusRes);
      expect(statusBody.data.exists).toBe(true);
      expect(statusBody.data.seededFrom).toBe('global-import');
      expect(statusBody.data.authState).toBe('authenticated');
    } finally {
      rmSync(fakeGlobalDir, { recursive: true, force: true });
    }
  });

  test('import requires the explicit credentials flag to copy credentials', async () => {
    const app = createAppHomeRoutes();
    const fakeGlobalDir = await mkdtemp(join(tmpdir(), 'station-fake-claude-'));
    try {
      writeFileSync(
        join(fakeGlobalDir, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'x' } }),
      );
      writeFileSync(join(fakeGlobalDir, 'settings.json'), '{}');
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = fakeGlobalDir;
      try {
        const res = await app.request('/agent/claude/app-home/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(res.status).toBe(200);
        const body = await readJson<{
          data: {
            profileDir: string;
            copied: string[];
            skipped: Array<{ path: string; reason: string }>;
          };
        }>(res);
        expect(body.data.copied).toEqual(['settings.json']);
        expect(body.data.skipped).toEqual([
          { path: '.credentials.json', reason: 'credentials-excluded' },
        ]);
        expect(
          existsSync(join(body.data.profileDir, '.credentials.json')),
        ).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    } finally {
      rmSync(fakeGlobalDir, { recursive: true, force: true });
    }
  });

  test('provenance only advances on a completed import', async () => {
    // An unreadable/absent global config dir must
    // fail the import outright — the route must never advance
    // `seededFrom` to `'global-import'` on a failed one.
    const app = createAppHomeRoutes();
    const missingGlobalDir = join(
      tmpdir(),
      `station-does-not-exist-${Date.now()}`,
    );
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = missingGlobalDir;
    try {
      const importRes = await app.request('/agent/claude/app-home/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(importRes.status).toBe(400);
      const importBody = await readJson<{
        success: boolean;
        error: string;
        data: { outcome: string; reason: string };
      }>(importRes);
      expect(importBody.success).toBe(false);
      expect(importBody.data.outcome).toBe('failed');
      expect(importBody.data.reason).toBe('global-config-dir-missing');

      const statusRes = await app.request('/agent/claude/app-home');
      const statusBody = await readJson<{
        data: { exists: boolean; seededFrom?: string };
      }>(statusRes);
      // The profile dir was created (ensureAppHomeProfile runs before the
      // import attempt), but its provenance must still read 'empty' —
      // never advanced by the failed import.
      expect(statusBody.data.exists).toBe(true);
      expect(statusBody.data.seededFrom).toBe('empty');
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous;
    }
  });

  test('an import that copies nothing does not advance provenance', async () => {
    // An import that reads a genuinely
    // empty (or wholly-refused) global config dir still succeeds — but
    // must NOT stamp `seededFrom: 'global-import'` on a profile that
    // received nothing. The response says so plainly via
    // `data.provenanceUpdated`.
    const app = createAppHomeRoutes();
    const emptyGlobalDir = await mkdtemp(
      join(tmpdir(), 'station-empty-claude-'),
    );
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = emptyGlobalDir;
    try {
      const importRes = await app.request('/agent/claude/app-home/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(importRes.status).toBe(200);
      const importBody = await readJson<{
        success: boolean;
        data: {
          outcome: string;
          copied: string[];
          provenanceUpdated: boolean;
        };
      }>(importRes);
      expect(importBody.success).toBe(true);
      expect(importBody.data.outcome).toBe('completed');
      expect(importBody.data.copied).toEqual([]);
      expect(importBody.data.provenanceUpdated).toBe(false);

      const statusRes = await app.request('/agent/claude/app-home');
      const statusBody = await readJson<{
        data: { exists: boolean; seededFrom?: string };
      }>(statusRes);
      expect(statusBody.data.exists).toBe(true);
      expect(statusBody.data.seededFrom).toBe('empty');
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous;
      rmSync(emptyGlobalDir, { recursive: true, force: true });
    }
  });

  test('records the appHomeImport metric with outcome failed for an unreadable global config dir', async () => {
    // Pins the 'failed' telemetry outcome: the unreadable-global-dir
    // branch the 'provenance only advances on a completed import' test
    // drives. The next test pins the 'error' outcome.
    const app = createAppHomeRoutes();
    const missingGlobalDir = join(
      tmpdir(),
      `station-metric-failed-${Date.now()}`,
    );
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = missingGlobalDir;
    const addSpy = vi.spyOn(appHomeImport, 'add');
    try {
      await app.request('/agent/claude/app-home/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(addSpy).toHaveBeenCalledWith(1, {
        provider: 'claude',
        outcome: 'failed',
        credentials: 'excluded',
      });
    } finally {
      addSpy.mockRestore();
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous;
    }
  });

  test('records the appHomeImport metric with outcome error when the import throws unexpectedly', async () => {
    // Item 5: pins the 'error' outcome — the route's catch-all path for an
    // exception that escapes the whole import attempt (here: triggered via
    // the HIGH fix's own refusal, a poisoned profile marker, reused purely
    // as a convenient real exception source).
    const app = createAppHomeRoutes();
    const dir = join(appHomesRootDir(), 'claude');
    mkdirSync(dir, { recursive: true });
    const sentinelTarget = join(
      tmpdir(),
      `station-sentinel-${Date.now()}.json`,
    );
    writeFileSync(sentinelTarget, 'do not touch');
    await symlink(sentinelTarget, join(dir, 'profile.json'));

    const addSpy = vi.spyOn(appHomeImport, 'add');
    try {
      const res = await app.request('/agent/claude/app-home/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const body = await readJson<{ success: boolean }>(res);
      expect(body.success).toBe(false);

      expect(addSpy).toHaveBeenCalledWith(1, {
        provider: 'claude',
        outcome: 'error',
        credentials: 'excluded',
      });
    } finally {
      addSpy.mockRestore();
      rmSync(sentinelTarget, { force: true });
    }
  });

  test('rejects connections without app-home support', async () => {
    const app = createAppHomeRoutes();

    const getRes = await app.request('/agent/acp/app-home');
    expect(getRes.status).toBe(404);
    const getBody = await readJson<{ success: boolean }>(getRes);
    expect(getBody.success).toBe(false);

    const postRes = await app.request('/agent/acp/app-home/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(postRes.status).toBe(404);
  });

  // archive#896 wave 2: codex joins the app-home engine table.
  test('reports codex profile status with the profile-scoped auth state', async () => {
    const app = createAppHomeRoutes();

    const res = await app.request('/agent/codex/app-home');
    const body = await readJson<{
      success: boolean;
      data: {
        profileDir: string;
        exists: boolean;
        authState: string;
        keychainAuthPossible: boolean;
      };
    }>(res);

    expect(body.success).toBe(true);
    expect(body.data.exists).toBe(false);
    expect(body.data.profileDir).toBe(
      join(resolveHomeDir(), 'app-homes', 'codex'),
    );
    expect(body.data.authState).toBe('unauthenticated');
    // Codex auth is `auth.json`-based only — no macOS Keychain analog
    // (Ambiguity D).
    expect(body.data.keychainAuthPossible).toBe(false);
  });

  test('codex import requires the explicit credentials flag to copy auth.json', async () => {
    const app = createAppHomeRoutes();
    const fakeGlobalDir = await mkdtemp(join(tmpdir(), 'station-fake-codex-'));
    try {
      writeFileSync(
        join(fakeGlobalDir, 'auth.json'),
        JSON.stringify({ tokens: { access_token: 'x' } }),
      );
      writeFileSync(join(fakeGlobalDir, 'config.toml'), '[projects]\n');
      const previous = process.env.CODEX_HOME;
      process.env.CODEX_HOME = fakeGlobalDir;
      try {
        const res = await app.request('/agent/codex/app-home/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(res.status).toBe(200);
        const body = await readJson<{
          data: {
            profileDir: string;
            copied: string[];
            skipped: Array<{ path: string; reason: string }>;
          };
        }>(res);
        expect(body.data.copied).toEqual(['config.toml']);
        expect(body.data.skipped).toEqual([
          { path: 'auth.json', reason: 'credentials-excluded' },
        ]);
        expect(existsSync(join(body.data.profileDir, 'auth.json'))).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = previous;
      }
    } finally {
      rmSync(fakeGlobalDir, { recursive: true, force: true });
    }
  });

  test('codex import copies only the codex allowlist', async () => {
    const app = createAppHomeRoutes();
    const fakeGlobalDir = await mkdtemp(join(tmpdir(), 'station-fake-codex-'));
    try {
      writeFileSync(join(fakeGlobalDir, 'config.toml'), '[projects]\n');
      writeFileSync(join(fakeGlobalDir, 'AGENTS.md'), '# notes');
      writeFileSync(join(fakeGlobalDir, 'history.jsonl'), '{}');
      const previous = process.env.CODEX_HOME;
      process.env.CODEX_HOME = fakeGlobalDir;
      try {
        const res = await app.request('/agent/codex/app-home/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(res.status).toBe(200);
        const body = await readJson<{
          data: { copied: string[]; skipped: Array<{ path: string }> };
        }>(res);
        expect(body.data.copied.sort()).toEqual(['AGENTS.md', 'config.toml']);
        expect(body.data.skipped.map((s) => s.path)).toEqual(['history.jsonl']);
      } finally {
        if (previous === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = previous;
      }
    } finally {
      rmSync(fakeGlobalDir, { recursive: true, force: true });
    }
  });

  // archive#896 wave 2: bounded profile GC — usage report + explicit clear.
  test('status includes bounded usage for an existing profile', async () => {
    const app = createAppHomeRoutes();
    await app.request('/agent/claude/app-home/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const res = await app.request('/agent/claude/app-home');
    const body = await readJson<{
      data: {
        exists: boolean;
        usage?: { sizeBytes: number; entryCount: number; truncated: boolean };
      };
    }>(res);

    expect(body.data.exists).toBe(true);
    expect(body.data.usage).toBeTruthy();
    expect(body.data.usage?.truncated).toBe(false);
    expect(body.data.usage?.entryCount).toBeGreaterThan(0);
  });

  test('clear refuses with 409 while the connection app home is enabled', async () => {
    const app = createAppHomeRoutes({
      isUseAppHomeEnabled: async () => true,
    });
    await app.request('/agent/claude/app-home/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const res = await app.request('/agent/claude/app-home', {
      method: 'DELETE',
    });

    expect(res.status).toBe(409);
    const body = await readJson<{ success: boolean; error: string }>(res);
    expect(body.success).toBe(false);
    expect(body.error).toBe(
      'Turn off "Run sessions in a Station-managed app home" for this connection before clearing its app home.',
    );
    // Nothing was actually cleared.
    const statusRes = await app.request('/agent/claude/app-home');
    const statusBody = await readJson<{ data: { exists: boolean } }>(statusRes);
    expect(statusBody.data.exists).toBe(true);
  });

  test('clear removes the profile and records the appHomeCleared metric', async () => {
    const app = createAppHomeRoutes({
      isUseAppHomeEnabled: async () => false,
    });
    await app.request('/agent/claude/app-home/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const addSpy = vi.spyOn(appHomeCleared, 'add');

    try {
      const res = await app.request('/agent/claude/app-home', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const body = await readJson<{
        success: boolean;
        data: { cleared: boolean };
      }>(res);
      expect(body.success).toBe(true);
      expect(body.data.cleared).toBe(true);
      expect(addSpy).toHaveBeenCalledWith(1, { provider: 'claude' });

      const statusRes = await app.request('/agent/claude/app-home');
      const statusBody = await readJson<{ data: { exists: boolean } }>(
        statusRes,
      );
      expect(statusBody.data.exists).toBe(false);
    } finally {
      addSpy.mockRestore();
    }
  });

  test('clear 404s for a connection without app-home support', async () => {
    const app = createAppHomeRoutes();
    const res = await app.request('/agent/acp/app-home', {
      method: 'DELETE',
    });
    expect(res.status).toBe(404);
  });

  test('credential recovery GET exposes the default-off management projection without an app-home path', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });

    const res = await app.request('/agent/codex/credential-recovery');
    const body = await readJson<{
      success: boolean;
      data: {
        policy: { automatic: boolean };
        profiles: Array<{ label?: string }>;
      };
    }>(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.policy.automatic).toBe(false);
    expect(body.data.profiles[0].label).toBe('Canary Account Label');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('profileDir');
    expect(serialized).not.toContain('/private/station');
  });

  test('credential recovery keeps unsupported projection visible but refuses apply and unsupported provisioning', async () => {
    const { service } = credentialRecoveryFixture('unsupported');
    const app = createAppHomeRoutes({ connectionService: service as any });

    const getRes = await app.request(
      '/agent/other-runtime/credential-recovery',
    );
    expect(getRes.status).toBe(200);
    await expect(
      readJson<{ data: { application: { capability: string } } }>(getRes),
    ).resolves.toMatchObject({
      data: { application: { capability: 'unsupported' } },
    });

    const applyRes = await app.request(
      '/agent/other-runtime/credential-recovery/profiles/profile-a/apply',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    );
    expect(applyRes.status).toBe(409);
    const applyBody = await readJson<{
      success: boolean;
      data: { capability: string; outcome: string };
    }>(applyRes);
    expect(applyBody).toMatchObject({
      success: false,
      persisted: false,
      data: { capability: 'unsupported', outcome: 'unsupported' },
    });
    expect(service.applyCredentialProfile).not.toHaveBeenCalled();

    const importRes = await app.request(
      '/agent/other-runtime/credential-recovery/profiles/profile-a/import',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(importRes.status).toBe(404);

    const policyRes = await app.request(
      '/agent/other-runtime/credential-recovery/policy',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ automatic: true }),
      },
    );
    expect(policyRes.status).toBe(409);
    expect(
      await readJson<{ data: { application: { capability: string } } }>(
        policyRes,
      ),
    ).toMatchObject({
      data: { application: { capability: 'unsupported' } },
    });
    expect(service.setCredentialRecoveryAutomaticPolicy).not.toHaveBeenCalled();
  });

  test('credential recovery validates hostile refs and labels before service mutations', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });

    const hostileRef = await app.request(
      '/agent/codex/credential-recovery/profiles',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: '../canary-secret' }),
      },
    );
    expect(hostileRef.status).toBe(400);
    const hostileLabel = await app.request(
      '/agent/codex/credential-recovery/profiles',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: 'profile-a', label: 'canary\nlabel' }),
      },
    );
    expect(hostileLabel.status).toBe(400);
    expect(service.upsertCredentialProfile).not.toHaveBeenCalled();
  });

  describe('#2966 credential profile env overlay route', () => {
    function envFixture() {
      const { service } = credentialRecoveryFixture();
      let state: unknown = {
        profiles: [
          {
            ref: 'profile-a',
            label: 'Canary Account Label',
            env: { STALE_ENTRY: 'removed-on-replace' },
          },
        ],
        group: { profileRefs: ['profile-a'], enrolledProfileRefs: [] },
      };
      const project = () =>
        projectCredentialProfileRegistry(state, 'restart_resume');
      const withEnv = {
        ...service,
        getCredentialRecovery: vi.fn(async () => project()),
        setCredentialProfileEnv: vi.fn(
          async (_id: string, ref: string, env: Record<string, string>) => {
            state = setCredentialProfileEnv(state, ref, env).state;
            return project();
          },
        ),
      };
      return {
        service: withEnv,
        app: createAppHomeRoutes({ connectionService: withEnv as any }),
      };
    }
    const put = (
      app: ReturnType<typeof createAppHomeRoutes>,
      body: unknown,
      ref = 'profile-a',
    ) =>
      app.request(`/agent/codex/credential-recovery/profiles/${ref}/env`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    test('refuses a credential-shaped literal with a 400 that never echoes the value', async () => {
      const { app, service } = envFixture();

      const res = await put(app, {
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          ANTHROPIC_AUTH_TOKEN: 'canary-secret',
        },
      });

      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).toContain('ANTHROPIC_AUTH_TOKEN');
      expect(text).not.toContain('canary-secret');
      expect(service.setCredentialProfileEnv).not.toHaveBeenCalled();
    });

    test('replaces the overlay wholesale, returns it in the projection, and {} clears it', async () => {
      const { app } = envFixture();

      const replaced = await put(app, {
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          ANTHROPIC_API_KEY: '',
        },
      });
      expect(replaced.status).toBe(200);
      expect(
        (await readJson<{ data: { profiles: unknown[] } }>(replaced)).data
          .profiles,
      ).toEqual([
        {
          ref: 'profile-a',
          label: 'Canary Account Label',
          env: {
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
            ANTHROPIC_API_KEY: '',
          },
        },
      ]);

      const listed = await app.request('/agent/codex/credential-recovery');
      expect(JSON.stringify(await listed.json())).not.toContain('STALE_ENTRY');

      const cleared = await put(app, { env: {} });
      expect(cleared.status).toBe(200);
      expect(
        (await readJson<{ data: { profiles: unknown[] } }>(cleared)).data
          .profiles,
      ).toEqual([{ ref: 'profile-a', label: 'Canary Account Label' }]);
    });

    test('profile upsert refuses an env field with a 400 naming the env route', async () => {
      const { app, service } = envFixture();
      const res = await app.request(
        '/agent/codex/credential-recovery/profiles',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ref: 'profile-a',
            env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318' },
          }),
        },
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('/env');
      expect(service.upsertCredentialProfile).not.toHaveBeenCalled();
    });

    test('refuses a body over the overlay byte bound with 413 before parsing', async () => {
      const { app, service } = envFixture();
      const res = await put(app, {
        env: { BIG: 'x'.repeat(CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES) },
      });
      expect(res.status).toBe(413);
      expect(service.setCredentialProfileEnv).not.toHaveBeenCalled();
    });

    test('admits a full-cap overlay of unescaped ASCII values, up to the name budget the bound leaves', async () => {
      // 64 values x 32,768 code units, the per-overlay caps.
      const value = `http://127.0.0.1:8318/${'a'.repeat(32 * 1024 - 22)}`;
      expect(value).toHaveLength(32 * 1024);
      const overlay = (nameLength: (index: number) => number) =>
        Object.fromEntries(
          Array.from({ length: 64 }, (_, index) => {
            const prefix = `PROXY_OPT_${String(index).padStart(2, '0')}_`;
            return [
              `${prefix}${'N'.repeat(nameLength(index) - prefix.length)}`,
              value,
            ];
          }),
        );
      const bodyBytes = (env: Record<string, string>) =>
        Buffer.byteLength(JSON.stringify({ env }));

      const realistic = overlay(() => 24);
      const { app, service } = envFixture();
      expect((await put(app, { env: realistic })).status).toBe(200);
      expect(service.setCredentialProfileEnv).toHaveBeenCalledTimes(1);

      // Names totalling 65,143 bytes (64 KiB minus 393 bytes of JSON syntax)
      // land exactly on the bound; one more byte is refused.
      const edge = overlay((index) =>
        index === 0 ? 65_143 - 63 * 1018 : 1018,
      );
      expect(bodyBytes(edge)).toBe(CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES);
      expect(CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES).toBe(2_162_688);
      expect((await put(app, { env: edge })).status).toBe(200);
      const over = overlay((index) =>
        index === 0 ? 65_144 - 63 * 1018 : 1018,
      );
      expect((await put(app, { env: over })).status).toBe(413);
      expect(service.setCredentialProfileEnv).toHaveBeenCalledTimes(2);
    });

    test('404s for an unknown profile and 400s for a hostile ref or missing env', async () => {
      const { app, service } = envFixture();

      expect((await put(app, { env: {} }, 'profile-missing')).status).toBe(404);
      expect((await put(app, { env: {} }, 'a%2Fb')).status).toBe(400);
      expect((await put(app, {})).status).toBe(400);
      expect((await put(app, { env: { TMPDIR: '/tmp' } })).status).toBe(400);
      expect(service.setCredentialProfileEnv).not.toHaveBeenCalled();
    });
  });

  test('credential recovery reports a conflicting profile mutation instead of claiming it completed', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });

    const res = await app.request(
      '/agent/codex/credential-recovery/profiles/profile-a',
      { method: 'DELETE' },
    );

    expect(res.status).toBe(409);
    expect(await readJson<{ success: boolean }>(res)).toMatchObject({
      success: false,
    });
  });

  test.each([
    ['an account that is gone', 'profile-gone', true],
    ['an engine that is gone', 'profile-a', false],
  ])(
    'a switch refused for %s says that nothing was changed',
    async (_why, ref, known) => {
      const { service } = credentialRecoveryFixture();
      if (!known) service.getConnection.mockResolvedValue(undefined as never);
      const app = createAppHomeRoutes({ connectionService: service as any });
      const res = await app.request(
        `/agent/codex/credential-recovery/profiles/${ref}/apply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        },
      );
      expect(res.status).toBe(404);
      expect(await readJson<unknown>(res)).toMatchObject({
        success: false,
        persisted: false,
      });
      expect(service.applyCredentialProfile).not.toHaveBeenCalled();
    },
  );

  test('credential recovery apply rejects a rolled-back application rather than claiming success', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });

    const res = await app.request(
      '/agent/codex/credential-recovery/profiles/profile-a/apply',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, timeoutMs: 20_000 }),
      },
    );
    const body = await readJson<{
      success: boolean;
      data: { capability: string; outcome: string; activeProfileRef: string };
    }>(res);

    expect(res.status).toBe(409);
    expect(body).toEqual({
      success: false,
      error:
        'Credential recovery state changed before the request could complete.',
      data: {
        capability: 'restart_resume',
        activeProfileRef: 'profile-a',
        outcome: 'rolled_back',
      },
    });
    expect(service.applyCredentialProfile).toHaveBeenCalledWith(
      'codex',
      'profile-a',
      { confirmed: true, timeoutMs: 20_000 },
    );
    expect(JSON.stringify(body)).not.toContain('Canary Account Label');
  });

  test('credential profile import uses the hashed candidate app home and never returns its path or copied credential material', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });
    const globalDir = await mkdtemp(join(tmpdir(), 'station-profile-import-'));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = globalDir;
    const metricAdd = vi.spyOn(appHomeImport, 'add');
    try {
      writeFileSync(join(globalDir, 'config.toml'), '[projects]\n');
      writeFileSync(
        join(globalDir, 'auth.json'),
        JSON.stringify({ access_token: 'canary-credential-secret' }),
      );
      const res = await app.request(
        '/agent/codex/credential-recovery/profiles/profile-a/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ includeCredentials: false }),
        },
      );
      expect(res.status).toBe(200);
      const body = await readJson<{
        success: boolean;
        data: {
          copied: string[];
          skipped: Array<{ path: string; reason: string }>;
        };
      }>(res);
      expect(body.data.copied).toContain('config.toml');
      expect(body.data.skipped).toContainEqual({
        path: 'auth.json',
        reason: 'credentials-excluded',
      });
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(globalDir);
      expect(serialized).not.toContain('canary-credential-secret');
      expect(serialized).not.toContain('profile-a');
      expect(serialized).not.toContain('profileDir');
      expect(metricAdd).toHaveBeenCalledWith(1, {
        provider: 'codex',
        outcome: 'copied',
        credentials: 'excluded',
      });
      expect(JSON.stringify(metricAdd.mock.calls)).not.toContain('profile-a');
      expect(JSON.stringify(metricAdd.mock.calls)).not.toContain(globalDir);
    } finally {
      metricAdd.mockRestore();
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      rmSync(globalDir, { recursive: true, force: true });
    }
  });
});

// archive#3552: one entry per credential Station can reach — the connection's
// own account plus every enrolled profile — each read independently.
describe('credential usage route (station#3552)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('404s for a connection with no app-home channel', async () => {
    const app = createAppHomeRoutes();
    const res = await app.request('/agent/ollama/credential-usage');
    expect(res.status).toBe(404);
  });

  test("lists the connection's own account plus each enrolled profile", async () => {
    const { service } = credentialRecoveryFixture();
    // CODEX_HOME must point at an EMPTY dir, not the developer's real one:
    // otherwise this asserts against whatever account happens to be signed in
    // on the machine, and makes a live API call from a unit test.
    const empty = await mkdtemp(join(tmpdir(), 'usage-route-empty-'));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = empty;
    // Any network call here would be a defect; fail loudly rather than hang.
    globalThis.fetch = vi.fn(async () => {
      throw new Error('no credential should have been readable');
    }) as never;
    const app = createAppHomeRoutes({ connectionService: service as any });

    try {
      const res = await app.request('/agent/codex/credential-usage');
      const body = await readJson<{
        success: boolean;
        data: {
          credentials: Array<{
            ref: string | null;
            label: string;
            usage: { status: string; reason?: string };
          }>;
        };
      }>(res);

      expect(res.status).toBe(200);
      expect(body.data.credentials.map((entry) => entry.ref)).toEqual([
        null,
        'profile-a',
      ]);
      expect(body.data.credentials[0]?.label).toBe("This connection's account");
      expect(body.data.credentials[1]?.label).toBe('Canary Account Label');
      // Unknown, never a zeroed meter.
      for (const entry of body.data.credentials) {
        expect(entry.usage.status).toBe('unknown');
        expect(entry.usage.reason).toBeTruthy();
        expect(entry.usage).not.toHaveProperty('windows');
      }
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('a signed-in account reports unknown without sending its credential', async () => {
    const { service } = credentialRecoveryFixture();
    const dir = await mkdtemp(join(tmpdir(), 'usage-route-'));
    writeFileSync(
      join(dir, 'auth.json'),
      JSON.stringify({ access_token: 'tok', account_id: 'acct' }),
    );
    // Point the connection's global dir at a real signed-in config.
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = dir;
    const fetch = vi.fn();
    globalThis.fetch = fetch;
    try {
      const app = createAppHomeRoutes({ connectionService: service as any });
      const res = await app.request('/agent/codex/credential-usage');
      const body = await readJson<{
        data: {
          credentials: Array<{
            ref: string | null;
            usage: { status: string; windows?: Array<{ usedPercent: number }> };
          }>;
        };
      }>(res);
      const [connectionAccount, profile] = body.data.credentials;
      expect(res.status).toBe(200);
      expect(connectionAccount?.usage.status).toBe('unknown');
      expect(connectionAccount?.usage).not.toHaveProperty('windows');
      expect(profile?.usage.status).toBe('unknown');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// archive#3549: the command is returned, never spawned, and the auth state
// comes from asking the engine rather than reading a credential file.
describe('enrolment route (station#3549)', () => {
  test('404s for a connection with no app-home channel', async () => {
    const app = createAppHomeRoutes();
    const res = await app.request('/agent/ollama/enrolment/profile-a');
    expect(res.status).toBe(404);
  });

  test('404s for a ref that is not an enrolled profile', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({ connectionService: service as any });
    const res = await app.request('/agent/codex/enrolment/not-a-profile');
    expect(res.status).toBe(404);
  });

  test("returns the engine's own login pointed at the profile home", async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({
      connectionService: service as any,
      loginCapabilities: loginCapabilitiesStub(),
    });

    const res = await app.request('/agent/codex/enrolment/profile-a');
    const body = await readJson<{
      success: boolean;
      data: {
        profileDir: string;
        authState: string;
        command: {
          command: string;
          args: string[];
          env: Record<string, string>;
          description: string;
        };
        login: {
          mechanisms: string[];
          evidence: Array<{ mechanism: string; observedMatch: string }>;
          observedAt: string;
        };
      };
    }>(res);

    expect(res.status).toBe(200);
    expect(body.data.command.command).toBe('codex');
    expect(body.data.command.args).toEqual(['login']);
    // Points at the profile store, not the user's global config.
    expect(body.data.command.env.CODEX_HOME).toBe(body.data.profileDir);
    expect(body.data.profileDir).toContain('credential-profile-');
    // Station never puts a credential in the environment it hands the CLI.
    expect(Object.keys(body.data.command.env)).toEqual(['CODEX_HOME']);
    expect(JSON.stringify(body.data.command)).not.toMatch(
      /token|secret|password/i,
    );
    // No enrolment has happened, and the response must not imply one has.
    expect(body.data.authState).not.toBe('authenticated');
  });

  // The mechanism list is computed at the seam from the evidence beside it,
  // so a payload cannot advertise a login nothing observed.
  test('reports only the mechanisms its own evidence carries', async () => {
    const { service } = credentialRecoveryFixture();
    const app = createAppHomeRoutes({
      connectionService: service as any,
      loginCapabilities: loginCapabilitiesStub([
        {
          mechanism: 'api-key-stdin',
          observedCommand: ['codex', 'login', '--help'],
          observedMatch: '--with-api-key',
          argument: '--with-api-key',
        },
      ]),
    });

    const res = await app.request('/agent/codex/enrolment/profile-a');
    const body = await readJson<{
      data: { login: { mechanisms: string[] } };
    }>(res);

    expect(body.data.login.mechanisms).toEqual(['api-key-stdin']);
  });
});

/**
 * station device-code enrolment. These leaves are the one place Station
 * spawns an engine's login, so the suite drives a REAL
 * `DeviceCodeLoginManager` with a fake child process rather than a fake
 * manager: a stubbed manager would prove the route calls something, not that
 * a caller can start, read and cancel a login.
 */
describe('device-code enrolment routes', () => {
  const CODEX_PROMPT = [
    'Follow these steps to sign in with ChatGPT using device code authorization:',
    '1. Open this link in your browser and sign in to your account',
    '   https://auth.openai.com/codex/device',
    '2. Enter this one-time code',
    '   7IEZ-B1FLE',
    '',
  ].join('\n');

  function fakeChild() {
    let onData: ((chunk: unknown) => void) | undefined;
    const stop = vi.fn<() => Promise<void>>(async () => undefined);
    const stream = {
      on(_event: 'data', listener: (chunk: unknown) => void) {
        onData = listener;
        return stream;
      },
    };
    return {
      stop,
      emitPrompt: () => onData?.(Buffer.from(CODEX_PROMPT, 'utf8')),
      child: {
        stdout: stream as unknown as NodeJS.ReadableStream,
        stderr: null,
        on: () => undefined,
        stop,
      } as unknown as DeviceCodeChildProcess,
    };
  }

  function routes(
    options: {
      deviceCode?: boolean;
      signedIn?: boolean;
      /** Hold environment preparation open, so a cancel can land before the spawn. */
      holdBaseEnv?: boolean;
      holdAuthCheck?: boolean;
      /**
       * `by-directory` mirrors codex-cli 0.154.0: pointed at a CODEX_HOME that
       * does not exist, `codex login status` reports a configuration error
       * (read as `unknown`); pointed at an existing empty one, "Not logged in".
       */
      status?: 'authenticated' | 'unauthenticated' | 'unknown' | 'by-directory';
    } = {},
  ) {
    const envGate: { release?: () => void } = {};
    const authGate: { release?: () => void } = {};
    const { service } = credentialRecoveryFixture();
    const spawned = fakeChild();
    const spawnLogin = vi.fn(() => spawned.child);
    const deviceCodeLogins = new DeviceCodeLoginManager({
      spawnLogin: spawnLogin as never,
      baseEnv: options.holdBaseEnv
        ? () =>
            new Promise((resolve) => {
              envGate.release = () => resolve({ PATH: '/usr/bin' });
            })
        : async () => ({ PATH: '/usr/bin' }),
      capabilities: async () => ({
        engine: 'codex' as const,
        observedAt: '2026-09-11T00:00:00.000Z',
        evidence:
          options.deviceCode === false
            ? []
            : [
                {
                  mechanism: 'device-code' as const,
                  observedCommand: ['codex', 'login', '--help'],
                  observedMatch: '--device-auth',
                  argument: '--device-auth',
                },
              ],
      }),
      verify: async (_engine: string, dir: string) => {
        if (options.holdAuthCheck) {
          await new Promise<void>((resolve) => {
            authGate.release = resolve;
          });
        }
        if (options.status === 'by-directory') {
          return {
            state: existsSync(dir)
              ? ('unauthenticated' as const)
              : ('unknown' as const),
          };
        }
        if (options.status) return { state: options.status };
        return {
          state: options.signedIn
            ? ('authenticated' as const)
            : ('unauthenticated' as const),
        };
      },
      now: () => new Date('2026-09-11T12:00:00.000Z'),
      schedule: () => () => undefined,
    });
    const app = createAppHomeRoutes({
      connectionService: service as any,
      loginCapabilities: loginCapabilitiesStub(),
      deviceCodeLogins,
    });
    return {
      app,
      spawned,
      spawnLogin,
      deviceCodeLogins,
      envGate,
      authGate,
    };
  }

  test('starts a login and relays the URL and code the CLI printed', async () => {
    const { app, spawned, spawnLogin } = routes();

    const started = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    expect(started.status).toBe(200);
    expect(spawnLogin).toHaveBeenCalledTimes(1);
    spawned.emitPrompt();

    const read = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
    );
    const body = await readJson<{
      success: boolean;
      data: {
        login: { phase: string; verificationUri: string; userCode: string };
      };
    }>(read);

    expect(body.data.login).toMatchObject({
      phase: 'awaiting-approval',
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: '7IEZ-B1FLE',
    });
    // Station relays two strings and holds nothing else.
    expect(JSON.stringify(body)).not.toMatch(/token|secret|password/i);
  });

  test('a second start returns the same login rather than a second process', async () => {
    const { app, spawnLogin } = routes();
    await app.request('/agent/codex/enrolment/profile-a/device-code', {
      method: 'POST',
    });

    const again = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    const body = await readJson<{ data: { outcome: string } }>(again);

    expect(body.data.outcome).toBe('existing');
    expect(spawnLogin).toHaveBeenCalledTimes(1);
  });

  test('refuses, without spawning, when the engine advertises no device-code login', async () => {
    const { app, spawnLogin } = routes({ deviceCode: false });

    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      data: { outcome: 'unsupported' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('refuses, without spawning, a profile that is already signed in', async () => {
    const { app, spawnLogin } = routes({ signedIn: true });

    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    const body = await readJson<{
      success: boolean;
      data: { outcome: string };
    }>(res);

    expect(res.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      data: { outcome: 'already-signed-in' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  /*
   * The first-time case this feature exists for. Profile homes are created
   * lazily, and codex treats a missing CODEX_HOME as a configuration error, so
   * without creating the home first the sign-in check reads "unknown" and the
   * login is refused for every profile that has never been used.
   */
  test('a profile that has never been used gets its home created, so the first login is not refused', async () => {
    const { app, spawnLogin } = routes({ status: 'by-directory' });

    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );

    expect(res.status).toBe(200);
    expect(spawnLogin).toHaveBeenCalledTimes(1);
  });

  test('refuses, without spawning, when the engine cannot report the sign-in state', async () => {
    const { app, spawnLogin } = routes({ status: 'unknown' });

    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    const body = await readJson<{
      success: boolean;
      data: { outcome: string };
    }>(res);

    expect(res.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      data: { outcome: 'sign-in-state-unknown' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a start after shutdown is refused as unavailable, not reported as a success', async () => {
    const { app, spawnLogin, deviceCodeLogins } = routes();
    deviceCodeLogins.cancelAll();

    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    const body = await readJson<{
      success: boolean;
      data: { outcome: string };
    }>(res);

    expect(res.status).toBe(503);
    expect(body).toMatchObject({ success: false, data: { outcome: 'closed' } });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a login cancelled before it spawned is reported as cancelled, not as a success', async () => {
    const { app, spawnLogin, envGate } = routes({ holdBaseEnv: true });

    const started = app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    await vi.waitFor(() => expect(envGate.release).toBeTypeOf('function'));
    const cancelled = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
      { method: 'DELETE' },
    );
    expect(cancelled.status).toBe(200);
    envGate.release?.();

    const res = await started;
    const body = await readJson<{
      success: boolean;
      data: { outcome: string };
    }>(res);
    expect(res.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      data: { outcome: 'cancelled' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('DELETE acknowledges a pending login and POST reports the same cancellation', async () => {
    const { app, spawnLogin, authGate } = routes({
      holdAuthCheck: true,
      signedIn: true,
    });
    const path = '/agent/codex/enrolment/profile-a/device-code';
    const started = app.request(path, { method: 'POST' });
    let cancelled: Response;
    try {
      await vi.waitFor(() => expect(authGate.release).toBeTypeOf('function'));
      cancelled = await app.request(path, { method: 'DELETE' });
    } finally {
      authGate.release?.();
    }

    expect(cancelled.status).toBe(200);
    const { data } = await readJson<{ data: { login: unknown } }>(cancelled);
    expect(data.login).toMatchObject({ engine: 'codex', phase: 'cancelled' });
    const result = await started;
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      success: false,
      data: { outcome: 'cancelled', login: data.login },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('DELETE acknowledges cancellation and a replacement POST is busy until the process stops', async () => {
    const { app, spawned, spawnLogin } = routes();
    const stopGate: { release?: () => void } = {};
    spawned.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stopGate.release = resolve;
        }),
    );
    const path = '/agent/codex/enrolment/profile-a/device-code';
    await app.request(path, { method: 'POST' });
    spawned.emitPrompt();

    try {
      const cancelled = await app.request(path, { method: 'DELETE' });
      expect(cancelled.status).toBe(200);
      expect(await cancelled.json()).toMatchObject({
        data: { login: { phase: 'cancelled' } },
      });
      expect(spawned.stop).toHaveBeenCalledOnce();

      const replacement = await app.request(path, { method: 'POST' });
      expect(replacement.status).toBe(429);
      expect(await replacement.json()).toMatchObject({
        data: { outcome: 'busy' },
      });
      expect(spawnLogin).toHaveBeenCalledOnce();
    } finally {
      stopGate.release?.();
    }
  });

  test('reading a login nobody started is a 404, not an invented record', async () => {
    const { app } = routes();
    const res = await app.request(
      '/agent/codex/enrolment/profile-a/device-code',
    );
    expect(res.status).toBe(404);
  });

  test('a profile that is not enrolled cannot start a login', async () => {
    const { app, spawnLogin } = routes();
    const res = await app.request(
      '/agent/codex/enrolment/not-a-profile/device-code',
      { method: 'POST' },
    );
    expect(res.status).toBe(404);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a connection with no app-home channel cannot start a login', async () => {
    const { app, spawnLogin } = routes();
    const res = await app.request(
      '/agent/ollama/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    expect(res.status).toBe(404);
    expect(spawnLogin).not.toHaveBeenCalled();
  });
});

test.each([
  [
    'claude',
    { claudeAiOauth: { accessToken: 'selected' } },
    { five_hour: { utilization: 13 } },
  ],
  [
    'codex',
    { tokens: { access_token: 'selected' } },
    { rate_limit: { primary_window: { used_percent: 13 } } },
  ],
] as const)(
  'a turned-off %s engine with the provider allowance opted into is never asked for it',
  async (provider, credential, response) => {
    const fixture = credentialRecoveryFixture();
    const receipts: Record<string, string> = {};
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(JSON.stringify(response)),
    );
    const readTextFile = vi.fn(async () => JSON.stringify(credential));
    const official = vi.fn(async () => ({
      kind: 'unavailable' as const,
      reason: 'not-reported' as const,
    }));
    let enabled = true;
    const app = createAppHomeRoutes({
      connectionService: {
        ...fixture.service,
        getConnection: vi.fn(async () =>
          agentConnectionFixture({ id: provider, type: provider, enabled }),
        ),
        readQuotaSnapshot: official,
      },
      isLoginReadCurrent: () => true,
      loginCapabilities: loginCapabilitiesStub(),
      accountAuth: async () => ({ state: 'authenticated' }),
      loadProviderAllowanceReceipts: async () => receipts,
      privateAllowanceDeps: { fetch, readTextFile, now: () => new Date() },
    });
    const { data } = await readJson<{ data: EngineAccounts }>(
      await app.request(`/agent/${provider}/accounts`),
    );
    const choice = data.accounts.find(
      (account) => account.ref === 'profile-a',
    )?.providerAllowance;
    if (!choice) throw new Error('Missing profile notice');
    // Opted in: the reading is allowed to reach the provider while it is on.
    receipts[choice.accountKey] = choice.noticeRevision;
    await readJson(
      await app.request(
        `/agent/${provider}/account-usage?profileRef=profile-a`,
      ),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockClear();
    readTextFile.mockClear();
    official.mockClear();

    // Turned off: every read, on mount and on Refresh alike, makes no request
    // to the provider and does not read the stored credential.
    enabled = false;
    for (const url of [
      `/agent/${provider}/account-usage?profileRef=profile-a`,
      `/agent/${provider}/account-usage?profileRef=profile-a`,
      `/agent/${provider}/account-usage`,
      `/agent/${provider}/credential-usage`,
    ]) {
      const res = await app.request(url);
      expect(res.status).toBe(200);
      if (url.includes('account-usage'))
        await expect(readJson(res)).resolves.toMatchObject({
          data: {
            status: 'unknown',
            reason: 'Station reads this once the engine is turned on.',
          },
        });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(readTextFile).not.toHaveBeenCalled();
    expect(official).not.toHaveBeenCalled();
  },
);

test('account reads follow the connection home without creating it or changing execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'account-route-home-'));
  try {
    const fixture = credentialRecoveryFixture();
    const quota = vi.fn(async (_id: string, ref?: string | null) => ({
      kind: 'snapshot' as const,
      snapshot: {
        connectionId: 'codex',
        provider: 'codex' as const,
        source: 'provider-reported' as const,
        accountScope: ref ? ('profile' as const) : ('global' as const),
        observedAt: '2026-10-01T00:00:00Z',
        windows: ref
          ? []
          : [
              {
                id: 'primary',
                usedPercent: 21,
                scope: 'account' as const,
                observedAt: '2026-10-01T00:00:00Z',
              },
            ],
      },
    }));
    const service = {
      ...fixture.service,
      readQuotaSnapshot: quota,
      getConnection: vi.fn(async () =>
        agentConnectionFixture({
          id: 'codex',
          type: 'codex',
          config: {
            provider: 'codex',
            configHome: root,
            useAppHome: true,
            env: { CODEX_HOME: '/wrong-account' },
          },
        }),
      ),
    };
    const auth = vi.fn(async () => ({ state: 'unauthenticated' as const }));
    const app = createAppHomeRoutes({
      connectionService: service,
      isLoginReadCurrent: () => true,
      mayLogin: () => true,
      loginCapabilities: loginCapabilitiesStub(),
      accountAuth: auth,
    });
    const accounts = await app.request('/agent/codex/accounts');
    expect(accounts.status).toBe(200);
    // A connection that keeps a config home of its own has no trusted resolver:
    // no sign-in status subprocess runs for it, so none receives its configuration.
    expect(auth).not.toHaveBeenCalled();
    expect(
      ((await accounts.clone().json()) as { data: { accounts: unknown[] } })
        .data.accounts[0],
    ).toMatchObject({
      ref: null,
      authState: 'unknown',
      login: 'unavailable',
    });
    const response = await app.request('/agent/codex/account-usage');
    expect(response.status).toBe(200);
    expect(quota).toHaveBeenCalledWith('codex', null);
    const legacy = await readJson<{ data: { windows: object[] } }>(response);
    expect(legacy.data.windows[0]).toMatchObject({ usedPercent: 21 });
    expect(legacy.data.windows[0]).not.toHaveProperty('scope');
    const scoped = await app.request(
      '/agent/codex/account-usage?fields=window-scope',
    );
    expect(scoped.status).toBe(200);
    expect(await readJson(scoped)).toMatchObject({
      data: { status: 'ok', windows: [{ scope: 'account', usedPercent: 21 }] },
    });
    const selected = await app.request(
      '/agent/codex/account-usage?profileRef=profile-a',
    );
    expect(selected.status).toBe(200);
    expect(quota).toHaveBeenLastCalledWith('codex', 'profile-a');
    const { data } = await readJson<{ data: object }>(selected);
    expect(data).toMatchObject({ status: 'unknown' });
    expect(data).not.toHaveProperty('windows');
    expect(service.applyCredentialProfile).not.toHaveBeenCalled();
    expect(JSON.stringify(await accounts.json())).not.toContain(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  [
    'claude',
    'https://api.anthropic.com/api/oauth/usage',
    { claudeAiOauth: { accessToken: 'selected' } },
    { five_hour: { utilization: 13 } },
  ],
  [
    'codex',
    'https://chatgpt.com/backend-api/wham/usage',
    { tokens: { access_token: 'selected' } },
    { rate_limit: { primary_window: { used_percent: 13 } } },
  ],
] as const)(
  '%s sends only the selected account’s credential after opt-in',
  async (provider, url, credential, response) => {
    const fixture = credentialRecoveryFixture();
    const receipts: Record<string, string> = {};
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(JSON.stringify(response)),
    );
    const selectedDir = credentialProfileAppHomeDir(provider, 'profile-a');
    const selectedFile = join(
      selectedDir,
      provider === 'claude' ? '.credentials.json' : 'auth.json',
    );
    const readTextFile = vi.fn(async (file: string) =>
      JSON.stringify(file === selectedFile ? credential : {}),
    );
    const official = vi.fn(async (id: string) => ({
      kind: 'snapshot' as const,
      snapshot: {
        connectionId: id,
        provider,
        source: 'provider-reported' as const,
        accountScope: 'global' as const,
        observedAt: new Date().toISOString(),
        windows: [
          {
            id: 'primary',
            usedPercent: 5,
            observedAt: new Date().toISOString(),
          },
        ],
      },
    }));
    const app = createAppHomeRoutes({
      connectionService: {
        ...fixture.service,
        getConnection: vi.fn(async () =>
          agentConnectionFixture({ id: provider, type: provider }),
        ),
        readQuotaSnapshot: official,
      },
      isLoginReadCurrent: () => true,
      loginCapabilities: loginCapabilitiesStub(),
      accountAuth: async () => ({ state: 'authenticated' }),
      loadProviderAllowanceReceipts: async () => receipts,
      privateAllowanceDeps: { fetch, readTextFile, now: () => new Date() },
    });
    const { data } = await readJson<{ data: EngineAccounts }>(
      await app.request(`/agent/${provider}/accounts`),
    );
    const choice = data.accounts.find(
      (account) => account.ref === 'profile-a',
    )?.providerAllowance;
    expect(choice).toMatchObject({
      enabled: false,
      noticeRevision: PROVIDER_ALLOWANCE_NOTICE_REVISION,
    });
    if (!choice) throw new Error('Missing profile notice');
    const path = `/agent/${provider}/account-usage`;
    await expect(
      readJson(await app.request(`${path}?profileRef=profile-a`)),
    ).resolves.toMatchObject({
      data: { status: 'ok', windows: [{ usedPercent: 5 }] },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(readTextFile).not.toHaveBeenCalled();

    receipts[choice.accountKey] = choice.noticeRevision;
    await expect(readJson(await app.request(path))).resolves.toMatchObject({
      data: { status: 'ok', windows: [{ usedPercent: 5 }] },
    });
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      readJson(await app.request(`${path}?profileRef=profile-a`)),
    ).resolves.toMatchObject({
      data: { status: 'ok', windows: [{ usedPercent: 13 }] },
    });
    expect(readTextFile.mock.calls).toEqual([[selectedFile]]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': 'Station',
          Authorization: 'Bearer selected',
        }),
        redirect: 'error',
      }),
    );
  },
);
