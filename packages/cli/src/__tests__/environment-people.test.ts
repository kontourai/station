/**
 * `station environment people`: wrong arguments are refused before the local
 * operator channel opens, so nothing (not even the loopback proof) is sent.
 * Listing, keeping and revoking against a running Station's own routes are in
 * src-server/runtime/__tests__/owner-after-update-startup.test.ts.
 */

import { ownLoginWarning } from '@kontourai/station-contracts/pairing-login-copy';
import { describe, expect, test, vi } from 'vitest';
import { runEnvironmentCommand } from '../commands/environment.js';
import { runPeopleCommand } from '../commands/environment-people.js';

const run = (args: string[]) => {
  const request = vi.fn();
  const promise = runEnvironmentCommand(
    ['people', ...args, '--api-base=http://127.0.0.1:47823'],
    {
      projectHome: '/nonexistent/station-home',
      request: request as never,
      stdout: vi.fn(),
      stderr: vi.fn(),
      isInteractive: false,
    },
  );
  return { promise, request };
};

describe('station environment people', () => {
  test.each([
    [['list', 'extra']],
    [['keep']],
    [['keep', 'token-id', '--waiting']],
    [['keep', 'token-id', '--force']],
    [['keep', '--waiting']],
    [['keep', '--waiting', '--force']],
    [['revoke']],
    [['revoke', 'token-id', '--json']],
    [['list', '--force']],
    [['forget', 'token-id']],
  ])('refuses %j before opening the operator channel', async (args) => {
    const { promise, request } = run(args);
    await expect(promise).rejects.toThrow(/station environment people/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('what the list and the answers say', () => {
  const NOW = Date.UTC(2026, 11, 27);
  const token = (over: Record<string, unknown>) => ({
    id: 'tok-1',
    name: 'Backup',
    ownerPrincipalId: 'human:local:operator',
    scope: 'orchestration:read',
    effectiveScope: 'orchestration:read',
    createdAt: NOW - 86_400_000,
    expiresAt: null,
    lastUsedAt: null,
    ...over,
  });
  const owner = (tokens: unknown[]) => ({
    principalId: 'human:local:operator',
    displayName: 'This Station’s owner',
    stationOwner: true,
    group: 'admin',
    assigned: true,
    devices: [],
    tokens,
    canHoldTokens: true,
  });
  const people = async (
    list: unknown[],
    args: string[],
    answer: (path: string) => unknown = () => ({}),
  ) => {
    const printed: string[] = [];
    await runPeopleCommand(
      args,
      {},
      {
        write: (line) => printed.push(line),
        isInteractive: true,
        confirm: async () => true,
        now: () => NOW,
        openChannel: async () => async (path: string) =>
          path === '/api/pairing/people' ? { people: list } : answer(path),
      },
    );
    return printed.join('\n');
  };

  test('a token whose device ended opens nothing, and keeping it says so', async () => {
    const ended = token({ effectiveScope: '' });
    expect(await people([owner([ended])], [])).toContain(
      'opens nothing any more',
    );
    await expect(people([owner([ended])], ['keep', 'tok-1'])).rejects.toThrow(
      '“Backup” of This Station’s owner opens nothing any more, and keeping it can’t change that. Make a new token instead.',
    );
  });

  test('a past date is “expired”', async () => {
    expect(
      await people([owner([token({ expiresAt: NOW - 1 })])], []),
    ).toContain('expired 2026-12-26');
  });

  test('an empty list says only what it lists', async () => {
    expect(await people([], [])).toBe(
      'No other people and no access tokens are listed. For devices, run: station environment access devices',
    );
  });

  test('keeping a token first prints its line from the list', async () => {
    const waiting = token({
      effectiveScope: '',
      waiting: 'maker-not-recorded',
    });
    const said = await people([owner([waiting])], ['keep', 'tok-1']);
    const list = await people([owner([waiting])], []);
    const line = list.split('\n').find((entry) => entry.includes('Backup'));
    expect(line).toBeDefined();
    // Its line, then the answer: what it may do and when it was made and used.
    expect(said.split('\n')[0]).toBe(line);
  });

  test('a token gone meanwhile, and tokens that can’t change', async () => {
    const waiting = token({
      effectiveScope: '',
      waiting: 'maker-not-recorded',
    });
    const refuse = (code: string, status: number) => () => {
      throw Object.assign(new Error(`HTTP ${status}`), { code, status });
    };
    await expect(
      people([owner([waiting])], ['keep', 'tok-1'], refuse('not_found', 404)),
    ).rejects.toThrow(
      'That token no longer waits or no longer exists. See the list with: station environment people',
    );
    await expect(
      people(
        [owner([waiting])],
        ['keep', 'tok-1'],
        refuse('tokens_unavailable', 503),
      ),
    ).rejects.toThrow('Tokens can’t be changed on this Station right now.');
  });
});

describe('answering “Is <sign-in> you?” from the terminal', () => {
  const LOGIN = 'phone@example.test';
  const run = async (
    args: string[],
    person: { atTerminal?: boolean; types?: string } = {},
    flags: Record<string, string | boolean> = {},
  ) => {
    const printed: string[] = [];
    const posted: unknown[] = [];
    const asked: string[] = [];
    const result = runPeopleCommand(args, flags, {
      write: (line) => printed.push(line),
      isInteractive: person.atTerminal === true,
      readLine: async (question) => {
        asked.push(question);
        return person.types ?? '';
      },
      openChannel: async () => async (path: string, init?: RequestInit) => {
        if (path === '/api/pairing/devices')
          return {
            loginAnswers: [{ login: LOGIN, decision: 'open', ownLogin: false }],
            devices: [
              {
                id: 'd1',
                name: 'iPhone',
                revokedAt: null,
                login: { login: LOGIN },
              },
            ],
          };
        if (path === '/api/pairing/people')
          return {
            people: [
              { principalId: `human:tailscale-serve:${LOGIN}`, tokens: [{}] },
            ],
          };
        posted.push({ path, body: JSON.parse(String(init?.body)) });
        return {};
      },
    });
    return { result, printed, posted, asked };
  };

  test('the list names each sign-in and what hangs on it', async () => {
    const { result, printed } = await run(['sign-ins']);
    await result;
    expect(printed.join('\n')).toContain(`${LOGIN}  not answered`);
    expect(printed.join('\n')).toContain('devices: iPhone; 1 access token.');
  });

  test('without a terminal it refuses and names the browser way; nothing is sent', async () => {
    const { result, posted } = await run(['mine', LOGIN]);
    await expect(result).rejects.toThrow(
      /needs a terminal\. .*“station open”, then Manage Station › Devices with access/,
    );
    expect(posted).toEqual([]);
  });

  test('the owner types the sign-in’s name; a wrong name or none changes nothing', async () => {
    const wrong = await run(['mine', LOGIN], {
      atTerminal: true,
      types: 'phone',
    });
    await expect(wrong.result).rejects.toThrow(
      `That isn’t “${LOGIN}”. Nothing was changed.`,
    );
    expect(wrong.posted).toEqual([]);
    const none = await run(['mine', LOGIN], { atTerminal: true, types: '' });
    await none.result;
    expect(none.printed.at(-1)).toBe('Cancelled. Nothing was changed.');
    expect(none.posted).toEqual([]);
  });

  test('“mine” says what follows and answers through the page’s address', async () => {
    const { result, printed, posted, asked } = await run(['mine', LOGIN], {
      atTerminal: true,
      types: LOGIN.toUpperCase(),
    });
    await result;
    expect(printed.join('\n')).toContain(
      `everything under it then acts as you, the Station owner, and can run commands on this computer.`,
    );
    expect(asked).toEqual([
      `Type “${LOGIN}” to say it’s yours (Enter to cancel): `,
    ]);
    expect(posted).toEqual([
      {
        path: '/api/pairing/logins/owner',
        body: { login: LOGIN, decision: 'mine' },
      },
    ]);
  });

  test('“not-mine” answers “Somebody else’s” and says it can change later', async () => {
    const { result, printed, posted } = await run(['not-mine', LOGIN], {
      atTerminal: true,
      types: LOGIN,
    });
    await result;
    expect(printed.join('\n')).toContain('You can change this answer later.');
    expect(posted).toEqual([
      {
        path: '/api/pairing/logins/owner',
        body: { login: LOGIN, decision: 'keep' },
      },
    ]);
  });

  test('there is no --force', async () => {
    const { result, posted } = await run(
      ['mine', LOGIN],
      { atTerminal: true, types: LOGIN },
      { force: true },
    );
    await expect(result).rejects.toThrow(/Usage/);
    expect(posted).toEqual([]);
  });
});

describe('“not-mine” for this computer’s own sign-in', () => {
  test('says what the page says, so a typo here doesn’t shut the owner’s phones out unsaid', async () => {
    const LOGIN = 'owner@example.test';
    const printed: string[] = [];
    await runPeopleCommand(
      ['not-mine', LOGIN],
      {},
      {
        write: (line) => printed.push(line),
        isInteractive: true,
        readLine: async () => LOGIN,
        openChannel: async () => async (path: string) =>
          path === '/api/pairing/devices'
            ? {
                loginAnswers: [
                  { login: LOGIN, decision: 'open', ownLogin: true },
                ],
                devices: [],
              }
            : path === '/api/pairing/people'
              ? { people: [] }
              : {},
      },
    );
    expect(printed).toContain(ownLoginWarning(LOGIN));
  });
});
