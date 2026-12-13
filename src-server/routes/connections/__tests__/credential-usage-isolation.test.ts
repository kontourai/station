import { describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { createAppHomeRoutes } from '../app-home.js';

vi.mock('../../../services/connections/engine-account-quota.js', () => ({
  readEngineAccountQuota: vi.fn(async () => {
    throw new Error('reader rejected');
  }),
}));

function recoveryFixture() {
  return {
    getCredentialRecovery: vi.fn(async () => ({
      profiles: [{ ref: 'profile-a', label: 'Account A' }],
      group: { profileRefs: [], enrolledProfileRefs: [] },
      policy: { automatic: false },
      application: { capability: 'restart_resume' },
    })),
    getConnection: vi.fn(async () => ({
      kind: 'agent',
      capabilities: ['agent-runtime'],
    })),
  };
}

describe('credential usage route — a rejected read is isolated', () => {
  test('a reader that rejects yields per-account unknown, not a 500', async () => {
    const app = createAppHomeRoutes({
      connectionService: recoveryFixture() as never,
    });

    const res = await app.request('/agent/codex/credential-usage');
    const body = await readJson<{
      success: boolean;
      data: {
        credentials: Array<{
          ref: string | null;
          usage: { status: string; reason?: string };
        }>;
      };
    }>(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    // Both the connection's own account and the enrolled profile are present.
    expect(body.data.credentials).toHaveLength(2);
    for (const entry of body.data.credentials) {
      expect(entry.usage.status).toBe('unknown');
      expect(entry.usage.reason).toBeTruthy();
    }
  });
});
