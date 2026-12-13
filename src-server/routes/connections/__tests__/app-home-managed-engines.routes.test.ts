import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { agentConnectionFixture } from '../../../../tests/helpers/connection-fixtures.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

// Every child process the route starts; the Keychain read is
// `/usr/bin/security` (other children, such as `ps` for process identity,
// read no credential).
const execFile = vi.hoisted(() =>
  vi.fn((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback === 'function')
      callback(new Error('no Keychain entry in this test'));
  }),
);
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile,
}));

const { installManagedEngineLimits } = await import(
  '../../../security/managed-engine-limits.js'
);
const { createAppHomeRoutes } = await import('../app-home.js');

const makeTempDir = trackTempDirs();

const keychainReads = () =>
  execFile.mock.calls.filter(([command]) => command === '/usr/bin/security');

function install(allowed: string[] | null) {
  if (!allowed) return installManagedEngineLimits(null);
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { engines: { allowed } },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedEngineLimits({
    document: parsed.document,
    summary: summarizeManagedPolicy(parsed.document),
  });
}

describe('a disallowed engine account at the app-home routes', () => {
  const originalFetch = globalThis.fetch;
  let home: string;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createAppHomeRoutes>;

  beforeEach(async () => {
    home = makeTempDir('managed-account-usage-');
    // A signed-in Claude account in the connection's config folder.
    await writeFile(
      join(home, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'live-token' } }),
    );
    execFile.mockClear();
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as never;
    const connection = agentConnectionFixture({
      id: 'claude',
      type: 'claude',
      config: { provider: 'claude', env: { CLAUDE_CONFIG_DIR: home } },
    });
    app = createAppHomeRoutes({
      connectionService: {
        getConnection: vi.fn(async () => connection),
        getCredentialRecovery: vi.fn(async () => ({
          profiles: [],
          group: { profileRefs: [], enrolledProfileRefs: [] },
          policy: { automatic: false },
          application: { capability: 'unsupported', outcome: 'unsupported' },
        })),
      } as never,
      isLoginReadCurrent: () => true,
    });
  });

  afterEach(async () => {
    install(null);
    globalThis.fetch = originalFetch;
  });

  test('with no engine allowed, usage reports unavailable with no credential read and no request', async () => {
    install([]);
    const response = await app.request('/agent/claude/account-usage');
    expect(response.status).toBe(200);
    const body = await readJson<{
      data: { usage?: { status: string; reason?: string } } & {
        status?: string;
        reason?: string;
      };
    }>(response);
    const usage = body.data.usage ?? body.data;
    expect(usage.status).toBe('unknown');
    expect(usage.reason).toContain(
      "Acme's policy manages which engines run on this computer: claude is not allowed",
    );
    expect(keychainReads()).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('with no engine allowed, setting the engine up is refused', async () => {
    install([]);
    const response = await app.request(
      '/agent/claude/enrolment/profile-a/device-code',
      { method: 'POST' },
    );
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({
      code: 'managed-policy-engine-refused',
    });
    expect(keychainReads()).toEqual([]);
  });

  test('an allowed Claude account reports unknown without a Keychain lookup or vendor request', async () => {
    install(['claude']);
    const response = await app.request('/agent/claude/account-usage');
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      data: {
        status: 'unknown',
        reason: expect.stringContaining('no official reading'),
      },
    });
    expect(keychainReads()).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the credential seams every caller reaches', () => {
  afterEach(() => install(null));

  test('both sign-in detectors read nothing for a disallowed engine', async () => {
    const { detectCodexAuthState } = await import(
      '../../../providers/auth/codex-auth.js'
    );
    const { detectClaudeAuthState } = await import(
      '../../../providers/auth/claude-auth.js'
    );
    const dir = makeTempDir('managed-codex-auth-');
    try {
      await writeFile(
        join(dir, 'auth.json'),
        JSON.stringify({ tokens: { access_token: 'live-token' } }),
      );
      install([]);
      expect(await detectCodexAuthState(dir)).toBe('unknown');
      execFile.mockClear();
      expect(await detectClaudeAuthState({ CLAUDE_CONFIG_DIR: dir }, dir)).toBe(
        'unknown',
      );
      expect(keychainReads()).toEqual([]);
      // Control: allowed, the same credential file reads as signed in.
      install(['codex']);
      expect(await detectCodexAuthState(dir)).toBe('authenticated');
    } finally {
      install(null);
    }
  });
});
