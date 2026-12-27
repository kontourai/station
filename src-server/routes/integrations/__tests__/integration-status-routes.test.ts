import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IntegrationConnectionStatus } from '@kontourai/station-contracts/integration-status';
import { parseIntegrationStatus } from '@kontourai/station-contracts/integration-status';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  createIntegrationStatusProbes,
  createIntegrationStatusReader,
  githubSignInChanged,
} from '../../../services/integrations/integration-status-service.js';
import { InboundWebhookConfigurationStore } from '../../../services/webhooks/inbound-webhook-store.js';
import type { execGitContextCommand } from '../../../utils/git-exec.js';
import { createIntegrationStatusRoutes } from '../integration-status-routes.js';

function route(
  readStatus: ReturnType<typeof createIntegrationStatusReader>,
  mayRead = () => true,
) {
  const app = new Hono();
  app.route(
    '/api/integrations/status',
    createIntegrationStatusRoutes({
      readStatus,
      mayRead,
      githubAuthenticationEnabled: () => true,
    }),
  );
  return app;
}

async function read(app: Hono, path = '/api/integrations/status') {
  const response = await app.request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body = await readJson<{ success: boolean; data: unknown }>(response);
  const status = parseIntegrationStatus(body.data);
  expect(body.success).toBe(true);
  expect(status).not.toBeNull();
  return status!;
}

describe('integration status route', () => {
  const makeTempDir = trackTempDirs();
  test('no capability without a computation: every returned action is the result of a probe that ran', async () => {
    const expected: IntegrationConnectionStatus[] = [
      {
        connectionId: 'github',
        provider: 'github',
        actions: [
          {
            action: 'read',
            computedBy: 'github.probe',
            state: 'failed',
            reason: 'github probe failure',
          },
        ],
      },
      {
        connectionId: 'discord',
        provider: 'discord',
        actions: [
          {
            action: 'continue',
            computedBy: 'discord.probe',
            state: 'works',
            reason: 'discord probe result',
          },
        ],
      },
      {
        connectionId: 'slack',
        provider: 'slack',
        actions: [
          {
            action: 'notify',
            computedBy: 'slack.probe',
            state: 'unsupported',
            reason: 'slack probe result',
          },
        ],
      },
      {
        connectionId: 'webhook',
        provider: 'webhook',
        actions: [
          {
            action: 'start',
            computedBy: 'webhook.probe',
            state: 'failed',
            reason: 'webhook probe failure',
          },
        ],
      },
      {
        connectionId: 'linear',
        provider: 'linear',
        actions: [
          {
            action: 'write',
            computedBy: 'linear.probe',
            state: 'waiting-on-provider',
            reason: 'linear probe result',
          },
        ],
      },
      {
        connectionId: 'jira',
        provider: 'jira',
        actions: [
          {
            action: 'write',
            computedBy: 'jira.probe',
            state: 'waiting-on-provider',
            reason: 'jira probe result',
          },
        ],
      },
    ];
    const probes = expected.map((result) => ({
      run: vi.fn(async () => structuredClone(result)),
    }));
    const status = await read(route(createIntegrationStatusReader(probes)));
    expect(status.connections).toEqual(expected);
    for (const probe of probes) expect(probe.run).toHaveBeenCalledOnce();
  });

  test('reports live probes, failures and missing tracker account connections', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('not signed in'), { code: 4 });
    });
    const discord = vi.fn(() => ({
      state: 'failed' as const,
      reason: 'Gateway authentication failed.',
    }));
    const webhook = vi.fn(() => ({
      schemaVersion: 1 as const,
      enabled: true,
      tokens: [
        {
          id: 'x',
          name: 'x',
          secret: 'x'.repeat(32),
          starts: [{ agentId: 'agent' }],
        },
      ],
    }));
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: exec as typeof execGitContextCommand,
          readDiscord: discord,
          readWebhook: webhook,
        }),
      ),
    );
    const status = await read(app);
    const byProvider = Object.fromEntries(
      status.connections.map((item) => [item.provider, item]),
    );
    expect(
      byProvider.github.actions.find((item) => item.action === 'read'),
    ).toEqual({
      action: 'read',
      computedBy: 'github.gh-auth-status',
      state: 'failed',
      reason: 'GitHub CLI is not signed in to github.com.',
    });
    expect(
      byProvider.discord.actions.find((item) => item.action === 'continue'),
    ).toEqual({
      action: 'continue',
      computedBy: 'discord.gateway',
      state: 'failed',
      reason: 'Gateway authentication failed.',
    });
    expect(byProvider.webhook.actions[0]).toMatchObject({
      action: 'start',
      computedBy: 'webhook.configuration',
      state: 'unverified',
    });
    expect(
      byProvider.slack.actions.every(
        (item) =>
          item.state === 'unsupported' &&
          item.reason.includes('not configured'),
      ),
    ).toBe(true);
    for (const provider of ['linear', 'jira']) {
      expect(byProvider[provider].actions).toEqual(
        ['read', 'write', 'update-status', 'close-issue'].map((action) => ({
          action,
          computedBy: `${provider}.integration`,
          state: 'unsupported',
          reason: expect.stringContaining(
            `your ${provider === 'linear' ? 'Linear' : 'Jira'} account`,
          ),
        })),
      );
    }
    expect(discord).toHaveBeenCalledOnce();
    expect(webhook).toHaveBeenCalledOnce();
    expect(exec).toHaveBeenCalledOnce();
    expect(exec).toHaveBeenCalledWith(
      'gh',
      ['auth', 'status', '--hostname', 'github.com', '--no-refresh'],
      expect.objectContaining({ windowsHide: true, timeout: 5000 }),
    );
  });

  test.each([false, true])(
    'a GitHub login cannot prove status label access (updates enabled %s)',
    async (enabled) => {
      const app = route(
        createIntegrationStatusReader(
          createIntegrationStatusProbes({
            exec: async () => ({ stdout: '', stderr: '' }),
            githubUpdatesEnabled: () => enabled,
            readDiscord: () => ({
              state: 'unavailable',
              reason: 'Not configured.',
            }),
            readWebhook: () => ({ schemaVersion: 1 }),
          }),
        ),
      );
      const { actions } = (await read(app)).connections[0];
      expect(
        actions.find((item) => item.action === 'update-status')?.state,
      ).toBe(enabled ? 'unverified' : 'unsupported');
      expect(actions.find((item) => item.action === 'close-issue')?.state).toBe(
        'unsupported',
      );
    },
  );

  test('reports a GitHub output limit as the failure instead of a timeout', async () => {
    const exec = vi.fn<typeof execGitContextCommand>(async () => {
      throw Object.assign(new Error('output limit'), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        killed: true,
      });
    });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec,
          readDiscord: () => ({
            state: 'unavailable',
            reason: 'Not configured.',
          }),
          readWebhook: () => ({ schemaVersion: 1 }),
        }),
      ),
    );
    expect((await read(app)).connections[0].actions[0]).toMatchObject({
      state: 'failed',
      reason: 'GitHub authentication check exceeded its output limit.',
    });
  });

  test.each([false, true])(
    'bounds a hung GitHub probe including metadata %s',
    async (metadata) => {
      vi.useFakeTimers();
      try {
        const exec = vi.fn<typeof execGitContextCommand>(
          (_command, _args, options) =>
            new Promise<never>((_, reject) => {
              options?.signal?.addEventListener('abort', () =>
                reject(new Error('executor aborted')),
              );
            }),
        );
        const app = route(
          createIntegrationStatusReader(
            createIntegrationStatusProbes({
              exec,
              readDiscord: () => ({
                state: 'unavailable',
                reason: 'Not configured.',
              }),
              readWebhook: () => ({ schemaVersion: 1 }),
              githubTimeoutMs: 50,
            }),
          ),
        );
        const result = read(
          app,
          `/api/integrations/status${metadata ? '?include=github-authentication' : ''}`,
        );
        await vi.advanceTimersByTimeAsync(50);
        const status = await result;
        expect(status.connections[0].actions[0]).toMatchObject({
          state: 'failed',
          reason: 'GitHub authentication check timed out.',
        });
        expect(exec.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('coalesces concurrent checks and caches the GitHub result until TTL expires', async () => {
    let now = 1_000;
    const exec = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: exec as typeof execGitContextCommand,
          readDiscord: () => ({
            state: 'connected',
            reason: 'Gateway connected.',
          }),
          readWebhook: () => ({ schemaVersion: 1 }),
          now: () => now,
          githubCacheMs: 100,
        }),
      ),
    );
    const [first, second] = await Promise.all([read(app), read(app)]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(first.connections[0].actions[0]).toMatchObject({
      state: 'unverified',
      reason: expect.stringContaining('permissions have not been checked'),
    });
    expect(second).toEqual(first);
    await read(app);
    expect(exec).toHaveBeenCalledTimes(1);
    now += 100;
    await read(app);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('a sign-in Station ran is seen at once, and a check from before it cannot undo that', async () => {
    let answerLate: ((error: Error) => void) | undefined;
    const exec = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            answerLate = reject;
          }),
      )
      .mockResolvedValue({ stdout: '', stderr: '' });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: exec as typeof execGitContextCommand,
          readDiscord: () => ({
            state: 'connected',
            reason: 'Gateway connected.',
          }),
          readWebhook: () => ({ schemaVersion: 1 }),
          now: () => 1_000,
        }),
      ),
    );
    const github = async () =>
      (await read(app)).connections[0].actions[0].state;
    const before = github();
    await vi.waitFor(() => expect(answerLate).toBeDefined());
    githubSignInChanged();
    expect(await github()).toBe('unverified');
    answerLate?.(Object.assign(new Error('signed out'), { code: 4 }));
    expect(await before).toBe('failed');
    expect(await github()).toBe('unverified');
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('rereads webhook configuration and reports disabled, revoked and unreadable states', async () => {
    const readWebhook = vi
      .fn()
      .mockReturnValueOnce({ schemaVersion: 1, enabled: false })
      .mockReturnValueOnce({
        schemaVersion: 1,
        enabled: true,
        tokens: [
          {
            id: 'x',
            name: 'x',
            secret: 'x'.repeat(32),
            revokedAt: '2026-01-01',
            starts: [{ agentId: 'agent' }],
          },
        ],
      })
      .mockImplementationOnce(() => {
        throw new Error('corrupt configuration');
      });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: vi.fn<typeof execGitContextCommand>(async () => ({
            stdout: '',
            stderr: '',
          })),
          readDiscord: () => ({
            state: 'unavailable',
            reason: 'Not configured.',
          }),
          readWebhook,
        }),
      ),
    );
    const webhook = async () =>
      (await read(app)).connections.find((item) => item.provider === 'webhook')!
        .actions[0];
    expect(await webhook()).toMatchObject({
      state: 'not-configured',
      reason: 'Inbound webhooks are not enabled.',
    });
    expect(await webhook()).toMatchObject({
      state: 'not-configured',
      reason: 'No active webhook token has a start grant.',
    });
    expect(await webhook()).toMatchObject({
      state: 'failed',
      reason: 'Inbound webhook configuration could not be read.',
    });
    expect(readWebhook).toHaveBeenCalledTimes(3);
  });

  test('distinguishes an unconfigured Discord gateway from unavailable actions', async () => {
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: vi.fn<typeof execGitContextCommand>(async () => ({
            stdout: '',
            stderr: '',
          })),
          readDiscord: () => ({
            state: 'not-configured',
            reason: 'Discord is not configured or enabled.',
          }),
          readWebhook: () => ({ schemaVersion: 1, enabled: false }),
        }),
      ),
    );
    const discord = (await read(app)).connections.find(
      (item) => item.provider === 'discord',
    )!;
    expect(
      discord.actions.find((item) => item.action === 'notify'),
    ).toMatchObject({
      state: 'not-configured',
      reason: 'Discord is not configured or enabled.',
    });
    expect(
      discord.actions.find((item) => item.action === 'approve'),
    ).toMatchObject({
      state: 'unsupported',
    });
  });

  test('reads the real webhook store without exposing its secret', async () => {
    const home = makeTempDir('integration-status-webhook-');
    const store = new InboundWebhookConfigurationStore(home);
    const secret = 'private-webhook-secret-'.repeat(3);
    const token = {
      id: 'ci',
      name: 'CI',
      secret,
      starts: [{ agentId: 'agent' }],
    };
    store.write({ schemaVersion: 1, enabled: true, tokens: [token] });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec: vi.fn<typeof execGitContextCommand>(async () => ({
            stdout: '',
            stderr: '',
          })),
          readDiscord: () => ({
            state: 'unavailable',
            reason: 'Not configured.',
          }),
          readWebhook: () => store.read(),
        }),
      ),
    );
    const webhook = async () =>
      (await read(app)).connections.find((item) => item.provider === 'webhook')!
        .actions[0];
    const status = await read(app);
    expect(
      status.connections.find((item) => item.provider === 'webhook')
        ?.actions[0],
    ).toMatchObject({
      state: 'unverified',
      reason: expect.stringContaining('active start grant'),
    });
    expect(JSON.stringify(status)).not.toContain(secret);
    store.write({
      schemaVersion: 1,
      enabled: true,
      tokens: [{ ...token, revokedAt: '2026-01-01' }],
    });
    expect(await webhook()).toMatchObject({
      state: 'not-configured',
      reason: 'No active webhook token has a start grant.',
    });
    writeFileSync(join(home, 'security', 'inbound-webhooks.json'), '{invalid');
    expect(await webhook()).toMatchObject({
      state: 'failed',
      reason: 'Inbound webhook configuration could not be read.',
    });
  });

  test('refuses non-operators before probing and rechecks authority after a probe', async () => {
    let current = false;
    const run = vi.fn(async () => {
      current = false;
      return {
        connectionId: 'github',
        provider: 'github' as const,
        actions: [],
      };
    });
    const app = route(createIntegrationStatusReader([{ run }]), () => current);
    expect((await app.request('/api/integrations/status')).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    current = true;
    expect((await app.request('/api/integrations/status')).status).toBe(403);
    expect(run).toHaveBeenCalledOnce();
  });
});

test('opt-in GitHub metadata selects the active account, strips secrets and leaves repository actions unverified', async () => {
  const exec = vi.fn<typeof execGitContextCommand>(async (_command, args) => ({
    stdout: args.includes('--json')
      ? JSON.stringify({
          hosts: {
            'github.com': [
              {
                state: 'success',
                active: false,
                login: 'other-person',
                scopes: 'admin:org',
                token: 'private-inactive-token',
              },
              {
                state: 'success',
                active: true,
                login: 'repo-owner',
                scopes: 'repo, read:org, admin:public_key',
                token: 'private-active-token',
                tokenSource: '/private/credential/path',
              },
            ],
          },
        })
      : '',
    stderr: '',
  }));
  const app = route(
    createIntegrationStatusReader(
      createIntegrationStatusProbes({
        exec,
        now: () => 1234,
        readDiscord: () => ({ state: 'unavailable', reason: 'Unavailable' }),
        readWebhook: () => ({ schemaVersion: 1 }),
      }),
    ),
  );
  const plain = await read(app);
  expect(plain.connections[0].authentication).toBeUndefined();
  const withMetadata = await read(
    app,
    '/api/integrations/status?include=github-authentication',
  );
  expect(withMetadata.connections[0].authentication).toEqual({
    state: 'signed-in',
    observedAt: 1234,
    account: 'repo-owner',
    scopes: ['repo', 'read:org', 'admin:public_key'],
  });
  expect(
    withMetadata.connections[0].actions.find(
      (action) => action.action === 'read',
    )?.state,
  ).toBe('unverified');
  expect(
    withMetadata.connections[0].actions.filter(
      ({ action }) => action === 'update-status' || action === 'close-issue',
    ),
  ).toEqual(
    ['update-status', 'close-issue'].map((action) => ({
      action,
      computedBy: 'github.tracker-write-back',
      state: 'unsupported',
      reason: expect.stringContaining('when a Task changes'),
    })),
  );
  expect(JSON.stringify(withMetadata)).not.toMatch(
    /private-|other-person|admin:org/,
  );
  expect(exec.mock.calls[1]?.[1]).toEqual([
    'auth',
    'status',
    '--hostname',
    'github.com',
    '--json',
    'hosts',
    '--no-refresh',
  ]);
  expect(exec.mock.calls[1]?.[2]).toMatchObject({
    timeout: 5000,
    maxBuffer: 8192,
    windowsHide: true,
  });
});

test.each([
  [
    {
      hosts: {
        'github.com': [
          {
            state: 'failure',
            active: true,
            login: 'old-account',
            scopes: 'repo',
          },
        ],
      },
    },
    'failed',
  ],
  [{ hosts: { 'github.com': [] } }, 'failed'],
  [
    {
      hosts: {
        'github.com': [
          {
            state: 'success',
            active: true,
            login: 'owner',
            scopes: 'ghp_private_secret',
          },
        ],
      },
    },
    'unknown',
  ],
  [
    {
      hosts: {
        'github.com': Array.from({ length: 21 }, () => ({
          state: 'success',
          active: true,
        })),
      },
    },
    'unknown',
  ],
  ['not JSON private-token', 'unknown'],
])('JSON exit zero is not sign-in proof: %j', async (output, state) => {
  const exec = vi.fn<typeof execGitContextCommand>(async () => ({
    stdout: typeof output === 'string' ? output : JSON.stringify(output),
    stderr: '',
  }));
  const app = route(
    createIntegrationStatusReader(
      createIntegrationStatusProbes({
        exec,
        now: () => 1234,
        readDiscord: () => ({ state: 'unavailable', reason: 'Unavailable' }),
        readWebhook: () => ({ schemaVersion: 1 }),
      }),
    ),
  );
  const status = await read(
    app,
    '/api/integrations/status?include=github-authentication',
  );
  expect(status.connections[0].authentication).toEqual({
    state,
    observedAt: 1234,
  });
  expect(status.connections[0].actions[0].state).toBe('failed');
  expect(JSON.stringify(status)).not.toMatch(/old-account|private-|ghp_/);
});

test('metadata preview selects before probing and before release, while ordinary status remains available', async () => {
  let enabled = false;
  const readStatus = vi.fn(async () => {
    enabled = false;
    return { connections: [] };
  });
  const app = new Hono().route(
    '/api/integrations/status',
    createIntegrationStatusRoutes({
      readStatus,
      mayRead: () => true,
      githubAuthenticationEnabled: () => enabled,
    }),
  );
  const path = '/api/integrations/status?include=github-authentication';
  const off = await app.request(path);
  expect(off.status).toBe(404);
  expect(await off.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'repository-auth-details',
  });
  expect(readStatus).not.toHaveBeenCalled();
  enabled = true;
  const disabledDuringRead = await app.request(path);
  expect(disabledDuringRead.status).toBe(404);
  expect(readStatus).toHaveBeenCalledOnce();
  expect((await app.request('/api/integrations/status')).status).toBe(200);
  const deniedRead = vi.fn(async () => ({ connections: [] }));
  const denied = new Hono().route(
    '/api/integrations/status',
    createIntegrationStatusRoutes({
      readStatus: deniedRead,
      mayRead: () => false,
      githubAuthenticationEnabled: () => true,
    }),
  );
  expect((await denied.request(path)).status).toBe(403);
  expect(deniedRead).not.toHaveBeenCalled();
});

test.each([false, true])(
  'a gh that predates token refresh is re-asked without --no-refresh, metadata %s',
  async (metadata) => {
    const exec = vi.fn<typeof execGitContextCommand>(async (_command, args) => {
      if (args.includes('--no-refresh'))
        throw Object.assign(new Error('Command failed'), {
          code: 1,
          killed: false,
          stderr:
            'unknown flag: --no-refresh\n\nUsage:  gh auth status [flags]\n',
        });
      return {
        stdout: metadata
          ? JSON.stringify({
              hosts: {
                'github.com': [
                  {
                    state: 'success',
                    active: true,
                    login: 'older-gh-owner',
                    scopes: 'repo',
                    token: 'private-token',
                  },
                ],
              },
            })
          : '',
        stderr: '',
      };
    });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec,
          now: () => 1234,
          readDiscord: () => ({ state: 'unavailable', reason: 'Unavailable' }),
          readWebhook: () => ({ schemaVersion: 1 }),
        }),
      ),
    );
    const status = await read(
      app,
      `/api/integrations/status${metadata ? '?include=github-authentication' : ''}`,
    );
    const json = metadata ? ['--json', 'hosts'] : [];
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['auth', 'status', '--hostname', 'github.com', ...json, '--no-refresh'],
      ['auth', 'status', '--hostname', 'github.com', ...json],
    ]);
    expect(status.connections[0].actions[0].state).toBe('unverified');
    expect(status.connections[0].authentication).toEqual(
      metadata
        ? {
            state: 'signed-in',
            observedAt: 1234,
            account: 'older-gh-owner',
            scopes: ['repo'],
          }
        : undefined,
    );
    expect(JSON.stringify(status)).not.toContain('private-token');
  },
);

test.each([
  [
    'signed out',
    { code: 4, stderr: 'You are not logged into any GitHub hosts.' },
  ],
  ['another unknown flag', { code: 1, stderr: 'unknown flag: --json' }],
  [
    'a killed probe naming the flag',
    { code: 1, killed: true, stderr: 'unknown flag: --no-refresh' },
  ],
  [
    'the flag named only inside other output',
    { code: 1, stderr: 'error: unknown flag: --no-refresh-later' },
  ],
])(
  'any other failure with --no-refresh is reported, never retried without it: %s',
  async (_name, failure) => {
    const exec = vi.fn<typeof execGitContextCommand>(async () => {
      throw Object.assign(new Error('Command failed'), {
        killed: false,
        ...failure,
      });
    });
    const app = route(
      createIntegrationStatusReader(
        createIntegrationStatusProbes({
          exec,
          now: () => 1234,
          readDiscord: () => ({ state: 'unavailable', reason: 'Unavailable' }),
          readWebhook: () => ({ schemaVersion: 1 }),
        }),
      ),
    );
    for (const path of [
      '/api/integrations/status',
      '/api/integrations/status?include=github-authentication',
    ])
      expect((await read(app, path)).connections[0].actions[0].state).toBe(
        'failed',
      );
    expect(exec).toHaveBeenCalledTimes(2);
    for (const [, args] of exec.mock.calls)
      expect(args).toContain('--no-refresh');
  },
);
