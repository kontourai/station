import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildStationProofMessage,
  PUBLIC_STATION_PROOF_PATH,
  STATION_PROOF_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { publishActiveLocalStation } from '@kontourai/station-shared/active-local-station';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  type EnvironmentSecurityServiceFactory,
  type EnvironmentSecurityServiceLike,
  type EnvironmentSecuritySnapshot,
  runEnvironmentCommand,
} from '../commands/environment.js';
import { DEFAULT_SERVER_PORT } from '../commands/helpers.js';
import {
  getProfileCredentialStore,
  setProfileCredentialStore,
} from '../commands/profile-credentials.js';
import { upsertProfile } from '../commands/profile-store.js';
import { holdStationHome } from './helpers/hold-station-home.js';

/**
 * Pre-existing at HEAD (c4229f43f), unrelated to station#4515: the loopback
 * fallback's default port moved from a flat 3141 to per-channel ports (this
 * process's `DEFAULT_SERVER_PORT` resolves to the STABLE channel's 18141)
 * without these four hardcoded literals being updated, so they were already
 * red before this change. Fixed forward here rather than left red, since the
 * new profile-addressed tests below share this file and its default-port
 * fallback.
 */
const DEFAULT_LOOPBACK_API_BASE = `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;

type OperatorJsonRequest = NonNullable<
  Parameters<typeof runEnvironmentCommand>[1]['request']
>;

const INITIAL = {
  schemaVersion: 1 as const,
  environmentId: '11111111-1111-4111-8111-111111111111',
  credential: 'initial-secret-that-must-not-leak',
};
const ROTATED = {
  ...INITIAL,
  credential: 'rotated-secret-only-for-explicit-stdout',
};
const RESET = {
  schemaVersion: 1 as const,
  environmentId: '22222222-2222-4222-8222-222222222222',
  credential: 'reset-secret-that-must-not-leak',
};

function makeService(): EnvironmentSecurityServiceLike {
  return {
    initialize: vi.fn().mockResolvedValue(INITIAL),
    readExistingRecord: vi.fn().mockResolvedValue(INITIAL),
    rotateCredential: vi.fn().mockResolvedValue(ROTATED),
    resetEnvironment: vi.fn().mockResolvedValue(RESET),
  };
}

function proofResponse(init?: RequestInit): Record<string, unknown> {
  const body = JSON.parse(String(init?.body)) as {
    protocolVersion: number;
    nonce: string;
  };
  return {
    protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
    environmentId: INITIAL.environmentId,
    nonce: body.nonce,
    signature: createHmac(
      'sha256',
      Buffer.from(INITIAL.credential, 'base64url'),
    )
      .update(buildStationProofMessage(INITIAL.environmentId, body.nonce))
      .digest('base64url'),
  };
}

function makeAccessApi(
  requests: unknown[],
  updated?: unknown,
): ReturnType<typeof vi.fn<OperatorJsonRequest>> {
  return vi
    .fn<OperatorJsonRequest>()
    .mockImplementation(
      async (_apiBase: string, path: string, init?: RequestInit) => {
        if (path === '/.well-known/station/v1') {
          return { environmentId: INITIAL.environmentId };
        }
        if (path === PUBLIC_STATION_PROOF_PATH) return proofResponse(init);
        if (path === '/api/pairing/requests') return { requests };
        if (updated !== undefined) return updated;
        throw new Error(`Unexpected test request: ${path}`);
      },
    );
}

describe('environment CLI commands', () => {
  const stdout = vi.fn();
  const stderr = vi.fn();

  beforeEach(() => {
    stdout.mockReset();
    stderr.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('shows stable non-secret environment metadata from the resolved Station home', async () => {
    const service = makeService();
    const createService = vi.fn(() => service);

    await runEnvironmentCommand(['show'], {
      createService,
      projectHome: '/tmp/resolved-station-home',
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(createService).toHaveBeenCalledWith('/tmp/resolved-station-home');
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify({
        schemaVersion: 1,
        environmentId: INITIAL.environmentId,
        credential: 'configured',
      }),
    );
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(INITIAL.credential);
    expect(stderr).not.toHaveBeenCalled();
  });

  test.each([[['show']], [['credential', 'show']]])(
    'environment %j only reads: a Station that never started gets no identity from it',
    async (args) => {
      const service = makeService();
      vi.mocked(service.readExistingRecord).mockRejectedValue(
        new Error('missing'),
      );

      await expect(
        runEnvironmentCommand(args, {
          createService: () => service,
          projectHome: '/tmp/station-home-that-never-started',
          stdout,
          stderr,
          isInteractive: false,
        }),
      ).rejects.toThrow('gets one when it first starts');
      expect(service.initialize).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
    },
  );

  describe('while a Station is starting on this home', () => {
    const makeTempDir = trackTempDirs();
    const children: Awaited<ReturnType<typeof holdStationHome>>[] = [];
    afterEach(() => {
      for (const child of children.splice(0)) child.kill('SIGKILL');
    });
    /** A home whose lock a process holds, as the supervisor of a start does. */
    const starting = async () => {
      const home = join(makeTempDir('station-starting-'), 'home');
      mkdirSync(join(home, 'security'), { recursive: true });
      const child = await holdStationHome(home);
      children.push(child);
      return { home, child };
    };
    /** A service that can read once Station has written its identity. */
    const readsOnce = (home: string) => {
      const service = makeService();
      vi.mocked(service.readExistingRecord).mockImplementation(async () => {
        if (!existsSync(join(home, 'security', 'environment.json')))
          throw new Error('missing');
        return INITIAL;
      });
      return service;
    };
    const show = (home: string, service: EnvironmentSecurityServiceLike) =>
      runEnvironmentCommand(['credential', 'show'], {
        createService: () => service,
        projectHome: home,
        stdout,
        stderr,
        isInteractive: false,
      });

    test('waits for one that is late, says so once, and then answers', async () => {
      const { home } = await starting();
      const service = readsOnce(home);
      setTimeout(
        () => writeFileSync(join(home, 'security', 'environment.json'), '{}'),
        1_800,
      );
      await show(home, service);
      expect(stderr.mock.calls).toEqual([['Waiting for Station to start…']]);
      expect(stdout.mock.calls).toEqual([[INITIAL.credential]]);
      expect(service.initialize).not.toHaveBeenCalled();
    });

    test('a start that died costs no wait', async () => {
      const { home, child } = await starting();
      child.kill('SIGKILL');
      await once(child, 'exit');
      const before = Date.now();
      await expect(show(home, readsOnce(home))).rejects.toThrow(
        'gets one when it first starts',
      );
      expect(Date.now() - before).toBeLessThan(5_000);
      expect(stderr).not.toHaveBeenCalled();
    });

    test('gives up after 90 seconds with the reason, not with "start it"', async () => {
      const { home } = await starting();
      const now = vi.spyOn(Date, 'now');
      const start = Date.now();
      let reads = 0;
      now.mockImplementation(() => start + (reads++ > 3 ? 91_000 : 0));
      await expect(show(home, readsOnce(home))).rejects.toThrow(
        /is starting, but after 90 seconds .* `station doctor`/,
      );
      now.mockRestore();
    });
  });

  test('names the given address and the folder when that folder has no identity', async () => {
    const service = makeService();
    vi.mocked(service.readExistingRecord).mockRejectedValue(
      new Error('missing'),
    );
    const request = vi.fn();

    // A Station may well run there, with another data folder.
    const listed = runEnvironmentCommand(
      ['access', 'list', '--api-base=http://127.0.0.1:18141'],
      {
        createService: () => service,
        projectHome: '/tmp/another-station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    );
    await expect(listed).rejects.toThrow(
      /to http:\/\/127\.0\.0\.1:18141 .*\/tmp\/another-station-home has none.*STATION_HOME=<folder>/,
    );
    await expect(listed).rejects.not.toThrow('Start it, then run this again');
    expect(service.initialize).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('reveals the credential only for the explicit credential show command', async () => {
    await runEnvironmentCommand(['credential', 'show'], {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(stdout).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith(INITIAL.credential);
    expect(stderr).not.toHaveBeenCalled();
  });

  test.each([
    ['credential rotation', ['credential', 'rotate']],
    ['environment reset', ['reset']],
  ])('requires --force for non-interactive %s', async (_label, args) => {
    const service = makeService();

    await expect(
      runEnvironmentCommand(args, {
        createService: () => service,
        projectHome: '/tmp/station-home',
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/--force/);

    expect(service.rotateCredential).not.toHaveBeenCalled();
    expect(service.resetEnvironment).not.toHaveBeenCalled();
    expect(JSON.stringify(stderr.mock.calls)).not.toContain(INITIAL.credential);
  });

  test('rotates after --force and prints only the replacement credential', async () => {
    const service = makeService();

    await runEnvironmentCommand(['credential', 'rotate', '--force'], {
      createService: () => service,
      projectHome: '/tmp/station-home',
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(service.rotateCredential).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith(ROTATED.credential);
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(INITIAL.credential);
    expect(stderr).not.toHaveBeenCalled();
  });

  test('reset confirms interactively and never prints either credential', async () => {
    const service = makeService();
    const confirm = vi.fn().mockResolvedValue(true);

    await runEnvironmentCommand(['reset'], {
      createService: () => service,
      projectHome: '/tmp/station-home',
      stdout,
      stderr,
      isInteractive: true,
      confirm,
    });

    expect(confirm).toHaveBeenCalledOnce();
    expect(service.resetEnvironment).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify({
        schemaVersion: 1,
        environmentId: RESET.environmentId,
        credential: 'rotated',
      }),
    );
    const allOutput = JSON.stringify([stdout.mock.calls, stderr.mock.calls]);
    expect(allOutput).not.toContain(INITIAL.credential);
    expect(allOutput).not.toContain(RESET.credential);
  });

  test('cancels an interactive destructive command without mutation', async () => {
    const service = makeService();

    await runEnvironmentCommand(['credential', 'rotate'], {
      createService: () => service,
      projectHome: '/tmp/station-home',
      stdout,
      stderr,
      isInteractive: true,
      confirm: vi.fn().mockResolvedValue(false),
    });

    expect(service.rotateCredential).not.toHaveBeenCalled();
    expect(stdout).toHaveBeenCalledWith('Cancelled.');
  });

  test('lists local access requests with an internally loaded operator credential', async () => {
    const request = makeAccessApi([]);

    await runEnvironmentCommand(['access', 'list'], {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      request,
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(request).toHaveBeenCalledWith(
      DEFAULT_LOOPBACK_API_BASE,
      '/api/pairing/requests',
      expect.objectContaining({
        headers: { Authorization: `Bearer ${INITIAL.credential}` },
      }),
    );
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify({ requests: [] }, null, 2),
    );
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(INITIAL.credential);
  });

  test('lists access requests leading with device name and requester identity', async () => {
    const request = makeAccessApi([
      {
        requestId: 'request-tailnet-list',
        offerId: 'offer-tailnet-list',
        deviceName: 'Casey phone',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'casey@example.test',
          displayName: 'Casey',
        },
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      },
    ]);

    await runEnvironmentCommand(['access', 'list'], {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      request,
      stdout,
      stderr,
      isInteractive: false,
    });

    const printed = JSON.parse(stdout.mock.calls[0]?.[0] as string) as {
      requests: Array<Record<string, unknown>>;
    };
    const entry = printed.requests[0]!;
    expect(Object.keys(entry).slice(0, 2)).toEqual([
      'deviceName',
      'requestedBy',
    ]);
    expect(entry).toMatchObject({
      deviceName: 'Casey phone',
      requestedBy: 'Casey',
      requestId: 'request-tailnet-list',
      offerId: 'offer-tailnet-list',
    });
  });

  test('approves using the offerId that access list printed, not just the requestId', async () => {
    const pending = {
      requestId: 'request-by-offer',
      offerId: 'offer-by-offer',
      deviceName: 'Phone via offer id',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const request = makeAccessApi([pending], {
      ...pending,
      status: 'confirmed',
    });

    await runEnvironmentCommand(
      ['access', 'approve', 'offer-by-offer', '--number=731 904', '--force'],
      {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    );

    expect(request).toHaveBeenLastCalledWith(
      DEFAULT_LOOPBACK_API_BASE,
      '/api/pairing/requests/request-by-offer/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ matchNumber: '731904' }),
      }),
    );
  });

  test('lists what each request asks for, and approve --scope keeps only part of it', async () => {
    const pending = {
      requestId: 'request-scoped',
      offerId: 'offer-scoped',
      deviceName: 'Casey phone',
      scope:
        'orchestration:read orchestration:operate terminal:operate approval:full-access',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const deps = () => ({
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      stdout,
      stderr,
      isInteractive: false,
    });

    const listing = makeAccessApi([pending]);
    await runEnvironmentCommand(['access', 'list'], {
      ...deps(),
      request: listing,
    });
    expect(
      JSON.parse(stdout.mock.calls.at(-1)?.[0] as string).requests[0],
    ).toMatchObject({
      asksFor: [
        'orchestration:read',
        'orchestration:operate',
        'terminal:operate',
        'approval:full-access',
      ],
    });

    const request = makeAccessApi([pending], {
      ...pending,
      scope: 'orchestration:read orchestration:operate terminal:operate',
      status: 'confirmed',
    });
    await runEnvironmentCommand(
      [
        'access',
        'approve',
        'request-scoped',
        '--scope=terminal:operate,orchestration:read,orchestration:operate',
        '--number=731904',
        '--force',
      ],
      { ...deps(), request },
    );
    expect(request).toHaveBeenLastCalledWith(
      DEFAULT_LOOPBACK_API_BASE,
      '/api/pairing/requests/request-scoped/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          scope: 'orchestration:read orchestration:operate terminal:operate',
          matchNumber: '731904',
        }),
      }),
    );

    // Without --scope the elevated grant is left out, said, and sent in full,
    // because an older Station grants a bodyless approval everything.
    const plain = makeAccessApi([pending], { ...pending, status: 'confirmed' });
    await runEnvironmentCommand(
      ['access', 'approve', 'request-scoped', '--number=731904', '--force'],
      { ...deps(), request: plain },
    );
    const plainConfirm = plain.mock.calls.find(([, path]) =>
      String(path).endsWith('/confirm'),
    )!;
    expect(plainConfirm[2]).toHaveProperty(
      'body',
      JSON.stringify({
        scope: 'orchestration:read orchestration:operate terminal:operate',
        matchNumber: '731904',
      }),
    );
    expect(stdout).toHaveBeenCalledWith(
      'Left out unless you name them with --scope: Skip approval prompts.',
    );

    // It only narrows: a scope the device did not ask for is refused before
    // anything is sent.
    const refused = makeAccessApi([pending]);
    await expect(
      runEnvironmentCommand(
        [
          'access',
          'approve',
          'request-scoped',
          '--scope=coding:exec',
          '--number=731904',
          '--force',
        ],
        { ...deps(), request: refused },
      ),
    ).rejects.toThrow(/"coding:exec" is not something this request asks for/);
    expect(
      refused.mock.calls.some(([, path]) => String(path).endsWith('/confirm')),
    ).toBe(false);
  });

  test.each([
    { mode: 'without force', flags: [] },
    { mode: 'with force', flags: ['--force'] },
  ])(
    'approving without --number refuses on non-interactive stdin $mode',
    async ({ flags }) => {
      const request = makeAccessApi([
        {
          requestId: 'request-needs-number',
          deviceName: 'Kitchen tablet',
          source: 'same-origin',
          createdAt: 10,
          expiresAt: 20,
          status: 'pending',
        },
      ]);
      await expect(
        runEnvironmentCommand(['access', 'approve', ...flags], {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        }),
      ).rejects.toThrow(/Approving needs the number/);
      expect(
        request.mock.calls.some(([, path]) =>
          String(path).endsWith('/confirm'),
        ),
      ).toBe(false);
    },
  );

  test('uses a fixed message for a pairing-approval transport failure', async () => {
    const pending = {
      requestId: 'request-approval-failed',
      deviceName: 'Pixel 10 Pro XL',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/.well-known/station/v1')) {
          return new Response(
            JSON.stringify({
              environmentId: INITIAL.environmentId,
            }),
          );
        }
        if (url.endsWith(PUBLIC_STATION_PROOF_PATH)) {
          return new Response(JSON.stringify(proofResponse(init)));
        }
        if (url.endsWith('/api/pairing/requests')) {
          return new Response(JSON.stringify({ requests: [pending] }));
        }
        if (
          url.endsWith('/api/pairing/requests/request-approval-failed/confirm')
        ) {
          return new Response(
            JSON.stringify({
              error:
                'Cannot read private member #state from an object whose class did not declare it',
            }),
            { status: 500 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      runEnvironmentCommand(
        [
          'access',
          'approve',
          'request-approval-failed',
          '--number=731904',
          '--force',
        ],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(
      'The Station could not approve this access request. Check its status before trying again.',
    );
    expect(
      JSON.stringify([stdout.mock.calls, stderr.mock.calls]),
    ).not.toContain(INITIAL.credential);
  });

  test.each([
    ['mine', false],
    ['theirs', true],
    ['--my-device', false],
    ['--bind-person', true],
    ['', undefined],
  ] as const)(
    'an open verified login needs an explicit answer (%s)',
    async (answer, bindVerifiedIdentity) => {
      const pending = {
        requestId: 'open',
        deviceName: 'Phone',
        source: 'tailnet',
        deviceOwner: 'ask',
        requester: { provider: 'tailscale-serve', login: 'casey@example.test' },
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      };
      const request = makeAccessApi([pending], {
        ...pending,
        status: 'confirmed',
        personBindingApproved: bindVerifiedIdentity,
      });
      const readNumber = vi.fn(async () => answer);
      const flag = answer.startsWith('--');
      const operation = runEnvironmentCommand(
        [
          'access',
          'approve',
          '--number=731904',
          '--force',
          ...(flag ? [answer] : []),
        ],
        {
          projectHome: '/tmp/station-home',
          createService: () => makeService(),
          request,
          stdout,
          stderr,
          isInteractive: !!answer && !flag,
          readNumber,
        },
      );
      if (!answer) {
        await expect(operation).rejects.toThrow(/--my-device.*--bind-person/);
        // Only list the pending request. Neither approval nor denial may consume it.
        expect(
          request.mock.calls
            .filter(([, path]) => path.startsWith('/api/pairing/requests'))
            .map(([, path, init]) => [init?.method ?? 'GET', path]),
        ).toEqual([['GET', '/api/pairing/requests']]);
        return;
      }
      await operation;
      if (!flag) {
        expect(readNumber).toHaveBeenCalledTimes(1);
        expect(readNumber).toHaveBeenCalledWith(
          expect.stringContaining('Is this phone yours, or somebody else’s?'),
        );
        expect(readNumber).toHaveBeenCalledWith(
          expect.stringContaining('casey@example.test'),
        );
      } else expect(readNumber).not.toHaveBeenCalled();
      expect(JSON.parse(String(request.mock.calls.at(-1)?.[2]?.body))).toEqual({
        matchNumber: '731904',
        bindVerifiedIdentity,
      });
    },
  );

  test('interactively approves the only pending local request without printing a credential', async () => {
    const pending = {
      requestId: 'request-tailnet',
      deviceName: 'Casey phone',
      source: 'tailnet' as const,
      requester: {
        provider: 'tailscale-serve' as const,
        login: 'casey@example.test',
        displayName: 'Casey',
      },
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const request = makeAccessApi([pending], {
      ...pending,
      status: 'confirmed',
    });
    const readNumber = vi
      .fn()
      .mockResolvedValueOnce('1234')
      .mockResolvedValueOnce('731 904');
    const confirm = vi.fn();

    await runEnvironmentCommand(['access', 'approve'], {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      request,
      stdout,
      stderr,
      isInteractive: true,
      confirm,
      readNumber,
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(readNumber).toHaveBeenCalledTimes(2);
    expect(readNumber.mock.calls[0]?.[0]).toMatch(/Type the number.*Casey/);
    expect(stdout).toHaveBeenCalledWith(
      'That isn’t six digits. Nothing was sent.',
    );
    expect(request).toHaveBeenLastCalledWith(
      DEFAULT_LOOPBACK_API_BASE,
      '/api/pairing/requests/request-tailnet/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ matchNumber: '731904' }),
      }),
    );
    const allOutput = JSON.stringify([stdout.mock.calls, stderr.mock.calls]);
    expect(allOutput).toContain('Approved');
    expect(allOutput).not.toMatch(/731 ?904/);
    expect(allOutput).not.toContain(INITIAL.credential);
  });

  const ownerNotice =
    'This device will be yours. It acts as you, the Station owner, with the access you approve here.';
  test.each(['approve', 'deny'])(
    'explains owner access only when approving a supplied number (%s)',
    async (action) => {
      const request = makeAccessApi([
        {
          requestId: 'request-tablet',
          deviceName: 'Tablet',
          source: 'pairing-code',
          deviceOwner: 'operator',
          createdAt: 10,
          expiresAt: 20,
          status: 'pending',
        },
      ]);
      const confirm = vi.fn().mockResolvedValue(false);
      const flags = action === 'approve' ? ['--number=731904'] : [];
      await runEnvironmentCommand(['access', action, ...flags], {
        createService: () => makeService(),
        projectHome: 'test-station',
        request,
        stdout,
        stderr,
        isInteractive: true,
        confirm,
      });
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining(
          action === 'approve'
            ? `${ownerNotice} Approve device access`
            : 'Deny device access',
        ),
      );
      if (action === 'deny')
        expect(confirm).not.toHaveBeenCalledWith(
          expect.stringContaining(ownerNotice),
        );
    },
  );

  test('says that your own device with a terminal needs neither elevated grant', async () => {
    const request = makeAccessApi([
      {
        requestId: 'request-own',
        deviceName: 'Tablet',
        source: 'same-origin',
        deviceOwner: 'operator',
        ownDeviceActsAsOwner: true,
        scope:
          'orchestration:read orchestration:operate terminal:operate coding:exec',
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      },
    ]);
    await runEnvironmentCommand(
      ['access', 'approve', 'request-own', '--number=731904'],
      {
        createService: () => makeService(),
        projectHome: 'test-station',
        request,
        stdout,
        stderr,
        isInteractive: true,
        confirm: vi.fn().mockResolvedValue(false),
      },
    );
    expect(stdout).toHaveBeenCalledWith(
      expect.stringContaining('As your own device it can do everything'),
    );
    expect(stdout).not.toHaveBeenCalledWith(
      expect.stringContaining('Left out unless'),
    );
  });

  test('Enter cancels interactive approval and five digits in a flag are refused', async () => {
    const request = makeAccessApi([
      {
        requestId: 'request-phone',
        deviceName: 'Phone',
        source: 'same-origin',
        deviceOwner: 'operator',
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      },
    ]);
    const deps = {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      request,
      stdout,
      stderr,
    };
    const readNumber = vi.fn().mockResolvedValue('');
    await runEnvironmentCommand(['access', 'approve', 'request-phone'], {
      ...deps,
      readNumber,
      isInteractive: true,
    });
    expect(stdout).toHaveBeenCalledWith(ownerNotice);
    expect(readNumber).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith('Cancelled. Nothing was changed.');
    expect(
      request.mock.calls.some(([, path]) => String(path).endsWith('/confirm')),
    ).toBe(false);
    request.mockClear();
    await expect(
      runEnvironmentCommand(
        ['access', 'approve', 'request-phone', '--number=12345', '--force'],
        { ...deps, isInteractive: false },
      ),
    ).rejects.toThrow(/--number takes the six digits/);
    expect(request).not.toHaveBeenCalled();
  });

  test('an explicitly selected request already missing from the list uses the shared decision copy', async () => {
    const request = makeAccessApi([]);
    await expect(
      runEnvironmentCommand(
        ['access', 'approve', 'decided-request', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
        },
      ),
    ).rejects.toThrow(
      'That request has already been decided or has expired. Nothing was changed.',
    );
    expect(
      request.mock.calls.some(([, path]) => String(path).endsWith('/confirm')),
    ).toBe(false);
  });

  test.each([
    {
      status: 409,
      code: 'match_number_mismatch',
      copy: 'Number didn’t match. The request from “Phone” was turned down. If it’s your device, ask for access again on it. It will show a new number.',
    },
    {
      status: 410,
      code: 'offer_unavailable',
      copy: 'That request has already been decided or has expired. Nothing was changed.',
    },
  ])(
    'approval uses fixed copy for $code and conceals the typed digits',
    async ({ status, code, copy }) => {
      const station = makeAccessApi([
        {
          requestId: 'request-phone',
          deviceName: 'Phone',
          source: 'same-origin',
          createdAt: 10,
          expiresAt: 20,
          status: 'pending',
        },
      ]);
      const request = vi.fn<OperatorJsonRequest>(async (...args) => {
        if (String(args[1]).endsWith('/confirm'))
          throw Object.assign(new Error('731904'), { status, code });
        return station(...args);
      });
      await expect(
        runEnvironmentCommand(
          ['access', 'approve', 'request-phone', '--number=731904', '--force'],
          {
            createService: () => makeService(),
            projectHome: '/tmp/station-home',
            request,
            stdout,
            stderr,
            isInteractive: false,
          },
        ),
      ).rejects.toThrow(copy);
      expect(
        JSON.stringify([stdout.mock.calls, stderr.mock.calls]),
      ).not.toContain('731904');
    },
  );

  test('requires explicit force for non-interactive SSH approval', async () => {
    const request = makeAccessApi([
      {
        requestId: 'request-phone',
        deviceName: 'Phone',
        source: 'same-origin',
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      },
    ]);

    await expect(
      runEnvironmentCommand(['access', 'approve', '--number=731904'], {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/requires --force/);

    expect(request).toHaveBeenCalledTimes(3);
  });

  test('requires an explicit ID when several requests are waiting, even with --latest', async () => {
    const older = {
      requestId: 'request-older',
      deviceName: 'Older phone',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 30,
      status: 'pending' as const,
    };
    const newer = {
      ...older,
      requestId: 'request-newer',
      deviceName: 'Newer phone',
      createdAt: 20,
    };
    const request = makeAccessApi([older, newer], {
      ...newer,
      status: 'confirmed',
    });

    for (const flags of [[], ['--latest']]) {
      await expect(
        runEnvironmentCommand(
          ['access', 'approve', '--number=731904', '--force', ...flags],
          {
            createService: () => makeService(),
            projectHome: '/tmp/station-home',
            request,
            stdout,
            stderr,
            isInteractive: false,
          },
        ),
      ).rejects.toThrow(/explicit|waiting|Name one by its ID/);
    }
    expect(
      request.mock.calls.some(([, path]) => String(path).endsWith('/confirm')),
    ).toBe(false);
  });

  test.each([true, false])(
    'explicit person binding requires a server acknowledgment (%s)',
    async (acknowledged) => {
      const pending = {
        requestId: 'person-request',
        deviceName: 'Collaborator phone',
        source: 'tailnet' as const,
        requester: {
          provider: 'tailscale-serve' as const,
          login: 'collaborator@example.test',
        },
        createdAt: 10,
        expiresAt: 30,
        status: 'pending' as const,
      };
      const request = makeAccessApi([pending], {
        ...pending,
        status: 'confirmed',
        ...(acknowledged ? { personBindingApproved: true } : {}),
      });
      const operation = runEnvironmentCommand(
        ['access', 'approve', '--bind-person', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      );
      if (acknowledged) await expect(operation).resolves.toBeUndefined();
      else
        await expect(operation).rejects.toThrow(
          'did not confirm person binding',
        );
      expect(request).toHaveBeenLastCalledWith(
        DEFAULT_LOOPBACK_API_BASE,
        '/api/pairing/requests/person-request/confirm',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            bindVerifiedIdentity: true,
            matchNumber: '731904',
          }),
        }),
      );
    },
  );

  test('explicit account binding uses only the server candidate and requires matching acknowledgment', async () => {
    const pending = {
      requestId: 'account-request',
      deviceName: 'Collaborator phone',
      source: 'pairing-code' as const,
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'account-123',
        displayName: 'Collaborator Account',
      },
      createdAt: 10,
      expiresAt: 30,
      status: 'pending' as const,
    };
    const request = makeAccessApi([pending], {
      ...pending,
      status: 'confirmed',
      principalBinding: {
        kind: 'account',
        issuer: pending.accountCandidate.issuer,
        subject: pending.accountCandidate.subject,
        displayName: pending.accountCandidate.displayName,
        approvedAt: 20,
        approvalId: 'approval-1',
        approvedBy: 'operator-1',
      },
    });
    await runEnvironmentCommand(
      ['access', 'approve', '--bind-account', '--number=731904', '--force'],
      {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    );
    expect(request).toHaveBeenLastCalledWith(
      DEFAULT_LOOPBACK_API_BASE,
      '/api/pairing/requests/account-request/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: '731904',
        }),
      }),
    );
  });

  const personalDeviceExplanation =
    "Once Sam signs out there, it acts as you, the Station owner, with the access you approve here. That can include running commands on Station's computer.";
  test.each([
    [
      '--bind-account',
      'pairing-code',
      'They use Station as themselves, in the Projects they’re added to.',
    ],
    ['--personal-device', 'pairing-code', personalDeviceExplanation],
    [
      '--personal-device',
      'tailnet',
      `${personalDeviceExplanation} Station may also ask you whose sam\\u202e@example.test is.`,
    ],
  ] as const)(
    'explains whose device it will be before confirming %s over %s',
    async (flag, source, explanation) => {
      const request = makeAccessApi([
        {
          requestId: 'account-request',
          deviceName: 'Tablet',
          source,
          requester:
            source === 'tailnet'
              ? {
                  provider: 'tailscale-serve',
                  login: 'sam\u202e@example.test',
                  displayName: 'Sam Taylor',
                }
              : undefined,
          accountCandidate: {
            issuer: 'https://accounts.example.test',
            subject: 'account-123',
            displayName: 'Sam',
          },
          createdAt: 10,
          expiresAt: 30,
          status: 'pending',
        },
      ]);
      const confirm = vi.fn().mockResolvedValue(false);
      await runEnvironmentCommand(
        ['access', 'approve', flag, '--number=731904'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: true,
          confirm,
        },
      );
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining(`${explanation} Approve device access`),
      );
      expect(confirm).not.toHaveBeenCalledWith(
        expect.stringContaining(ownerNotice),
      );
      expect(
        request.mock.calls.some(([, path]) =>
          String(path).includes('/confirm'),
        ),
      ).toBe(false);
    },
  );

  test('account candidates require an explicit Personal Device choice before unbound approval', async () => {
    const pending = {
      requestId: 'personal-account-request',
      deviceName: 'Personal tablet',
      source: 'pairing-code' as const,
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'account-123',
        displayName: 'Collaborator Account',
      },
      createdAt: 10,
      expiresAt: 30,
      status: 'pending' as const,
    };
    const withoutMode = makeAccessApi([pending], {
      ...pending,
      status: 'confirmed',
    });
    await expect(
      runEnvironmentCommand(
        ['access', 'approve', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: withoutMode,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(
      'Choose --bind-account for their account, or --personal-device only for your own device. It acts as you, the Station owner, once they sign out.',
    );
    expect(
      withoutMode.mock.calls.filter(([, path]) =>
        String(path).includes('/confirm'),
      ),
    ).toHaveLength(0);

    // An invitation that requires the account offers only that choice.
    const invitation = { ...pending, requireAccountBinding: true };
    const invitationApi = makeAccessApi([invitation], {
      ...invitation,
      status: 'confirmed',
    });
    let refusal: unknown;
    try {
      await runEnvironmentCommand(
        ['access', 'approve', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: invitationApi,
          stdout,
          stderr,
          isInteractive: false,
        },
      );
    } catch (cause) {
      refusal = cause;
    }
    expect((refusal as Error | undefined)?.message).toBe(
      'Choose --bind-account for their account.',
    );
    expect(
      invitationApi.mock.calls.filter(([, path]) =>
        String(path).includes('/confirm'),
      ),
    ).toHaveLength(0);

    const explicitPersonal = makeAccessApi([pending], {
      ...pending,
      status: 'confirmed',
    });
    await runEnvironmentCommand(
      ['access', 'approve', '--personal-device', '--number=731904', '--force'],
      {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request: explicitPersonal,
        stdout,
        stderr,
        isInteractive: false,
      },
    );
    const confirmation = explicitPersonal.mock.calls.at(-1);
    expect(confirmation?.[0]).toBe(DEFAULT_LOOPBACK_API_BASE);
    expect(confirmation?.[1]).toBe(
      '/api/pairing/requests/personal-account-request/confirm',
    );
    expect(confirmation?.[2]).toEqual(
      expect.objectContaining({ method: 'POST' }),
    );
    expect(confirmation?.[2]?.body).toBe(
      JSON.stringify({ matchNumber: '731904' }),
    );
  });

  test('account binding refuses missing candidates, conflicting modes, and mismatched acknowledgments without fallback', async () => {
    const base = {
      requestId: 'account-request',
      deviceName: 'Collaborator phone',
      source: 'tailnet' as const,
      requester: {
        provider: 'tailscale-serve' as const,
        login: 'collaborator@example.test',
      },
      createdAt: 10,
      expiresAt: 30,
      status: 'pending' as const,
    };
    const noCandidate = makeAccessApi([base]);
    await expect(
      runEnvironmentCommand(
        ['access', 'approve', '--bind-account', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: noCandidate,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow('server-verified account candidate');
    expect(
      noCandidate.mock.calls.filter(([, path]) =>
        String(path).includes('/confirm'),
      ),
    ).toHaveLength(0);

    for (const accountCandidate of [null, 'operator-input']) {
      const malformed = makeAccessApi([
        { ...base, accountCandidate: accountCandidate as never },
      ]);
      await expect(
        runEnvironmentCommand(['access', 'list'], {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: malformed,
          stdout,
          stderr,
          isInteractive: false,
        }),
      ).rejects.toThrow('invalid device access request');
    }

    const conflicting = makeAccessApi([base]);
    await expect(
      runEnvironmentCommand(
        [
          'access',
          'approve',
          '--bind-person',
          '--bind-account',
          '--number=731904',
          '--force',
        ],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: conflicting,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow('use only one');
    expect(conflicting).not.toHaveBeenCalled();

    const accountCandidate = {
      issuer: 'https://accounts.example.test',
      subject: 'account-123',
      displayName: 'Collaborator Account',
    };
    for (const flags of [[], ['--bind-account']]) {
      const dual = makeAccessApi([{ ...base, accountCandidate }]);
      await expect(
        runEnvironmentCommand(
          ['access', 'approve', ...flags, '--number=731904', '--force'],
          {
            createService: () => makeService(),
            projectHome: '/tmp/station-home',
            request: dual,
            stdout,
            stderr,
            isInteractive: false,
          },
        ),
      ).rejects.toThrow(
        'Choose --bind-person for their verified Tailscale sign-in, or --personal-device only for your own device. To use Collaborator Account’s account instead, ask them to open the invitation without Tailscale.',
      );
      expect(
        dual.mock.calls.some(([, path]) => path.endsWith('/confirm')),
      ).toBe(false);
    }
    const mismatched = makeAccessApi(
      [{ ...base, accountCandidate, requireAccountBinding: true }],
      {
        ...base,
        accountCandidate,
        status: 'confirmed',
        principalBinding: {
          kind: 'account',
          issuer: accountCandidate.issuer,
          subject: 'different-account',
          displayName: accountCandidate.displayName,
        },
      },
    );
    await expect(
      runEnvironmentCommand(
        ['access', 'approve', '--bind-account', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request: mismatched,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow('did not confirm account binding');
    expect(
      mismatched.mock.calls.filter(([, path]) =>
        String(path).includes('/confirm'),
      ),
    ).toHaveLength(1);
  });

  test('refuses to load or send the local credential to a non-loopback API base', async () => {
    const createService = vi.fn(() => makeService());
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(
        ['access', 'list', '--api-base=https://station.example.test'],
        {
          createService,
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(/loopback/);

    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('binds local authorization to the matching public environment identity', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ environmentId: 'different-environment' });

    await expect(
      runEnvironmentCommand(['access', 'list'], {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/does not match/);

    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[2]).toBeUndefined();
  });

  test('sends no authorization when the loopback proof is invalid', async () => {
    const calls: Array<[string, string, RequestInit | undefined]> = [];
    const request = async <T>(
      apiBase: string,
      path: string,
      init?: RequestInit,
    ): Promise<T> => {
      calls.push([apiBase, path, init]);
      if (path === '/.well-known/station/v1') {
        return { environmentId: INITIAL.environmentId } as T;
      }
      if (path === PUBLIC_STATION_PROOF_PATH) {
        return {
          protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
          environmentId: INITIAL.environmentId,
          nonce: 'wrong-nonce',
          signature: 'x'.repeat(43),
        } as T;
      }
      throw new Error('Authorization should not be attempted');
    };

    await expect(
      runEnvironmentCommand(['access', 'list'], {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/No credential was sent/);

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(JSON.stringify(call[2] ?? {})).not.toContain('Authorization');
      expect(JSON.stringify(call[2] ?? {})).not.toContain(INITIAL.credential);
    }
  });

  test('rejects an ambiguous --latest timestamp tie before approval', async () => {
    const requests = ['request-a', 'request-b'].map((requestId) => ({
      requestId,
      deviceName: requestId,
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    }));
    const request = makeAccessApi(requests);

    await expect(
      runEnvironmentCommand(
        ['access', 'approve', '--latest', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(/can’t choose/);

    expect(request).toHaveBeenCalledTimes(3);
  });

  test('escapes terminal format controls in access-list output', async () => {
    const request = makeAccessApi([
      {
        requestId: 'request-bidi',
        deviceName: 'Phone\u202egpj.exe',
        source: 'same-origin',
        createdAt: 10,
        expiresAt: 20,
        status: 'pending',
      },
    ]);

    await runEnvironmentCommand(['access', 'list'], {
      createService: () => makeService(),
      projectHome: '/tmp/station-home',
      request,
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(stdout.mock.calls[0]?.[0]).toContain('Phone\\u202egpj.exe');
    expect(stdout.mock.calls[0]?.[0]).not.toContain('\u202e');
  });

  test('rejects a mismatched mutation result instead of printing success', async () => {
    const pending = {
      requestId: 'request-selected',
      deviceName: 'Selected phone',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const request = makeAccessApi([pending], {
      ...pending,
      requestId: 'request-other',
      status: 'confirmed',
    });

    await expect(
      runEnvironmentCommand(
        ['access', 'approve', 'request-selected', '--number=731904', '--force'],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(/mismatched/);

    expect(stdout).not.toHaveBeenCalled();
  });

  test('uses the pairing routes bare-JSON contract over a real loopback server', async () => {
    const pending = {
      requestId: 'request-live',
      deviceName: 'Live browser',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const observedAuthorization: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/.well-known/station/v1') {
        response.end(JSON.stringify({ environmentId: INITIAL.environmentId }));
        return;
      }
      if (request.url === PUBLIC_STATION_PROOF_PATH) {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          const value = JSON.parse(body) as { nonce: string };
          response.end(
            JSON.stringify({
              protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
              environmentId: INITIAL.environmentId,
              nonce: value.nonce,
              signature: createHmac(
                'sha256',
                Buffer.from(INITIAL.credential, 'base64url'),
              )
                .update(
                  buildStationProofMessage(INITIAL.environmentId, value.nonce),
                )
                .digest('base64url'),
            }),
          );
        });
        return;
      }
      observedAuthorization.push(request.headers.authorization);
      if (request.url === '/api/pairing/requests') {
        response.end(JSON.stringify({ requests: [pending] }));
        return;
      }
      if (
        request.method === 'POST' &&
        request.url === '/api/pairing/requests/request-live/confirm'
      ) {
        response.end(JSON.stringify({ ...pending, status: 'confirmed' }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not_found' }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No test port');

    try {
      await runEnvironmentCommand(
        [
          'access',
          'approve',
          'request-live',
          '--number=731904',
          '--force',
          `--api-base=http://127.0.0.1:${address.port}`,
        ],
        {
          createService: () => makeService(),
          projectHome: '/tmp/station-home',
          stdout,
          stderr,
          isInteractive: false,
        },
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }

    expect(observedAuthorization).toEqual([
      `Bearer ${INITIAL.credential}`,
      `Bearer ${INITIAL.credential}`,
    ]);
    expect(stdout.mock.calls[0]?.[0]).toContain('Approved');
    expect(stdout.mock.calls[0]?.[0]).not.toContain(INITIAL.credential);
  });

  test.each([
    [[]],
    [['unknown']],
    [['credential']],
    [['credential', 'unknown']],
    [['show', '--force']],
    [['access']],
    [['access', 'unknown']],
  ])('rejects unsupported syntax: %j', async (args: string[]) => {
    await expect(
      runEnvironmentCommand(args, {
        createService: () => makeService(),
        projectHome: '/tmp/station-home',
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/Usage:/);
  });

  describe('environment peers (station#1123 slice 2)', () => {
    function makePeerStore() {
      const summary = {
        environmentId: 'environment-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      };
      return {
        list: vi.fn(() => [summary]),
        upsert: vi.fn(async () => summary),
        remove: vi.fn(async () => true),
      };
    }

    test('lists peers via the injected local store, never over the network', async () => {
      const store = makePeerStore();
      const createPeerCredentialStore = vi.fn(() => store);

      await runEnvironmentCommand(['peers', 'list'], {
        createPeerCredentialStore,
        projectHome: '/tmp/resolved-station-home',
        stdout,
        stderr,
        isInteractive: false,
      });

      expect(createPeerCredentialStore).toHaveBeenCalledWith(
        '/tmp/resolved-station-home',
      );
      expect(store.list).toHaveBeenCalled();
      expect(stdout).toHaveBeenCalledWith(
        JSON.stringify({ peers: store.list() }),
      );
    });

    test('provisions a peer credential with the exact provided fields', async () => {
      const store = makePeerStore();

      await runEnvironmentCommand(
        [
          'peers',
          'add',
          '--environment-id',
          'environment-peer-b',
          '--api-base',
          'https://box-b.example.test',
          '--credential',
          'peer-bearer-credential-0123456789abcdef',
          '--scope',
          'orchestration:read orchestration:operate',
          '--label',
          'box-b',
        ],
        {
          createPeerCredentialStore: () => store,
          projectHome: '/tmp/resolved-station-home',
          stdout,
          stderr,
          isInteractive: false,
        },
      );

      expect(store.upsert).toHaveBeenCalledWith({
        environmentId: 'environment-peer-b',
        apiBase: 'https://box-b.example.test',
        credential: 'peer-bearer-credential-0123456789abcdef',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
      });
    });

    test('removes a peer credential by environmentId', async () => {
      const store = makePeerStore();

      await runEnvironmentCommand(['peers', 'remove', 'environment-peer-b'], {
        createPeerCredentialStore: () => store,
        projectHome: '/tmp/resolved-station-home',
        stdout,
        stderr,
        isInteractive: false,
      });

      expect(store.remove).toHaveBeenCalledWith('environment-peer-b');
      expect(stdout).toHaveBeenCalledWith(JSON.stringify({ removed: true }));
    });

    test('requires the repository launcher when no store factory is injected', async () => {
      await expect(
        runEnvironmentCommand(['peers', 'list'], {
          projectHome: '/tmp/resolved-station-home',
          stdout,
          stderr,
          isInteractive: false,
        }),
      ).rejects.toThrow(/repository launcher/);
    });

    test('rejects an add missing a required flag', async () => {
      const store = makePeerStore();
      await expect(
        runEnvironmentCommand(
          ['peers', 'add', '--environment-id', 'environment-peer-b'],
          {
            createPeerCredentialStore: () => store,
            projectHome: '/tmp/resolved-station-home',
            stdout,
            stderr,
            isInteractive: false,
          },
        ),
      ).rejects.toThrow();
    });

    describe('SSH-precedence warning (review fix, PR #1178)', () => {
      function makeSshProfileStore(environmentIds: Array<string | null>) {
        return {
          initialize: vi.fn(async () => {}),
          list: vi.fn(() =>
            environmentIds.map((environmentId) => ({ environmentId })),
          ),
        };
      }

      test('warns, but still provisions, when the environmentId already has a saved SSH profile', async () => {
        const store = makePeerStore();
        const sshStore = makeSshProfileStore(['environment-peer-b']);

        await runEnvironmentCommand(
          [
            'peers',
            'add',
            '--environment-id',
            'environment-peer-b',
            '--api-base',
            'https://box-b.example.test',
            '--credential',
            'peer-bearer-credential-0123456789abcdef',
            '--scope',
            'orchestration:read orchestration:operate',
          ],
          {
            createPeerCredentialStore: () => store,
            createSshEnvironmentProfileStore: () => sshStore,
            projectHome: '/tmp/resolved-station-home',
            stdout,
            stderr,
            isInteractive: false,
          },
        );

        expect(sshStore.initialize).toHaveBeenCalled();
        expect(stderr).toHaveBeenCalledWith(
          expect.stringContaining(
            "environment 'environment-peer-b' already has a saved SSH profile",
          ),
        );
        // Still provisions — this is a warning, not a refusal.
        expect(store.upsert).toHaveBeenCalled();
      });

      test('does not warn when no SSH profile matches the environmentId', async () => {
        const store = makePeerStore();
        const sshStore = makeSshProfileStore(['some-other-environment', null]);

        await runEnvironmentCommand(
          [
            'peers',
            'add',
            '--environment-id',
            'environment-peer-b',
            '--api-base',
            'https://box-b.example.test',
            '--credential',
            'peer-bearer-credential-0123456789abcdef',
            '--scope',
            'orchestration:read orchestration:operate',
          ],
          {
            createPeerCredentialStore: () => store,
            createSshEnvironmentProfileStore: () => sshStore,
            projectHome: '/tmp/resolved-station-home',
            stdout,
            stderr,
            isInteractive: false,
          },
        );

        expect(stderr).not.toHaveBeenCalled();
        expect(store.upsert).toHaveBeenCalled();
      });

      test('skips the check (never throws) when no SSH-store factory is injected', async () => {
        const store = makePeerStore();

        await runEnvironmentCommand(
          [
            'peers',
            'add',
            '--environment-id',
            'environment-peer-b',
            '--api-base',
            'https://box-b.example.test',
            '--credential',
            'peer-bearer-credential-0123456789abcdef',
            '--scope',
            'orchestration:read orchestration:operate',
          ],
          {
            createPeerCredentialStore: () => store,
            projectHome: '/tmp/resolved-station-home',
            stdout,
            stderr,
            isInteractive: false,
          },
        );

        expect(stderr).not.toHaveBeenCalled();
        expect(store.upsert).toHaveBeenCalled();
      });

      test('is best-effort: an SSH-side lookup failure never blocks provisioning', async () => {
        const store = makePeerStore();
        const sshStore = {
          initialize: vi.fn(async () => {
            throw new Error('ssh.json is corrupt');
          }),
          list: vi.fn(() => []),
        };

        await runEnvironmentCommand(
          [
            'peers',
            'add',
            '--environment-id',
            'environment-peer-b',
            '--api-base',
            'https://box-b.example.test',
            '--credential',
            'peer-bearer-credential-0123456789abcdef',
            '--scope',
            'orchestration:read orchestration:operate',
          ],
          {
            createPeerCredentialStore: () => store,
            createSshEnvironmentProfileStore: () => sshStore,
            projectHome: '/tmp/resolved-station-home',
            stdout,
            stderr,
            isInteractive: false,
          },
        );

        expect(stderr).not.toHaveBeenCalled();
        expect(store.upsert).toHaveBeenCalled();
      });
    });
  });
});

describe('environment-security verbs honor saved Stations (station#4515)', () => {
  const stdout = vi.fn();
  const stderr = vi.fn();
  let stationRoot: string;
  let previousRoot: string | undefined;
  let previousHome: string | undefined;

  // station#4515 review H1: what actually grants trust for a profile-
  // addressed target is `localService.baseDir` selecting WHICH home the
  // security service reads — not the profile's own recorded `environmentId`.
  // A fake whose identity is the SAME regardless of the home it's asked
  // about (like `makeService()` above) cannot prove that; these tests use a
  // home-aware fake so an accept can only happen when the code actually
  // resolved and read the CORRECT home.
  const DEFAULT_HOME = '/tmp/default-cli-home';
  const NIGHTLY_HOME = '/tmp/nightly-station-home';
  const NIGHTLY_API_BASE = 'http://127.0.0.1:38141';
  const DEFAULT_HOME_IDENTITY = {
    schemaVersion: 1 as const,
    environmentId: 'default-home-environment',
    credential: 'default-home-credential-must-not-leak',
  };
  const NIGHTLY_HOME_IDENTITY = {
    schemaVersion: 1 as const,
    environmentId: 'nightly-home-environment',
    credential: 'nightly-home-credential-must-not-leak',
  };

  function makeHomeAwareService(
    identitiesByHome: Record<string, EnvironmentSecuritySnapshot>,
  ): EnvironmentSecurityServiceFactory {
    return (projectHome: string) => {
      const identity = identitiesByHome[projectHome];
      if (!identity) {
        throw new Error(
          `Test bug: no fake identity registered for home ${projectHome}`,
        );
      }
      return {
        initialize: vi.fn().mockResolvedValue(identity),
        readExistingRecord: vi.fn().mockResolvedValue(identity),
        rotateCredential: vi.fn(),
        resetEnvironment: vi.fn(),
      };
    };
  }

  /**
   * Like the module-level `makeAccessApi`, but the handshake identity and
   * proof signature are parameterized on a real server identity instead of
   * hardcoded to `INITIAL` — required once a home-aware fake can resolve to
   * an identity other than `INITIAL`.
   */
  function makeServerAccessApi(
    serverIdentity: EnvironmentSecuritySnapshot,
    requests: unknown[],
    updated?: unknown,
  ): ReturnType<typeof vi.fn<OperatorJsonRequest>> {
    return vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(
        async (_apiBase: string, path: string, init?: RequestInit) => {
          if (path === '/.well-known/station/v1') {
            return { environmentId: serverIdentity.environmentId };
          }
          if (path === PUBLIC_STATION_PROOF_PATH) {
            const body = JSON.parse(String(init?.body)) as {
              protocolVersion: number;
              nonce: string;
            };
            return {
              protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
              environmentId: serverIdentity.environmentId,
              nonce: body.nonce,
              signature: createHmac(
                'sha256',
                Buffer.from(serverIdentity.credential, 'base64url'),
              )
                .update(
                  buildStationProofMessage(
                    serverIdentity.environmentId,
                    body.nonce,
                  ),
                )
                .digest('base64url'),
            };
          }
          if (path === '/api/pairing/requests') return { requests };
          if (updated !== undefined) return updated;
          throw new Error(`Unexpected test request: ${path}`);
        },
      );
  }

  beforeEach(() => {
    stationRoot = mkdtempSync(join(tmpdir(), 'station-security-verbs-'));
    previousRoot = process.env.STATION_ROOT;
    previousHome = process.env.STATION_HOME;
    process.env.STATION_ROOT = stationRoot;
    process.env.STATION_HOME = stationRoot;
    stdout.mockReset();
    stderr.mockReset();
  });

  afterEach(() => {
    if (previousRoot === undefined) delete process.env.STATION_ROOT;
    else process.env.STATION_ROOT = previousRoot;
    if (previousHome === undefined) delete process.env.STATION_HOME;
    else process.env.STATION_HOME = previousHome;
    rmSync(stationRoot, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  test.each(['https://station.example.test', 'http://127.0.0.1:3241'])(
    'a paired scope command uses only its saved device credential at %s',
    async (endpoint) => {
      const previousStore = getProfileCredentialStore();
      const credential = 'explicitly-promoted-device-credential';
      const createService = vi.fn(() => makeService());
      const calls: { url: string; init?: RequestInit }[] = [];
      setProfileCredentialStore({
        get: () => credential,
        set: () => {},
        delete: () => {},
        status: () => 'available',
      });
      upsertProfile({
        name: 'paired-admin',
        endpoint,
        credentialRef: { kind: 'station-bearer', id: 'paired-admin' },
      });
      const device = {
        id: 'aaaa1111',
        name: 'Phone',
        scope: 'orchestration:read',
        revokedAt: null,
      };
      const fetcher = vi.fn(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          calls.push({ url: String(input), init });
          if (new URL(String(input)).pathname === '/api/pairing/devices')
            return Response.json({ devices: [device] });
          return Response.json({
            ...device,
            scope: 'orchestration:read approval:full-access',
          });
        },
      );
      vi.stubGlobal('fetch', fetcher);
      try {
        await runEnvironmentCommand(
          [
            'access',
            'scope',
            'aaaa1111',
            '--add=approval:full-access',
            '--station=paired-admin',
          ],
          { createService, projectHome: stationRoot, stdout },
        );
        expect(createService).not.toHaveBeenCalled();
        expect(calls.map((call) => call.url)).toEqual([
          `${endpoint}/api/pairing/devices`,
          `${endpoint}/api/pairing/devices/aaaa1111/scope`,
        ]);
        for (const call of calls) {
          expect(new Headers(call.init?.headers).get('Authorization')).toBe(
            `Bearer ${credential}`,
          );
          expect(call.init?.redirect).toBe('error');
        }
        expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
          scope: ['orchestration:read', 'approval:full-access'],
          expectedScope: 'orchestration:read',
        });
        expect(JSON.stringify(stdout.mock.calls)).not.toContain(credential);
        expect(JSON.stringify(calls)).not.toContain(INITIAL.credential);
      } finally {
        setProfileCredentialStore(previousStore);
        setClientCredentialResolver(undefined);
      }
    },
  );

  test.each([
    ['insufficient_scope', 'explicit access:devices grant'],
    ['account_bound_device_route_forbidden', 'even with access:devices'],
  ])(
    'a paired administration refusal explains %s without reading a local home',
    async (code, remedy) => {
      const previousStore = getProfileCredentialStore();
      const createService = vi.fn(() => makeService());
      setProfileCredentialStore({
        get: () => 'unpromoted-device',
        set: () => {},
        delete: () => {},
        status: () => 'available',
      });
      upsertProfile({
        name: 'paired-limited',
        endpoint: 'https://station.example.test',
        credentialRef: { kind: 'station-bearer', id: 'paired-limited' },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ error: { code } }, { status: 403 })),
      );
      try {
        await expect(
          runEnvironmentCommand(
            ['access', 'devices', '--station=paired-limited'],
            { createService, projectHome: stationRoot, stdout },
          ),
        ).rejects.toThrow(remedy);
        expect(createService).not.toHaveBeenCalled();
      } finally {
        setProfileCredentialStore(previousStore);
        setClientCredentialResolver(undefined);
      }
    },
  );

  test('accepts --station=<name> for a profile with a recorded localService.baseDir whose home identity matches the loopback listener', async () => {
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const createService = vi.fn(
      makeHomeAwareService({
        [DEFAULT_HOME]: DEFAULT_HOME_IDENTITY,
        [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY,
      }),
    );
    const request = makeServerAccessApi(NIGHTLY_HOME_IDENTITY, []);

    await runEnvironmentCommand(['access', 'list', '--station=nightly-local'], {
      createService,
      // Deliberately the WRONG/default home. If the fix regressed to
      // reading this instead of the profile's `localService.baseDir`, the
      // home-aware fake would report `DEFAULT_HOME_IDENTITY` here — a
      // different environmentId than the loopback listener advertises —
      // and this call would reject instead of succeeding.
      projectHome: DEFAULT_HOME,
      request,
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(createService).toHaveBeenCalledWith(NIGHTLY_HOME);
    expect(request).toHaveBeenCalledWith(
      NIGHTLY_API_BASE,
      '/api/pairing/requests',
      expect.objectContaining({
        headers: {
          Authorization: `Bearer ${NIGHTLY_HOME_IDENTITY.credential}`,
        },
      }),
    );
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify({ requests: [] }, null, 2),
    );
  });

  test.each([
    {
      action: 'list',
      args: ['access', 'list', '--station=nightly-local'],
      requests: [],
      updated: undefined,
    },
    {
      action: 'approve',
      args: [
        'access',
        'approve',
        'request-nightly',
        '--number=731904',
        '--force',
        '--station=nightly-local',
      ],
      requests: [
        {
          requestId: 'request-nightly',
          deviceName: 'Nightly device',
          source: 'same-origin',
          createdAt: 1,
          expiresAt: 2,
          status: 'pending',
        },
      ],
      updated: {
        requestId: 'request-nightly',
        deviceName: 'Nightly device',
        source: 'same-origin',
        createdAt: 1,
        expiresAt: 2,
        status: 'confirmed',
      },
    },
    {
      action: 'deny',
      args: [
        'access',
        'deny',
        'request-nightly',
        '--force',
        '--station=nightly-local',
      ],
      requests: [
        {
          requestId: 'request-nightly',
          deviceName: 'Nightly device',
          source: 'same-origin',
          createdAt: 1,
          expiresAt: 2,
          status: 'pending',
        },
      ],
      updated: {
        requestId: 'request-nightly',
        deviceName: 'Nightly device',
        source: 'same-origin',
        createdAt: 1,
        expiresAt: 2,
        status: 'denied',
      },
    },
  ])(
    'uses only readExistingRecord for a saved local Station access $action',
    async ({ args, requests, updated }) => {
      upsertProfile({
        name: 'nightly-local',
        endpoint: NIGHTLY_API_BASE,
        environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
        setupSource: 'local',
        configurationState: 'configured',
        localService: {
          instanceId: 'nightly-instance',
          baseDir: NIGHTLY_HOME,
          serverPort: 38141,
          uiPort: 38142,
        },
      });
      const service: EnvironmentSecurityServiceLike = {
        initialize: vi.fn().mockResolvedValue(DEFAULT_HOME_IDENTITY),
        readExistingRecord: vi.fn().mockResolvedValue(NIGHTLY_HOME_IDENTITY),
        rotateCredential: vi.fn(),
        resetEnvironment: vi.fn(),
      };
      const createService = vi.fn(() => service);

      await runEnvironmentCommand(args, {
        createService,
        projectHome: DEFAULT_HOME,
        request: makeServerAccessApi(NIGHTLY_HOME_IDENTITY, requests, updated),
        stdout,
        stderr,
        isInteractive: false,
      });

      expect(createService).toHaveBeenCalledWith(NIGHTLY_HOME);
      expect(service.readExistingRecord).toHaveBeenCalledOnce();
      expect(service.initialize).not.toHaveBeenCalled();
    },
  );

  test('keeps a saved-home read refusal terminal-safe, value-bearing, and before the network', async () => {
    const unsafeHome = `/tmp/nightly-\u202e${'x'.repeat(600)}`;
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: unsafeHome,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const readFailure = new Error('record missing');
    const service: EnvironmentSecurityServiceLike = {
      initialize: vi.fn(),
      readExistingRecord: vi.fn().mockRejectedValue(readFailure),
      rotateCredential: vi.fn(),
      resetEnvironment: vi.fn(),
    };
    const request = vi.fn<OperatorJsonRequest>();

    const error = await runEnvironmentCommand(
      ['access', 'list', '--station=nightly-local'],
      {
        createService: vi.fn(() => service),
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    ).then(
      () => undefined,
      (thrown: Error) => thrown,
    );

    expect(error?.cause).toBe(readFailure);
    expect(error?.message).toContain(
      'Saved Station "nightly-local" recorded home',
    );
    expect(error?.message).toContain(
      'Re-run `station setup local` or fix this saved Station.',
    );
    expect(error?.message).toContain('\\u202e');
    expect(error?.message).not.toContain('\u202e');
    expect(error?.message.length).toBeLessThan(800);
    expect(service.initialize).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('rejects malformed access syntax before service or network effects', async () => {
    const createService = vi.fn(() => makeService());
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(['access', 'list', '--force'], {
        createService,
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow('Usage:');

    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('refuses --station when the saved Station records no local home, before ever touching the network, naming a working remedy by value', async () => {
    upsertProfile({
      name: 'nightly-paired',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      // Paired (or added via `stations add`), not installed by
      // `station setup local` — deliberately no `localService`.
      setupSource: 'paired',
      configurationState: 'configured',
    });
    const createService = vi.fn(
      makeHomeAwareService({ [DEFAULT_HOME]: DEFAULT_HOME_IDENTITY }),
    );
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(['access', 'list', '--station=nightly-paired'], {
        createService,
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(
      'Station "nightly-paired" has no recorded local home. It was saved by pairing ' +
        '(or `stations add`), not `station setup local`, so this saved Station does not ' +
        'record the home directory environment-security commands need in order to read ' +
        "that Station's own operator credential from disk. Set STATION_HOME to that " +
        "Station's home directory, then run: station environment access list " +
        `--api-base=${NIGHTLY_API_BASE}.`,
    );

    // Refused before ever reading a (wrong) local credential or reaching
    // the network — the shape gate is the first thing checked.
    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('refuses --station approve with no recorded local home, naming the interactive-vs-scripted remedy by value', async () => {
    upsertProfile({
      name: 'nightly-paired',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'paired',
      configurationState: 'configured',
    });
    // Registered so this test can prove the gate fires BEFORE any home is
    // read, not merely that some later step also happened to fail: the
    // default home here resolves to a valid identity, so if the shape gate
    // were bypassed this call would proceed past it (station#4515 review
    // fault-injection: this distinguished the gate from the shared mismatch
    // message, which reuses the same remedy text — a naive substring check
    // on the remedy alone did not).
    const createService = vi.fn(
      makeHomeAwareService({ [DEFAULT_HOME]: DEFAULT_HOME_IDENTITY }),
    );
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(['access', 'approve', '--station=nightly-paired'], {
        createService,
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(
      'Station "nightly-paired" has no recorded local home. It was saved by pairing ' +
        `(or \`stations add\`), not \`station setup local\`, so this saved Station does not ` +
        `record the home directory environment-security commands need in order to read ` +
        `that Station's own operator credential from disk. Set STATION_HOME to that ` +
        `Station's home directory, then run: station environment access approve ` +
        `--api-base=${NIGHTLY_API_BASE} <request-id>. It asks for the number the device shows.`,
    );
    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('refuses when the profile record matches what the listener advertises but the resolved home has since moved on (station#4515 review NEW-1)', async () => {
    // The coarse identity check must compare the handshake against the
    // RESOLVED HOME's actual identity (`snapshot.environmentId`), never the
    // profile's own recorded `environmentId` — those two normally agree in
    // every other fixture here, so only a scenario where they DIVERGE can
    // discriminate the two possible comparison operands. Here the loopback
    // listener advertises exactly what the profile's (stale) record says —
    // a "port squatter" shape: something is answering with the OLD identity
    // this Station was paired under — while the resolved home has since
    // moved on to a different real current identity. Comparing against the
    // profile's record would read this as a match and proceed to send a
    // credential to whatever is on that port; comparing against the
    // resolved home's own snapshot (what this fix does) refuses it.
    // Reverting environment.ts's comparison operand to
    // `targetProfile?.environmentId ?? snapshot.environmentId` leaves every
    // OTHER test in this file green — only this fixture reds under it.
    const staleRecordedEnvironmentId =
      'stale-record-matches-listener-environment';
    const squatterIdentity = {
      schemaVersion: 1 as const,
      environmentId: staleRecordedEnvironmentId,
      credential: 'irrelevant-never-reaches-the-proof-step',
    };
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      // Matches what the listener advertises below — NOT the resolved
      // home's real current identity (`NIGHTLY_HOME_IDENTITY`).
      environmentId: staleRecordedEnvironmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const request = makeServerAccessApi(squatterIdentity, []);

    await expect(
      runEnvironmentCommand(['access', 'list', '--station=nightly-local'], {
        createService: vi.fn(
          makeHomeAwareService({ [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY }),
        ),
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(
      new RegExp(
        `"nightly-local" targets .*but the loopback listener there advertised ` +
          `environment ${staleRecordedEnvironmentId}, not the environment ` +
          `\\(${NIGHTLY_HOME_IDENTITY.environmentId}\\)`,
        's',
      ),
    );
  });

  test("enriches an identity mismatch with a stale-pairing-record note when the profile's own recorded environmentId also disagrees with its resolved home", async () => {
    const staleRecordedEnvironmentId = 'stale-pairing-record-environment';
    const rogueListenerIdentity = {
      schemaVersion: 1 as const,
      environmentId: 'rogue-listener-environment',
      credential: 'irrelevant-never-reaches-the-proof-step',
    };
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      // Deliberately NOT `NIGHTLY_HOME_IDENTITY.environmentId` — this
      // saved Station's own pairing record has drifted from what its
      // recorded home currently reports (e.g. a reset/re-provision since
      // it was paired).
      environmentId: staleRecordedEnvironmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const createService = vi.fn(
      makeHomeAwareService({ [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY }),
    );
    // The loopback listener is some OTHER Station entirely — the ordinary
    // mismatch case the stale-record note is layered onto, not caused by.
    const request = makeServerAccessApi(rogueListenerIdentity, []);

    await expect(
      runEnvironmentCommand(['access', 'list', '--station=nightly-local'], {
        createService,
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(
      new RegExp(
        `"nightly-local".*${rogueListenerIdentity.environmentId}.*${NIGHTLY_HOME_IDENTITY.environmentId}.*` +
          `${staleRecordedEnvironmentId}.*out of date.*re-pair or re-provision`,
        's',
      ),
    );
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(
      NIGHTLY_HOME_IDENTITY.credential,
    );
  });

  test('refuses an identity mismatch without the stale-record note when the profile record itself is current', async () => {
    const rogueListenerIdentity = {
      schemaVersion: 1 as const,
      environmentId: 'rogue-listener-environment',
      credential: 'irrelevant-never-reaches-the-proof-step',
    };
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      // Matches the resolved home's real identity — this saved Station's
      // own record is NOT stale; some other listener is just on that port.
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const request = makeServerAccessApi(rogueListenerIdentity, []);

    const error = await runEnvironmentCommand(
      ['access', 'list', '--station=nightly-local'],
      {
        createService: vi.fn(
          makeHomeAwareService({ [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY }),
        ),
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    ).then(
      () => undefined,
      (thrown: Error) => thrown,
    );

    expect(error?.message).toContain('"nightly-local"');
    expect(error?.message).not.toMatch(/out of date|re-pair or re-provision/);
  });

  test('sanitizes an untrusted handshake environmentId before it reaches the terminal (M2)', async () => {
    const hostileIdentity = {
      schemaVersion: 1 as const,
      // A right-to-left override plus an oversized tail — the handshake
      // response is attacker-controlled (any process on the resolved
      // loopback port can answer it), unlike `snapshot`/`targetProfile`
      // fields, which are read from owner-controlled local disk.
      environmentId: `rogue‮-listener-${'x'.repeat(300)}`,
      credential: 'irrelevant-never-reaches-the-proof-step',
    };
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
    });
    const request = makeServerAccessApi(hostileIdentity, []);

    const error = await runEnvironmentCommand(
      ['access', 'list', '--station=nightly-local'],
      {
        createService: vi.fn(
          makeHomeAwareService({ [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY }),
        ),
        projectHome: DEFAULT_HOME,
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    ).then(
      () => undefined,
      (thrown: Error) => thrown,
    );

    expect(error).toBeDefined();
    expect(error!.message).not.toContain('‮');
    expect(error!.message).toContain('\\u202e');
    // The sanitizer caps the untrusted id itself at 128 characters; bound
    // the whole message generously above the surrounding fixed prose so
    // this catches an unbounded id, not the message's own wording length.
    expect(error!.message.length).toBeLessThan(800);
  });

  test('refuses --station when the saved Station endpoint is not loopback, and never loads or sends a credential', async () => {
    upsertProfile({
      name: 'remote-station',
      endpoint: 'https://station.example.test',
      environmentId: INITIAL.environmentId,
      setupSource: 'paired',
      configurationState: 'configured',
    });
    const createService = vi.fn(() => makeService());
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(['access', 'list', '--station=remote-station'], {
        createService,
        projectHome: '/tmp/unrelated-default-home',
        request,
        stdout,
        stderr,
        isInteractive: false,
      }),
    ).rejects.toThrow(/"remote-station".*not a loopback/s);

    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  test('the non-loopback remedy for a plain (non-profile) target names the real default port, not a hardcoded literal (L7)', async () => {
    const request = vi.fn<OperatorJsonRequest>();

    await expect(
      runEnvironmentCommand(
        ['access', 'list', '--api-base=https://station.example.test'],
        {
          createService: vi.fn(() => makeService()),
          projectHome: '/tmp/unrelated-default-home',
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      ),
    ).rejects.toThrow(
      `--api-base=http://127.0.0.1:${DEFAULT_SERVER_PORT} if a remote Station is your default.`,
    );
  });

  test('approves on the running local Station when the default saved Station is remote', async () => {
    const localHome = join(stationRoot, 'homes', 'local');
    const localApiBase = 'http://127.0.0.1:43141';
    upsertProfile({
      name: 'remote-host',
      endpoint: 'https://remote-host.example.test',
      setupSource: 'paired',
      configurationState: 'configured',
      makeDefault: true,
    });
    publishActiveLocalStation(
      { apiBase: localApiBase, ownerPid: process.pid },
      localHome,
    );
    const pending = {
      requestId: 'local-browser-request',
      deviceName: 'Local browser',
      source: 'same-origin' as const,
      createdAt: 10,
      expiresAt: 20,
      status: 'pending' as const,
    };
    const request = makeServerAccessApi(INITIAL, [pending], {
      ...pending,
      status: 'confirmed',
    });

    await runEnvironmentCommand(
      ['access', 'approve', pending.requestId, '--number=731904', '--force'],
      {
        createService: () => makeService(),
        projectHome: localHome,
        request,
        stdout,
        stderr,
        isInteractive: false,
      },
    );

    expect(request.mock.calls.map(([apiBase]) => apiBase)).toEqual([
      localApiBase,
      localApiBase,
      localApiBase,
      localApiBase,
    ]);
    expect(request).toHaveBeenLastCalledWith(
      localApiBase,
      `/api/pairing/requests/${pending.requestId}/confirm`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${INITIAL.credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ matchNumber: '731904' }),
      }),
    );
    expect(stdout).toHaveBeenCalledWith(`Approved “${pending.deviceName}”.`);
  });

  test('applies the same trust derivation when a Station is addressed implicitly (default profile), not only via --station', async () => {
    upsertProfile({
      name: 'nightly-local',
      endpoint: NIGHTLY_API_BASE,
      environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
      setupSource: 'local',
      configurationState: 'configured',
      localService: {
        instanceId: 'nightly-instance',
        baseDir: NIGHTLY_HOME,
        serverPort: 38141,
        uiPort: 38142,
      },
      makeDefault: true,
    });
    const request = makeServerAccessApi(NIGHTLY_HOME_IDENTITY, []);

    await runEnvironmentCommand(['access', 'list'], {
      createService: vi.fn(
        makeHomeAwareService({
          [DEFAULT_HOME]: DEFAULT_HOME_IDENTITY,
          [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY,
        }),
      ),
      projectHome: DEFAULT_HOME,
      request,
      stdout,
      stderr,
      isInteractive: false,
    });

    expect(request).toHaveBeenCalledWith(
      NIGHTLY_API_BASE,
      '/api/pairing/requests',
      expect.anything(),
    );
  });

  describe('approve/deny name the resolved Station (station#4515 review M6)', () => {
    function pendingRequest() {
      return {
        requestId: 'request-nightly',
        deviceName: 'Nightly test device',
        source: 'same-origin' as const,
        createdAt: 10,
        expiresAt: 20,
        status: 'pending' as const,
      };
    }

    function seedNightlyLocalProfile() {
      upsertProfile({
        name: 'nightly-local',
        endpoint: NIGHTLY_API_BASE,
        environmentId: NIGHTLY_HOME_IDENTITY.environmentId,
        setupSource: 'local',
        configurationState: 'configured',
        localService: {
          instanceId: 'nightly-instance',
          baseDir: NIGHTLY_HOME,
          serverPort: 38141,
          uiPort: 38142,
        },
      });
    }

    function homeAwareCreateService() {
      return vi.fn(
        makeHomeAwareService({
          [DEFAULT_HOME]: DEFAULT_HOME_IDENTITY,
          [NIGHTLY_HOME]: NIGHTLY_HOME_IDENTITY,
        }),
      );
    }

    test('approves for the selected Station without printing the number', async () => {
      seedNightlyLocalProfile();
      const pending = pendingRequest();
      const request = makeServerAccessApi(NIGHTLY_HOME_IDENTITY, [pending], {
        ...pending,
        status: 'confirmed',
      });

      await runEnvironmentCommand(
        [
          'access',
          'approve',
          '--station=nightly-local',
          '--number=731904',
          '--force',
        ],
        {
          createService: homeAwareCreateService(),
          projectHome: DEFAULT_HOME,
          request,
          stdout,
          stderr,
          isInteractive: false,
        },
      );

      expect(request).toHaveBeenLastCalledWith(
        NIGHTLY_API_BASE,
        '/api/pairing/requests/request-nightly/confirm',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(stdout).toHaveBeenCalledWith(`Approved “${pending.deviceName}”.`);
      expect(JSON.stringify(stdout.mock.calls)).not.toContain('731904');
    });

    test('names the resolved Station in the interactive confirmation prompt', async () => {
      seedNightlyLocalProfile();
      const pending = pendingRequest();
      const request = makeServerAccessApi(NIGHTLY_HOME_IDENTITY, [pending], {
        ...pending,
        status: 'confirmed',
      });
      const readNumber = vi.fn().mockResolvedValue('731904');

      await runEnvironmentCommand(
        ['access', 'approve', '--station=nightly-local'],
        {
          createService: homeAwareCreateService(),
          projectHome: DEFAULT_HOME,
          request,
          stdout,
          stderr,
          isInteractive: true,
          readNumber,
        },
      );

      expect(stdout).toHaveBeenCalledWith(
        expect.stringContaining('on Station "nightly-local" (--station)'),
      );
    });

    test('pins the --station rerun-hint branch for a non-interactive approve without --force (L8)', async () => {
      seedNightlyLocalProfile();
      const pending = pendingRequest();
      const request = makeServerAccessApi(NIGHTLY_HOME_IDENTITY, [pending]);

      await expect(
        runEnvironmentCommand(
          ['access', 'approve', '--station=nightly-local', '--number=731904'],
          {
            createService: homeAwareCreateService(),
            projectHome: DEFAULT_HOME,
            request,
            stdout,
            stderr,
            isInteractive: false,
          },
        ),
      ).rejects.toThrow(
        `Rerun: station environment access approve ${pending.requestId} --number=<six digits> --force --station=nightly-local`,
      );
    });
  });

  describe('usage-honesty audit: every advertised flag for access list/approve/deny/request parses', () => {
    const FAMILY_LINE_PATTERN =
      /^ {2}station environment access (list|approve|deny|request)\b(.*)$/;
    // A REAL, loopback, identity-matching profile WITH a recorded
    // `localService.baseDir` — not a nonexistent name, and not a
    // baseDir-less one either. A nonexistent profile fails inside
    // `resolveApiBaseDetailed` before ever reaching a verb's own flag
    // allow-list (proven live: injecting the pre-fix rejection back into
    // `list`'s allow-list did NOT redden this audit until a real profile was
    // seeded here). A baseDir-less profile is refused by the H1 shape gate
    // before reaching that allow-list too — this profile must clear BOTH to
    // exercise the flag parser the audit is actually checking.
    const AUDIT_STATION_NAME = 'usage-audit-station';
    const AUDIT_STATION_HOME = '/tmp/usage-audit-station-home';
    const VALUE_SAMPLE: Record<string, string> = {
      'api-base': 'http://127.0.0.1:1',
      station: AUDIT_STATION_NAME,
      'device-name': 'usage-audit-device',
      timeout: '5',
      scope: 'orchestration:read',
      number: '731904',
    };

    async function liveUsageText(): Promise<string> {
      try {
        await runEnvironmentCommand(['not-a-real-verb'], {
          projectHome: '/tmp/station-home',
          stdout,
          stderr,
          isInteractive: false,
        });
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('Expected the unknown-verb invocation to reject.');
    }

    // station#4515 review NEW-5: this only checks one direction — every
    // flag the USAGE text advertises actually parses. It does NOT check the
    // reverse (every flag a verb actually accepts is advertised in USAGE);
    // that would need enumerating each verb's private `allowedFlags` set,
    // which this audit deliberately treats as opaque and drives only
    // through the USAGE text it can observe from the outside.
    test('every flag the family USAGE text advertises is recognized, not rejected to help', async () => {
      upsertProfile({
        name: AUDIT_STATION_NAME,
        endpoint: 'http://127.0.0.1:1',
        environmentId: INITIAL.environmentId,
        setupSource: 'local',
        configurationState: 'configured',
        localService: {
          instanceId: 'usage-audit-instance',
          baseDir: AUDIT_STATION_HOME,
          serverPort: 1,
          uiPort: 2,
        },
      });
      const usage = await liveUsageText();
      const cases: Array<{ verb: string; flag: string; args: string[] }> = [];

      for (const line of usage.split('\n')) {
        const match = FAMILY_LINE_PATTERN.exec(line);
        if (!match) continue;
        const verb = match[1]!;
        const flagNames = new Set(
          Array.from(line.matchAll(/--([a-z][a-z0-9-]*)/g), (m) => m[1]!),
        );
        for (const flag of flagNames) {
          const valued = line.includes(`--${flag}=`);
          const flagArg = valued
            ? `--${flag}=${VALUE_SAMPLE[flag] ?? 'sample-value'}`
            : `--${flag}`;
          const args =
            verb === 'request' && flag !== 'api-base'
              ? ['access', verb, '--api-base=http://127.0.0.1:1', flagArg]
              : ['access', verb, flagArg];
          cases.push({ verb, flag, args });
        }
      }

      // Guards the audit itself: if a future USAGE reformat stops matching
      // FAMILY_LINE_PATTERN, this fails loudly instead of silently auditing
      // nothing. New flags on these four verbs are picked up automatically;
      // a newly-added verb to the family needs a pattern update here too.
      expect(cases.map((c) => `${c.verb}:${c.flag}`).sort()).toEqual(
        [
          'list:api-base',
          'list:station',
          'approve:number',
          'approve:force',
          'approve:bind-account',
          'approve:bind-person',
          'approve:my-device',
          'approve:personal-device',
          'approve:scope',
          'approve:api-base',
          'approve:station',
          'deny:latest',
          'deny:force',
          'deny:api-base',
          'deny:station',
          'request:api-base',
          'request:station',
          'request:device-name',
          'request:timeout',
          'request:force',
        ].sort(),
      );

      for (const { verb, flag, args } of cases) {
        const request = makeAccessApi([]);
        let message: string | undefined;
        try {
          await runEnvironmentCommand(args, {
            createService: () => makeService(),
            projectHome: '/tmp/station-home',
            request,
            pairing: {
              requestAccess: vi
                .fn()
                .mockRejectedValue(new Error('usage-audit-network-stop')),
            },
            stdout: () => {},
            stderr: () => {},
            isInteractive: false,
          });
        } catch (error) {
          message = (error as Error).message;
        }
        expect(
          message,
          `${verb} ${flag} (args: ${args.join(' ')}) is advertised in USAGE but fell to the generic help text — it does not actually parse`,
        ).not.toBe(usage);
      }
    });
  });
});

test('packaged approval reads an existing home and proves the listener before authorizing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'station-packaged-approval-'));
  try {
    ensureStationHomeSchemaSync(home);
    mkdirSync(join(home, 'security'), { mode: 0o700 });
    const record = {
      schemaVersion: 1,
      environmentId: '11111111-1111-4111-8111-111111111111',
      credential: Buffer.alloc(32, 7).toString('base64url'),
    };
    writeFileSync(
      join(home, 'security', 'environment.json'),
      JSON.stringify(record),
      { mode: 0o600 },
    );
    const pending = {
      requestId: 'packaged-request',
      offerId: 'packaged-offer',
      deviceName: 'My browser',
      source: 'same-origin',
      createdAt: Date.now(),
      expiresAt: Date.now() + 300000,
      status: 'pending',
    };
    const request = vi.fn(
      async (_base: string, path: string, init?: RequestInit) => {
        if (path === '/.well-known/station/v1')
          return { environmentId: record.environmentId };
        if (path === PUBLIC_STATION_PROOF_PATH) {
          expect(new Headers(init?.headers).has('Authorization')).toBe(false);
          const { nonce } = JSON.parse(String(init?.body));
          return {
            protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
            environmentId: record.environmentId,
            nonce,
            signature: createHmac(
              'sha256',
              Buffer.from(record.credential, 'base64url'),
            )
              .update(buildStationProofMessage(record.environmentId, nonce))
              .digest('base64url'),
          };
        }
        expect(new Headers(init?.headers).get('Authorization')).toBe(
          `Bearer ${record.credential}`,
        );
        if (path === '/api/pairing/requests') return { requests: [pending] };
        if (path === '/api/pairing/requests/packaged-request/confirm')
          return { ...pending, status: 'confirmed' };
        throw new Error('unexpected route');
      },
    );
    await runEnvironmentCommand(
      [
        'access',
        'approve',
        'packaged-request',
        '--number=731904',
        '--force',
        `--api-base=${DEFAULT_LOOPBACK_API_BASE}`,
      ],
      { projectHome: home, request, stdout: vi.fn(), isInteractive: false },
    );
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
