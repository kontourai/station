import { basename, join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { BOOT_INTERNAL_SECRET_ENV_KEYS } from '../../../utils/child-process-environment.js';
import {
  credentialNamespaceKey,
  type EnrolmentDeps,
  enrolmentChildEnv,
  enrolmentCommand,
  enrolmentHomeEnv,
  verifyEnrolment,
} from '../credential-enrolment.js';

/**
 * archive#3549. The status outputs below are the LIVE strings each CLI emits,
 * captured on macOS against a real and an empty config home:
 *
 *   claude auth status  -> {"loggedIn":true,"authMethod":"claude.ai","email":…}
 *                       -> {"loggedIn":false,"authMethod":"none",…}
 *   codex login status  -> "Logged in using ChatGPT" / "Not logged in"
 */
function deps(
  result: { stdout: string } | { throws: Error & { code?: string } } = {
    stdout: '',
  },
): EnrolmentDeps {
  return {
    env: { PATH: '/usr/bin' },
    execFile: vi.fn(async () => {
      if ('throws' in result) throw result.throws;
      return { stdout: result.stdout, stderr: '' };
    }) as never,
  };
}

describe('enrolment command composition', () => {
  test('points each engine at the profile home with its own config-home variable', () => {
    expect(enrolmentHomeEnv('claude', '/p')).toEqual({
      CLAUDE_CONFIG_DIR: '/p',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/p',
    });
    expect(enrolmentHomeEnv('codex', '/p')).toEqual({ CODEX_HOME: '/p' });
  });

  // The login is the engine's own; Station must never put a credential in the
  // environment it hands the CLI.
  test("runs the engine's own login and injects only the config-home override", () => {
    for (const engine of ['claude', 'codex'] as const) {
      const composed = enrolmentCommand(engine, '/profile');
      expect(composed.command).toBe(engine);
      expect(Object.keys(composed.env)).toHaveLength(
        engine === 'claude' ? 2 : 1,
      );
      expect(JSON.stringify(composed.env)).not.toMatch(
        /token|key|secret|password/i,
      );
      expect(composed.description).toMatch(/instead of your global/i);
    }
    expect(enrolmentCommand('claude', '/p').args).toEqual(['auth', 'login']);
    expect(enrolmentCommand('codex', '/p').args).toEqual(['login']);
  });
});

describe('verification asks the engine', () => {
  test('reads Claude’s JSON contract, not its prose', async () => {
    const signedIn = await verifyEnrolment(
      'claude',
      '/p',
      deps({
        stdout: JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          email: 'someone@example.com',
        }),
      }),
    );
    expect(signedIn.state).toBe('authenticated');
    expect(signedIn.detail).toBe('someone@example.com (claude.ai)');

    const signedOut = await verifyEnrolment(
      'claude',
      '/p',
      deps({ stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }) }),
    );
    expect(signedOut.state).toBe('unauthenticated');
  });

  test('reads Codex’s prose, matching the negative explicitly', async () => {
    expect(
      (await verifyEnrolment('codex', '/p', deps({ stdout: 'Not logged in' })))
        .state,
    ).toBe('unauthenticated');
    const yes = await verifyEnrolment(
      'codex',
      '/p',
      deps({ stdout: 'Logged in using ChatGPT' }),
    );
    expect(yes.state).toBe('authenticated');
    expect(yes.detail).toBe('Logged in using ChatGPT');
  });

  // Guessing optimistically would report an account Station cannot use.
  test('unrecognized output is unknown, never assumed signed in', async () => {
    for (const stdout of ['', 'something else entirely', '{"nope":1}']) {
      const claude = await verifyEnrolment('claude', '/p', deps({ stdout }));
      const codex = await verifyEnrolment('codex', '/p', deps({ stdout }));
      expect(claude.state).toBe('unknown');
      // Independent review (Codex): `not.toBe('authenticated')` let an
      // implementation returning `unauthenticated` for EVERY unrecognized
      // response pass a test whose title demands `unknown`. Assert the verdict
      // the title claims.
      expect(codex.state).toBe('unknown');
    }
  });

  // Independent review (Codex): the original matchers reported "You are not
  // currently logged in" as AUTHENTICATED, because the negative required
  // adjacency while the positive matched anywhere in the string.
  test('a negated status is never read as signed in', async () => {
    for (const stdout of [
      'You are not currently logged in',
      'Login expired; not logged in',
      'Not logged in',
    ]) {
      const result = await verifyEnrolment('codex', '/p', deps({ stdout }));
      expect(result.state).toBe('unauthenticated');
    }
    // An affirmative that is not the line's subject is not an authentication.
    const incidental = await verifyEnrolment(
      'codex',
      '/p',
      deps({ stdout: 'Last logged in attempt failed' }),
    );
    expect(incidental.state).toBe('unknown');
  });

  // A missing binary and a signed-out account are different facts. Reporting
  // the first as the second tells a user to sign in again when the real
  // problem is that the CLI is not installed.
  test('a missing CLI is unknown with a naming reason, not unauthenticated', async () => {
    const error = Object.assign(new Error('spawn ENOENT'), {
      code: 'ENOENT',
    });
    const result = await verifyEnrolment(
      'codex',
      '/p',
      deps({ throws: error }),
    );
    expect(result.state).toBe('unknown');
    expect(result.detail).toMatch(/codex command was not found/i);
  });

  test('any other failure is unknown, never a verdict', async () => {
    const result = await verifyEnrolment(
      'claude',
      '/p',
      deps({
        throws: Object.assign(new Error('timed out'), { code: 'ETIME' }),
      }),
    );
    expect(result.state).toBe('unknown');
  });

  test('verification runs against the PROFILE home, not the global one', async () => {
    const d = deps({ stdout: 'Not logged in' });
    await verifyEnrolment('codex', '/station/profiles/work', d);
    const call = (d.execFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(call[0]).toBe('codex');
    expect(call[1]).toEqual(['login', 'status']);
    expect(call[2].env.CODEX_HOME).toBe('/station/profiles/work');
    // The ambient environment is preserved, not replaced.
    expect(call[2].env.PATH).toBe('/usr/bin');
  });
});

/**
 * END-TO-END FINDING (live, against a real Station instance). Four review
 * rounds could not see this: every test drove `verifyEnrolment` with a
 * RESOLVING `execFile`, and the real CLIs reject.
 *
 * Both `claude auth status` and `codex login status` exit **1** when signed
 * out. `promisify(execFile)` rejects on a non-zero exit, so the original code
 * discarded a perfectly good report and called a signed-out account
 * `unknown` — the exact conflation this module claims it does not make.
 *
 * Captured live on macOS:
 *   claude, signed out -> exit 1, stdout '{"loggedIn":false,...}', stderr ''
 *   codex,  signed out -> exit 1, stdout '',   stderr 'Not logged in'
 *   codex,  signed in  -> exit 0, stdout 'Logged in using ChatGPT'
 */
function rejectingDeps(result: {
  stdout?: string;
  stderr?: string;
  code?: string;
}): EnrolmentDeps {
  return {
    env: { PATH: '/usr/bin' },
    execFile: vi.fn(async () => {
      throw Object.assign(new Error('Command failed'), {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        ...(result.code ? { code: result.code } : {}),
      });
    }) as never,
  };
}

describe('a non-zero exit is how these CLIs signal signed-out', () => {
  test('claude: exit 1 with its JSON on stdout reads as unauthenticated', async () => {
    const result = await verifyEnrolment(
      'claude',
      '/p',
      rejectingDeps({
        stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }),
      }),
    );
    expect(result.state).toBe('unauthenticated');
  });

  test('Codex reports a signed-out account after a PATH alias warning', async () => {
    const warning =
      'WARNING: proceeding, even though we could not create PATH aliases: Cannot create Codex helper binaries';
    for (const [stderr, state] of [
      [warning, 'unknown'],
      [`${warning}\nNot logged in`, 'unauthenticated'],
      [`${warning}\nLogged in using ChatGPT`, 'unknown'],
      ['Configuration error\nNot logged in', 'unknown'],
    ]) {
      const result = await verifyEnrolment(
        'codex',
        '/p',
        rejectingDeps({ stderr }),
      );
      expect(result.state).toBe(state);
    }
  });

  test('codex: exit 1 with its message on STDERR reads as unauthenticated', async () => {
    const result = await verifyEnrolment(
      'codex',
      '/p',
      rejectingDeps({ stdout: '', stderr: 'Not logged in' }),
    );
    expect(result.state).toBe('unauthenticated');
  });

  // The distinction the exit-code fix must not erase: a genuinely unusable
  // result is still unknown.
  test('a non-zero exit with no usable payload is still unknown', async () => {
    for (const engine of ['claude', 'codex'] as const) {
      const result = await verifyEnrolment(
        engine,
        '/p',
        rejectingDeps({ stdout: '', stderr: '' }),
      );
      expect(result.state).toBe('unknown');
    }
  });

  test('a missing binary is still unknown, not unauthenticated', async () => {
    const result = await verifyEnrolment(
      'codex',
      '/p',
      rejectingDeps({ code: 'ENOENT', stderr: 'spawn ENOENT' }),
    );
    expect(result.state).toBe('unknown');
    expect(result.detail).toMatch(/not found on this host/i);
  });
});

/**
 * #1942: Muse has no login-status verb; `muse usage --json` answers it.
 * Captured live against Muse Code 1.4.18, macOS, 2026-11-13:
 *   empty XDG_CONFIG_HOME -> exit 1, stderr
 *     'muse usage: not logged in: run `muse login` first'
 *   signed-in home        -> exit 0, stdout
 *     '{"schemaVersion":1,"allowance":null,"reason":"no_allowance","hint":null}'
 */
describe('muse enrolment', () => {
  const MUSE_SIGNED_OUT_STDERR =
    'muse usage: not logged in: run `muse login` first\n';
  const MUSE_SIGNED_IN_STDOUT =
    '{"schemaVersion":1,"allowance":null,"reason":"no_allowance","hint":null}\n';

  test('points muse at the profile as its XDG config root, and runs the bare login', () => {
    expect(enrolmentHomeEnv('muse', '/p')).toEqual({ XDG_CONFIG_HOME: '/p' });
    const composed = enrolmentCommand('muse', '/p');
    expect(composed.command).toBe('muse');
    expect(composed.args).toEqual(['login']);
    expect(composed.env).toEqual({ XDG_CONFIG_HOME: '/p' });
  });

  test('signed out: exit 1 with "not logged in" on stderr', async () => {
    const result = await verifyEnrolment(
      'muse',
      '/p',
      rejectingDeps({ stderr: MUSE_SIGNED_OUT_STDERR }),
    );
    expect(result.state).toBe('unauthenticated');
  });

  test('signed in: the usage envelope on stdout', async () => {
    const d = deps({ stdout: MUSE_SIGNED_IN_STDOUT });
    const result = await verifyEnrolment('muse', '/station/profiles/work', d);
    expect(result.state).toBe('authenticated');
    const call = (d.execFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(call[0]).toBe('muse');
    expect(call[1]).toEqual(['usage', '--json']);
    // The profile's home, and the launcher held to no download or prompt.
    expect(call[2].env).toMatchObject({
      XDG_CONFIG_HOME: '/station/profiles/work',
      MUSE_NO_AUTO_UPDATE: '1',
      MUSE_LOGIN: '0',
      PATH: '/usr/bin',
    });
  });

  test("an ambient META_API_KEY never reaches the profile's sign-in check", async () => {
    const d = deps({ stdout: MUSE_SIGNED_IN_STDOUT });
    d.env = { ...d.env, META_API_KEY: 'sk-ambient' };
    await verifyEnrolment('muse', '/station/profiles/work', d);
    const call = (d.execFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(call[2].env).toMatchObject({
      XDG_CONFIG_HOME: '/station/profiles/work',
    });
    expect(call[2].env).not.toHaveProperty('META_API_KEY');
  });

  test('anything else is unknown, never a verdict', async () => {
    for (const stdout of ['', 'muse: network unreachable', '{"allowance":1}']) {
      const result = await verifyEnrolment('muse', '/p', deps({ stdout }));
      expect(result.state).toBe('unknown');
    }
    const failed = await verifyEnrolment(
      'muse',
      '/p',
      rejectingDeps({
        stderr: 'muse: installed binary is missing; rerun the installer',
      }),
    );
    expect(failed.state).toBe('unknown');
  });
});

describe('the status subprocess never inherits Station’s own secrets', () => {
  // Every variable the shared child-environment scrub owns: the per-boot
  // secrets and the supervisor markers, each as an inert canary.
  const CANARIES = [
    ...BOOT_INTERNAL_SECRET_ENV_KEYS,
    'STATION_STDOUT_LOGS',
    'STATION_SUPERVISOR_BIRTH',
    'STATION_SERVICE_MANAGED',
  ];

  test.each(['claude', 'codex', 'muse'] as const)(
    '%s: no canary reaches the executor, and the engine’s own variables still do',
    async (engine) => {
      const seen: NodeJS.ProcessEnv[] = [];
      const base: NodeJS.ProcessEnv = { PATH: '/usr/bin', KEPT: 'yes' };
      for (const key of CANARIES) base[key] = 'canary';
      await verifyEnrolment(
        engine,
        '/profile',
        {
          env: base,
          execFile: (async (
            _command: string,
            _args: string[],
            options: { env: NodeJS.ProcessEnv },
          ) => {
            seen.push(options.env);
            return { stdout: '', stderr: '' };
          }) as never,
        },
        { SOME_HOME: '/profile' },
      );

      expect(seen).toHaveLength(1);
      for (const key of CANARIES) expect(seen[0]).not.toHaveProperty(key);
      expect(seen[0].KEPT).toBe('yes');
      expect(seen[0].SOME_HOME).toBe('/profile');
    },
  );

  test.each([
    ['claude', 'ANTHROPIC_API_KEY'],
    ['claude', 'CLAUDE_CODE_OAUTH_TOKEN'],
    ['codex', 'CODEX_ACCESS_TOKEN'],
  ] as const)(
    '#6857 a saved %s account is checked without an inherited %s; the default account keeps it',
    async (engine, name) => {
      const seen: Array<string | undefined> = [];
      const deps = {
        env: { PATH: '/usr/bin', [name]: 'inherited' },
        execFile: (async (
          _command: string,
          _args: string[],
          options: { env: NodeJS.ProcessEnv },
        ) => {
          seen.push(options.env[name]);
          return { stdout: '{"loggedIn":false}', stderr: '' };
        }) as never,
      };
      await verifyEnrolment(engine, '/profile', deps);
      await verifyEnrolment(engine, '/default', deps, {});
      expect(seen).toEqual(['', 'inherited']);
    },
  );

  test('on Windows every case-variant of a secret goes too, and the overlay replaces the base’s case-variant', () => {
    const env = enrolmentChildEnv(
      'claude',
      {
        Station_Ui_Bootstrap_Token: 'canary',
        station_internal_api_token: 'canary',
        Path: 'C:\bin',
        Claude_Config_Dir: 'C:old',
      },
      { CLAUDE_CONFIG_DIR: 'C:\new' },
      'win32',
    );
    expect(Object.keys(env).map((key) => key.toUpperCase())).not.toContain(
      'STATION_UI_BOOTSTRAP_TOKEN',
    );
    expect(Object.keys(env).map((key) => key.toUpperCase())).not.toContain(
      'STATION_INTERNAL_API_TOKEN',
    );
    expect(env.CLAUDE_CONFIG_DIR).toBe('C:\new');
    expect(env).not.toHaveProperty('Claude_Config_Dir');
  });
});

describe('the identity of a sign-in attempt', () => {
  test('is the engine and the credential namespace, whatever the spelling of the directory', () => {
    const dir = join(process.cwd(), 'tmp-namespace');
    const key = credentialNamespaceKey('codex', dir, {});
    // A relative alias of the same directory is the same namespace.
    expect(
      credentialNamespaceKey('codex', join(dir, '..', basename(dir)), {}),
    ).toBe(key);
    if (process.platform === 'win32' || process.platform === 'darwin')
      expect(credentialNamespaceKey('codex', dir.toUpperCase(), {})).toBe(key);
    // Another engine on the same directory is another attempt.
    expect(credentialNamespaceKey('muse', dir, {})).not.toBe(key);
    // The same directory reached through a config-home selector is another
    // namespace (Claude's secure store is chosen by it), and a saved profile's
    // (no selector) is another again.
    expect(credentialNamespaceKey('codex', dir, { CODEX_HOME: dir })).not.toBe(
      key,
    );
    expect(credentialNamespaceKey('codex', dir)).not.toBe(key);
  });
});
