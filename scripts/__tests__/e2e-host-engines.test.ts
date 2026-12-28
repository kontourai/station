import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { BUILTIN_ACP_ENGINES } from '../../src-server/providers/llm/builtin-acp-engines.js';
import { NATIVE_ENGINE_CANDIDATES } from '../../src-server/runtime/bootstrap/native-engine-adoption.js';
import {
  assertNoHostEngines,
  assertNoHostSignIn,
  HOST_ENGINE_PROGRAMS,
  hiddenHostEnginesEnv,
  pathWithoutHostEngines,
} from '../lib/e2e-host-engines.mjs';
import {
  portableReceiverPlaywrightEnv,
  selectAccountRunnableSpecs,
} from '../run-e2e-suite.mjs';

const makeTempDir = trackTempDirs();
const folder = () => makeTempDir('e2e-host-engines-');

describe('a browser suite cannot reach the engines on this computer', () => {
  test('every engine Station can run is hidden by name', () => {
    // A program Station manages itself lives in its home, which a suite empties.
    const commands = BUILTIN_ACP_ENGINES.map(({ command }) => command).filter(
      (command) => /^[\w-]+$/.test(command),
    );
    expect(HOST_ENGINE_PROGRAMS).toEqual(
      expect.arrayContaining([
        ...commands,
        ...NATIVE_ENGINE_CANDIDATES.map(({ cli }) => cli),
      ]),
    );
  });

  test('the PATH hides engines and keeps unrelated folders', () => {
    const bin = folder();
    for (const name of ['node', 'claude', 'kiro-cli', 'codex.cmd']) {
      writeFileSync(join(bin, name), '#!/bin/sh\n');
      chmodSync(join(bin, name), 0o755);
    }
    const plain = folder();
    mkdirSync(join(plain, 'nested'));
    const hidden = hiddenHostEnginesEnv(
      { PATH: [bin, plain, '/not/there'].join(delimiter) },
      folder(),
    );
    const [probe, ...rest] = hidden.env.PATH.split(delimiter);
    expect(readdirSync(probe)).toEqual([]);
    if (process.platform !== 'win32') {
      const shown = rest.shift()!;
      expect(readdirSync(shown)).toEqual(['node']);
      expect(existsSync(join(shown, 'node'))).toBe(true);
    }
    expect(rest).toEqual([plain]);
    // Without this Station also reads the login shell and the install folders.
    expect(hidden.env.STATION_DISABLE_LOGIN_PATH_RESOLVE).toBe('1');
  });

  test('only the portable receiver phase gets the named Muse program', () => {
    const spec = 'tests/portable-receiver-live-proof.spec.ts';
    const env = {
      STATION_TEST_MUSE_BINARY: '/fixture/muse',
      OPENAI_API_KEY: 'fixture',
    };
    expect(portableReceiverPlaywrightEnv([spec], env)).toStrictEqual({
      STATION_TEST_MUSE_BINARY: '/fixture/muse',
    });
    expect(portableReceiverPlaywrightEnv([spec], {})).toStrictEqual({
      STATION_TEST_MUSE_BINARY: undefined,
    });
    expect(
      portableReceiverPlaywrightEnv(['tests/other.spec.ts'], env),
    ).toStrictEqual({
      STATION_TEST_MUSE_BINARY: undefined,
    });
  });

  test('Windows drops mixed folders even when they also contain Node or Git', () => {
    const program = (name: string, ...others: string[]) => {
      const bin = folder();
      for (const file of [name, ...others]) writeFileSync(join(bin, file), '');
      return bin;
    };
    const engines = program('claude.exe', 'other.exe');
    const withNode = program('Codex.CMD', 'node.exe');
    const withGit = program('KIRO-CLI.exe', 'git.exe');
    const plain = program('git.exe');
    const warn = vi.fn();
    expect(
      pathWithoutHostEngines(
        [engines, withNode, `"${withGit}"`, plain].join(delimiter),
        folder(),
        { platform: 'win32', warn },
      ),
    ).toBe(plain);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toContain('Codex.CMD');
    expect(warn.mock.calls[1]?.[0]).toContain('KIRO-CLI.exe');
  });

  test('no way to a real sign-in is handed on', async () => {
    const signedIn = {
      PATH: '',
      USER: 'someone',
      LOGNAME: 'someone',
      ANTHROPIC_API_KEY: 'key',
      ANTHROPIC_AUTH_TOKEN: 'token',
      CLAUDE_CODE_OAUTH_TOKEN: 'token',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
      OPENAI_API_KEY: 'key',
    };
    const { env } = hiddenHostEnginesEnv(signedIn, folder());
    const given: Record<string, string | undefined> = env;
    // The Keychain is asked for this name.
    expect(given.USER).toBe('station-e2e');
    expect(given.LOGNAME).toBe('station-e2e');
    expect(
      Object.keys(signedIn).filter(
        (name) => /KEY|TOKEN|STORAGE/.test(name) && given[name] !== undefined,
      ),
    ).toEqual([]);
  });

  test('no suite inherits sign-ins by default', () => {
    const path = 'tests/agents-new-cli-turn.spec.ts';
    const env = { STATION_CI_ACCOUNTS: 'present', STATION_E2E_HOST_SPEC: path };
    for (const suite of [
      'smoke-live',
      'product',
      'extended',
      'pr-smoke',
      'screenshot',
    ])
      expect(
        selectAccountRunnableSpecs(suite, [path], { env, log: vi.fn() })
          .useHostEngines,
      ).toBe(false);
  });

  const answers = (...bodies: unknown[]) => {
    const fetchImpl = vi.fn();
    for (const body of bodies)
      fetchImpl.mockResolvedValueOnce(Response.json(body));
    return fetchImpl;
  };
  // As `POST /acp/registry/recheck` answers: the list, and beside it the look.
  const observed = (detected: boolean) => ({
    success: true,
    data: [],
    detection: {
      status: 'observed',
      engines: [{ name: 'Kiro CLI', detected }],
    },
  });

  test('a Station that still finds one stops the run', async () => {
    await expect(
      assertNoHostEngines('http://station', {}, answers(observed(true))),
    ).rejects.toThrow(/can see real engines on this computer \(Kiro CLI\)/);
    await expect(
      assertNoHostEngines('http://station', {}, answers(observed(false))),
    ).resolves.toBeUndefined();
  });

  test('a look that could not be made is tried again, and never passes', async () => {
    const late = {
      success: true,
      data: [],
      detection: { status: 'unobserved', reason: 'timed_out' },
    };
    await expect(
      assertNoHostEngines('http://station', {}, answers(late, observed(false))),
    ).resolves.toBeUndefined();
    await expect(
      assertNoHostEngines('http://station', {}, answers(late, late, late)),
    ).rejects.toThrow(/Could not check .*: timed_out\./);
  });

  const catalog = (auth: string, cli = 'installed') =>
    answers({
      success: true,
      data: ['claude', 'codex'].map((id) => ({
        id,
        prerequisites: [
          { id: `${id}-cli`, status: cli },
          { id: `${id}-auth`, status: auth },
        ],
      })),
    });

  test('a Station that reaches a real sign-in stops the run, and the stand-ins go again', async () => {
    const probe = folder();
    const seen: string[][] = [];
    const looking = (fetchImpl: ReturnType<typeof catalog>) =>
      vi.fn((...args: unknown[]) => {
        seen.push(readdirSync(probe).sort());
        return fetchImpl(...args);
      });
    await expect(
      assertNoHostSignIn(
        'http://station',
        {},
        probe,
        looking(catalog('installed')),
      ),
    ).rejects.toThrow(/can use a real claude sign-in on this computer/);
    await expect(
      assertNoHostSignIn(
        'http://station',
        {},
        probe,
        looking(catalog('missing')),
      ),
    ).resolves.toBeUndefined();
    expect(seen).toEqual([
      ['claude', 'codex'],
      ['claude', 'codex'],
    ]);
    expect(readdirSync(probe)).toEqual([]);
  });

  test('a look that did not see the stand-in proves nothing, so it stops the run', async () => {
    await expect(
      assertNoHostSignIn(
        'http://station',
        {},
        folder(),
        catalog('missing', 'missing'),
      ),
    ).rejects.toThrow(/did not see the stand-in/);
  });

  test('a first start that says it does not look at this computer passes', async () => {
    await expect(
      assertNoHostSignIn(
        'http://station',
        {},
        folder(),
        answers({
          success: true,
          data: ['claude', 'codex'].map((id) => ({
            id,
            prerequisites: [{ id: `${id}-host-discovery`, status: 'missing' }],
          })),
        }),
      ),
    ).resolves.toBeUndefined();
  });
});
