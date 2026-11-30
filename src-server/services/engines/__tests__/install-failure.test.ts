import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { classifyInstallFailure } from '../install-failure.js';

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
  expect: { kind: string; tool?: string; exitCode: number };
  output: string;
}[] = JSON.parse(
  readFileSync(
    new URL('./fixtures/install-output-samples.json', import.meta.url),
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
});
