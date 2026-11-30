import { describe, expect, test, vi } from 'vitest';
import { agentConnectionFixture } from '../../../../tests/helpers/connection-fixtures.js';
import { createAppHomeRoutes } from '../app-home.js';

/**
 * Opening a turned-off engine's page lists its accounts and sign-in profiles.
 * Asking how an engine signs in, or whether an account is signed in, runs the
 * engine's program, so for an engine that is turned off these reads answer
 * from files and say "unknown": nothing is run. A turned-on engine is asked.
 */
describe('App home account reads for a turned-off engine', () => {
  const recovery = {
    profiles: [{ ref: 'profile-a', label: 'Work' }],
    group: { profileRefs: ['profile-a'], enrolledProfileRefs: [] },
    policy: { automatic: false },
    application: {
      capability: 'restart_resume' as const,
      outcome: 'adopted' as const,
    },
  };

  function routesFor(enabled: boolean) {
    const loginCapabilities = vi.fn(async () => ({
      engine: 'codex' as const,
      evidence: [],
      observedAt: '2026-11-30T00:00:00.000Z',
    }));
    const accountAuth = vi.fn(async () => ({
      state: 'authenticated' as const,
    }));
    const app = createAppHomeRoutes({
      connectionService: {
        getConnection: vi.fn(async () =>
          agentConnectionFixture({ id: 'codex', type: 'codex', enabled }),
        ),
        getCredentialRecovery: vi.fn(async () => recovery),
      } as never,
      isLoginReadCurrent: () => true,
      loginCapabilities,
      accountAuth,
    });
    return { app, loginCapabilities, accountAuth };
  }

  test('listing accounts starts nothing and reports sign-in as unknown', async () => {
    const { app, loginCapabilities, accountAuth } = routesFor(false);
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    expect(loginCapabilities).not.toHaveBeenCalled();
    expect(accountAuth).not.toHaveBeenCalled();
    const body = (await res.json()) as {
      data: { accounts: Array<{ authState: string; login: string }> };
    };
    expect(body.data.accounts.map((a) => a.authState)).toEqual([
      'unknown',
      'unknown',
    ]);
    expect(body.data.accounts.every((a) => a.login === 'unavailable')).toBe(
      true,
    );
  });

  test('listing sign-in profiles starts nothing and reports their state as unknown', async () => {
    const { app, loginCapabilities } = routesFor(false);
    const res = await app.request('/agent/codex/device-code-profiles');
    expect(res.status).toBe(200);
    expect(loginCapabilities).not.toHaveBeenCalled();
    const body = (await res.json()) as {
      data: {
        profiles: Array<{ authState: string; mechanisms: string[] }>;
      };
    };
    expect(body.data.profiles).toEqual([
      expect.objectContaining({ authState: 'unknown', mechanisms: [] }),
    ]);
  });

  test('a turned-on engine is still asked how it signs in and whether it is signed in', async () => {
    const { app, loginCapabilities, accountAuth } = routesFor(true);
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    expect(loginCapabilities).toHaveBeenCalledOnce();
    expect(accountAuth).toHaveBeenCalled();
    const body = (await res.json()) as {
      data: { accounts: Array<{ ref: string | null; authState: string }> };
    };
    expect(body.data.accounts[0]).toMatchObject({
      ref: null,
      authState: 'authenticated',
    });
  });
});
