import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { agentConnectionFixture } from '../../../../tests/helpers/connection-fixtures.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { credentialProfileAppHomeDir } from '../../../providers/app-home/credential-profile-registry.js';
import { createAppHomeRoutes } from '../app-home.js';

/**
 * Opening a turned-off engine's page lists its accounts and sign-in profiles
 * and mounts a sign-in panel per saved profile. Asking how an engine signs in,
 * or whether an account is signed in, runs the engine's program, so for an
 * engine that is turned off these reads answer from the engine's own files and
 * nothing is run. A turned-on engine is asked.
 */
describe('App home account reads for a turned-off engine', () => {
  const makeTempDir = trackTempDirs();
  let codexHome: string;
  let stationHome: string;

  beforeEach(() => {
    codexHome = makeTempDir('station-off-codex-home-');
    stationHome = makeTempDir('station-off-station-home-');
    vi.stubEnv('CODEX_HOME', codexHome);
    vi.stubEnv('STATION_HOME', stationHome);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const recovery = {
    profiles: [{ ref: 'profile-a', label: 'Work' }],
    group: { profileRefs: ['profile-a'], enrolledProfileRefs: [] },
    policy: { automatic: false },
    application: {
      capability: 'restart_resume' as const,
      outcome: 'adopted' as const,
    },
  };

  function routesFor(enabled: boolean, id: 'codex' | 'claude' = 'codex') {
    const loginCapabilities = vi.fn(async () => ({
      engine: 'codex' as const,
      evidence: [],
      observedAt: '2026-11-30T00:00:00.000Z',
    }));
    const accountAuth = vi.fn(async () => ({
      state: 'authenticated' as const,
    }));
    const getConnection = vi.fn(async () =>
      agentConnectionFixture({ id, type: id, enabled }),
    );
    const app = createAppHomeRoutes({
      connectionService: {
        getConnection,
        getCredentialRecovery: vi.fn(async () => recovery),
      } as never,
      isLoginReadCurrent: () => true,
      loginCapabilities,
      accountAuth,
    });
    return { app, loginCapabilities, accountAuth, getConnection };
  }

  /** The profile folder a saved profile reads, with a Codex credential in it. */
  function signInProfile(token: boolean) {
    const dir = credentialProfileAppHomeDir('codex', 'profile-a');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'auth.json'),
      JSON.stringify(token ? { tokens: { access_token: 'fixture' } } : {}),
    );
  }

  test('listing accounts starts nothing and reads sign-in from the credential files', async () => {
    writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: 'fixture' } }),
    );
    const { app, loginCapabilities, accountAuth } = routesFor(false);
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    expect(loginCapabilities).not.toHaveBeenCalled();
    expect(accountAuth).not.toHaveBeenCalled();
    const body = (await res.json()) as {
      data: { accounts: Array<{ ref: string | null; authState: string }> };
    };
    expect(body.data.accounts).toEqual([
      expect.objectContaining({ ref: null, authState: 'authenticated' }),
      // The saved profile has no folder yet, so it is signed out.
      expect.objectContaining({
        ref: 'profile-a',
        authState: 'unauthenticated',
      }),
    ]);
    expect(
      body.data.accounts.every(
        (a) => (a as { login?: string }).login === 'unavailable',
      ),
    ).toBe(true);
  });

  test('listing sign-in profiles starts nothing and reads each from its files', async () => {
    signInProfile(true);
    const { app, loginCapabilities, accountAuth } = routesFor(false);
    const res = await app.request('/agent/codex/device-code-profiles');
    expect(res.status).toBe(200);
    expect(loginCapabilities).not.toHaveBeenCalled();
    expect(accountAuth).not.toHaveBeenCalled();
    const body = (await res.json()) as {
      data: { profiles: Array<{ authState: string; mechanisms: string[] }> };
    };
    expect(body.data.profiles).toEqual([
      expect.objectContaining({ authState: 'authenticated', mechanisms: [] }),
    ]);
  });

  test('a mounted saved profile starts nothing: its state comes from its files and it offers no sign-in', async () => {
    signInProfile(false);
    const { app, loginCapabilities } = routesFor(false);
    const res = await app.request('/agent/codex/enrolment/profile-a');
    expect(res.status).toBe(200);
    expect(loginCapabilities).not.toHaveBeenCalled();
    const body = (await res.json()) as {
      data: {
        authState: string;
        login: { mechanisms: string[]; unavailableReason?: string };
      };
    };
    expect(body.data.authState).toBe('unauthenticated');
    expect(body.data.login.mechanisms).toEqual([]);
    expect(body.data.login.unavailableReason).toMatch(/turned off/);
  });

  test("#6857 a saved Claude account is not signed in by Station's own API key", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'inherited');
    mkdirSync(credentialProfileAppHomeDir('claude', 'profile-a'), {
      recursive: true,
    });
    const { app } = routesFor(false, 'claude');
    const states = [];
    for (const path of ['accounts', 'device-code-profiles']) {
      const res = await app.request(`/agent/claude/${path}`);
      const { data } = (await res.json()) as {
        data: Record<string, Array<{ ref: string | null; authState: string }>>;
      };
      states.push(
        ...(data.accounts ?? data.profiles)!.map((a) => [a.ref, a.authState]),
      );
    }
    const mounted = await app.request('/agent/claude/enrolment/profile-a');
    const { data } = (await mounted.json()) as { data: { authState: string } };
    states.push(['mounted', data.authState]);
    expect(states).toHaveLength(4);
    for (const [ref, state] of states)
      if (ref === null) expect(state).toBe('authenticated');
      else expect(state).not.toBe('authenticated');
  });

  test('the connection is read without inspecting any engine', async () => {
    const { app, getConnection } = routesFor(false);
    await app.request('/agent/codex/enrolment/profile-a');
    expect(getConnection).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({
        includePrerequisites: false,
        includeModelCatalog: false,
        includeCommands: false,
      }),
    );
  });

  test('a turned-on engine is still asked how it signs in and whether it is signed in', async () => {
    signInProfile(false);
    const { app, loginCapabilities, accountAuth } = routesFor(true);
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    expect(loginCapabilities).toHaveBeenCalledOnce();
    expect(accountAuth).toHaveBeenCalled();
    const mounted = await app.request('/agent/codex/enrolment/profile-a');
    expect(mounted.status).toBe(200);
    expect(loginCapabilities).toHaveBeenCalledTimes(2);
  });
});
