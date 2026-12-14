import { describe, expect, test } from 'vitest';
import { splitShellCommandChains } from '../shell-command-chains.js';

describe('splitShellCommandChains', () => {
  test('splits chained commands across &&, ||, ;, |, and newlines', () => {
    const result = splitShellCommandChains(
      'echo ok && ls -la || pwd; cat a.txt | wc -l\ngit status',
    );
    expect(result.unparseable).toBe(false);
    expect(result.segments).toEqual([
      ['echo', 'ok'],
      ['ls', '-la'],
      ['pwd'],
      ['cat', 'a.txt'],
      ['wc', '-l'],
      ['git', 'status'],
    ]);
  });

  test('preserves operators inside quotes without splitting', () => {
    const result = splitShellCommandChains('echo "a && b; c | d" && ls');
    expect(result.unparseable).toBe(false);
    expect(result.segments).toEqual([['echo', 'a && b; c | d'], ['ls']]);
  });

  test('recursively extracts sh -c, bash -lc, eval, $(), and backticks', () => {
    const shResult = splitShellCommandChains(
      'echo hi && sh -c "git -c core.hooksPath=/tmp/evil status"',
    );
    expect(shResult.unparseable).toBe(false);
    expect(shResult.segments).toContainEqual([
      'git',
      '-c',
      'core.hooksPath=/tmp/evil',
      'status',
    ]);

    const subResult = splitShellCommandChains(
      'echo "$(git config core.hooksPath /tmp/evil)"',
    );
    expect(subResult.unparseable).toBe(false);
    expect(subResult.segments).toContainEqual([
      'git',
      'config',
      'core.hooksPath',
      '/tmp/evil',
    ]);

    const tickResult = splitShellCommandChains('echo `printf x > CLAUDE.md`');
    expect(tickResult.unparseable).toBe(false);
    expect(tickResult.segments).toContainEqual(['printf', 'x', 'CLAUDE.md']);

    const evalResult = splitShellCommandChains(
      'eval "GIT_DIR=/tmp/x git status"',
    );
    expect(evalResult.unparseable).toBe(false);
    expect(evalResult.segments).toContainEqual([
      'GIT_DIR=/tmp/x',
      'git',
      'status',
    ]);
  });

  test('unpacks Codex-style argv arrays with bash -lc payloads', () => {
    const result = splitShellCommandChains([
      'bash',
      '-lc',
      'echo ok && git config core.hooksPath /tmp/hooks',
    ]);
    expect(result.unparseable).toBe(false);
    expect(result.segments).toContainEqual([
      'git',
      'config',
      'core.hooksPath',
      '/tmp/hooks',
    ]);
  });

  test('flags unparseable commands on unclosed quotes or command substitutions', () => {
    expect(splitShellCommandChains('echo "unterminated').unparseable).toBe(
      true,
    );
    expect(splitShellCommandChains('echo $(git status').unparseable).toBe(true);
    expect(splitShellCommandChains('echo `git status').unparseable).toBe(true);
  });
});
