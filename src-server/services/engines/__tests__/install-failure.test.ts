import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  classifyInstallFailure,
  downloadFailure,
  endsWithQuestion,
} from '../install-failure.js';

/**
 * What installers printed when they failed. Each sample says how it was
 * produced: `captured` ones came from a command that fails the same way
 * without installing anything; `transcribed` ones are the tools' documented
 * messages, for shells and platforms the capture machine does not have.
 */
const samples: {
  name: string;
  source: 'captured' | 'transcribed';
  how: string;
  exitCode: number;
  /** False for a tail of the output, whose first line may be cut. */
  complete?: boolean;
  expect: { kind: string; tool?: string; exitCode: number };
  output: string;
}[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, 'fixtures', 'install-output-samples.json'),
    'utf8',
  ),
);

describe('classifyInstallFailure', () => {
  test.each(samples.map((sample) => [sample.name, sample] as const))(
    'reads %s',
    (_name, sample) => {
      expect(
        classifyInstallFailure({
          exitCode: sample.exitCode,
          output: sample.output,
          ...(sample.complete === undefined
            ? {}
            : { complete: sample.complete }),
        }),
      ).toEqual(sample.expect);
    },
  );

  test('names the first program that was missing, not a later complaint', () => {
    const sample = samples.find((entry) => entry.name === 'missing-curl-sh');
    expect(sample?.output.split('\n').length).toBeGreaterThan(2);
    expect(
      classifyInstallFailure({ exitCode: 127, output: sample?.output ?? '' }),
    ).toMatchObject({ kind: 'missing-tool', tool: 'curl' });
  });

  test('the first cause printed wins when the text names several', () => {
    const output =
      'sh: 1: npm: not found\nnpm error code ENOTFOUND\nnpm error EACCES: permission denied\n';
    expect(classifyInstallFailure({ exitCode: 127, output })).toMatchObject({
      kind: 'missing-node',
      tool: 'npm',
    });
    expect(
      classifyInstallFailure({
        exitCode: 1,
        output: 'npm error code ENOTFOUND\nsh: 1: npm: not found\n',
      }),
    ).toMatchObject({ kind: 'network' });
  });

  test('reads colour codes and carriage returns as plain text', () => {
    expect(
      classifyInstallFailure({
        exitCode: 1,
        output:
          "\u001b[31;1mnpm: \u001b[31;1mThe term 'npm' is not recognized as a name of a cmdlet\u001b[0m\r\n",
      }),
    ).toMatchObject({ kind: 'missing-node', tool: 'npm' });
  });

  test('names a program by its bare name, without a path or extension', () => {
    expect(
      classifyInstallFailure({
        exitCode: 127,
        output: '/bin/sh: line 1: /usr/local/bin/Node.exe: not found\n',
      }),
    ).toMatchObject({ kind: 'missing-node', tool: 'node' });
  });

  test('only the end of very long output is read', () => {
    const noise = 'downloading…\n'.repeat(20_000);
    expect(
      classifyInstallFailure({
        exitCode: 1,
        output: `sh: 1: npm: not found\n${noise}curl: (6) Could not resolve host: x.invalid\n`,
      }),
    ).toMatchObject({ kind: 'network' });
  });

  test('output nobody recognises is the fallback, with its exit code', () => {
    expect(
      classifyInstallFailure({ exitCode: 9, output: 'something odd\n' }),
    ).toEqual({ kind: 'stopped', exitCode: 9 });
    expect(classifyInstallFailure({ exitCode: null, output: '' })).toEqual({
      kind: 'stopped',
      exitCode: null,
    });
  });

  test('ordinary progress text is not read as a cause', () => {
    expect(
      classifyInstallFailure({
        exitCode: 2,
        output: 'Added 12 packages in 3s\nRun `engine login` to sign in\n',
      }),
    ).toEqual({ kind: 'stopped', exitCode: 2 });
  });

  describe('a program is named only from the closed list', () => {
    const named = (output: string) =>
      classifyInstallFailure({ exitCode: 127, output });

    test.each([
      ['a token-like string', 'sh: 1: ghp_FIXTURETOKEN123456789: not found\n'],
      [
        'a hostname',
        'zsh:1: command not found: private-build.example.invalid\n',
      ],
      ['an unknown program', 'sh: 1: fixture-tool: not found\n'],
      [
        'an unknown program by path',
        '/bin/sh: line 1: /opt/fixture/bin/fixture-tool: not found\n',
      ],
      [
        'a PowerShell term',
        "The term 'Fixture-Cmdlet' is not recognized as the name of a cmdlet",
      ],
    ])('does not repeat %s', (_label, output) => {
      const result = named(output);
      expect(result.kind).toBe('missing-tool');
      expect(result).not.toHaveProperty('tool');
      expect(JSON.stringify(result)).not.toMatch(/ghp_|private-build|fixture/i);
    });

    test('a path with a space does not name its folder', () => {
      const result = named(
        '/bin/sh: line 1: /home/dev/my review/npm: not found\n',
      );
      expect(result).not.toHaveProperty('tool');
      expect(JSON.stringify(result)).not.toContain('review');
    });

    test.each([
      ['NPM', 'npm'],
      ['/usr/local/bin/npx', 'npx'],
      ['curl', 'curl'],
      ['git', 'git'],
      ['python3', 'python3'],
    ])('names the listed program %s', (token, tool) => {
      expect(named(`sh: 1: ${token}: not found\n`)).toMatchObject({ tool });
    });
  });

  describe('lines are read whole', () => {
    test('a tail that starts mid-line drops that line, a complete one keeps it', () => {
      const output = 'sh: 1: npm: not found\nnpm error code EACCES\n';
      expect(classifyInstallFailure({ exitCode: 1, output })).toMatchObject({
        kind: 'missing-node',
      });
      expect(
        classifyInstallFailure({ exitCode: 1, output, complete: false }),
      ).toEqual({ kind: 'permissions', exitCode: 1 });
    });

    test('a tail with no whole line says nothing it cannot back', () => {
      expect(
        classifyInstallFailure({
          exitCode: 3,
          output: 'sh: 1: npm: not found',
          complete: false,
        }),
      ).toEqual({ kind: 'stopped', exitCode: 3 });
    });

    test('output past the bound is cut at a line, not inside one', () => {
      // The bound lands exactly on the text of a diagnostic whose front, the
      // "logged: " before it, falls outside. What is left looks whole but is
      // not: the line it belongs to began earlier.
      const bound = 64 * 1024;
      const whole = 'sh: 1: npm: not found\nnpm error code EACCES\n';
      const output = `logged: ${whole}${'x\n'.repeat((bound - whole.length) / 2)}`;
      expect(output.length).toBe(bound + 'logged: '.length);
      // Past the bound the first line is dropped, so the "diagnostic" is not read.
      expect(classifyInstallFailure({ exitCode: 1, output })).toEqual({
        kind: 'permissions',
        exitCode: 1,
      });
    });
  });

  describe("npm's own warnings are not causes", () => {
    test('a cleanup warning before the error that stopped it is set aside', () => {
      const output =
        'npm warn cleanup Failed to remove some directories\nnpm warn cleanup EPERM: operation not permitted\nnpm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/x failed\n';
      expect(classifyInstallFailure({ exitCode: 1, output })).toEqual({
        kind: 'network',
        exitCode: 1,
      });
    });

    test('with no error line, a warning is the only evidence there is', () => {
      expect(
        classifyInstallFailure({
          exitCode: 1,
          output: 'npm warn cleanup EPERM: operation not permitted\n',
        }),
      ).toEqual({ kind: 'permissions', exitCode: 1 });
    });
  });
});

describe('an installer that waits for an answer', () => {
  // The last lines of vendors' installers on GitHub's machines, 2026-12-24.
  test.each([
    'Start Codex now? [y/N] ',
    'Would you like to add it to ~/.profile? [y/N] ',
    'Do you agree to all the source agreements terms?\r\n[Y] Yes  [N] No: ',
    'Installation failed.\r\nPress Enter to exit: ',
    '  \u001b[36my   \u001b[0m \u001b[32mInstall Pi\u001b[0m\r\n  \u001b[36mn   \u001b[0m \u001b[2mDo nothing\u001b[0m\r\n\r\n',
    '\u001b[2K  Log in\r\n↑↓ select · ↵ confirm · esc cancel\u001b[?25l',
    '[sudo] password for fixture: ',
    'Choice [Y/w/n]\r\nEnter a number: ',
    'Choice [1/3]: ',
  ])('reads %j as a question', (output) => {
    expect(endsWithQuestion(output)).toBe(true);
    expect(classifyInstallFailure({ exitCode: null, output })).toEqual({
      kind: 'needs-answer',
      exitCode: null,
    });
  });

  test.each([
    '',
    'Downloading fixture 1.0.0 (120 MB)\r\n',
    'Resolving dependencies:\r\n',
    'Continue? [y/N] y\r\nInstalling fixture\r\n',
    'Run it with: fixture\r\n',
    '######################  61.2%\r',
    // Steps are counted like this, and a slow one prints nothing for a while.
    'Downloading fixture [1/3]',
    'Unpacking [2/3]:\r\n',
  ])('does not read %j as one', (output) => {
    expect(endsWithQuestion(output)).toBe(false);
  });

  test('an installer that ended by itself is not one that waited', () => {
    expect(
      classifyInstallFailure({ exitCode: 1, output: 'Press Enter to exit: ' }),
    ).toEqual({ kind: 'stopped', exitCode: 1 });
  });

  test('the question wins over an earlier message it went on from', () => {
    expect(
      classifyInstallFailure({
        exitCode: null,
        output: 'curl: (28) timed out, trying again\nStart it now? [Y/n] ',
      }).kind,
    ).toBe('needs-answer');
  });
});

describe('a download that never came, behind a good exit code', () => {
  test.each([
    ['curl: (6) Could not resolve host: example.test\n', 'network'],
    ['\r\nsh: 1: curl: not found\r\n', 'missing-tool'],
    ['', undefined],
    ['Installing fixture\ncurl: (28) timed out\nDone\n', undefined],
    ['curl: (22) The requested URL returned error: 404\n', undefined],
  ])('reads %j as %s', (output, kind) => {
    expect(downloadFailure(output)?.kind).toBe(kind);
  });
});
