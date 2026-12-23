import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  a11yEnabled,
  assertMeasurable,
  biomeLintInvocation,
  countViolations,
  evaluate,
  lintCheckRoots,
} from '../a11y-ratchet.mjs';
import { biomeCommand } from '../lib/biome-cli.mjs';

const makeTempDir = trackTempDirs();

describe('a11yEnabled', () => {
  it('is true only when the family is explicitly switched on', () => {
    expect(
      a11yEnabled('{"linter":{"rules":{"a11y":{"recommended":true}}}}'),
    ).toBe(true);
    expect(
      a11yEnabled('{"linter":{"rules":{"a11y":{"recommended":false}}}}'),
    ).toBe(false);
    expect(a11yEnabled('{"linter":{"rules":{}}}')).toBe(false);
    expect(a11yEnabled('not json at all')).toBe(false);
  });

  it.each([
    [{ preset: 'recommended' }, true],
    [{ preset: 'all' }, true],
    [{ preset: 'none' }, false],
    [{ preset: 'none', recommended: true }, false],
    [{ preset: 'recommended', recommended: false }, true],
  ])('honors the Biome preset and its precedence: %j', (a11y, enabled) => {
    expect(a11yEnabled(JSON.stringify({ linter: { rules: { a11y } } }))).toBe(
      enabled,
    );
  });
});

describe('countViolations', () => {
  it('counts diagnostics per a11y rule', () => {
    const output = [
      'src-ui/src/A.tsx:1:1 lint/a11y/useButtonType ━━━',
      'src-ui/src/B.tsx:2:1 lint/a11y/useButtonType ━━━',
      'src-ui/src/C.tsx:3:1 lint/a11y/noSvgWithoutTitle ━━━',
      'src-ui/src/D.tsx:4:1 lint/correctness/noUnusedImports ━━━',
    ].join('\n');

    expect(countViolations(output)).toEqual({
      useButtonType: 2,
      noSvgWithoutTitle: 1,
    });
  });

  it('reports nothing for clean output', () => {
    expect(countViolations('Checked 100 files. No fixes applied.')).toEqual({});
  });
});

describe('evaluate', () => {
  const baseline = { ceilings: { useButtonType: 10, noSvgWithoutTitle: 5 } };

  it('passes when every rule is at or below its ceiling', () => {
    const { regressions } = evaluate(
      { useButtonType: 10, noSvgWithoutTitle: 4 },
      baseline,
    );
    expect(regressions).toEqual([]);
  });

  it('flags a rule that regressed above its ceiling', () => {
    const { regressions } = evaluate({ useButtonType: 11 }, baseline);
    expect(regressions).toEqual([
      { rule: 'useButtonType', actual: 11, ceiling: 10 },
    ]);
  });

  it('treats a newly-violating rule with no ceiling as a regression', () => {
    const { regressions } = evaluate({ noAutofocus: 1 }, baseline);
    expect(regressions).toContainEqual({
      rule: 'noAutofocus',
      actual: 1,
      ceiling: 0,
    });
  });

  it('treats an absent rule as zero rather than unmeasured', () => {
    // Reaching zero is the goal; a missing key must read as an improvement,
    // never as "not measured, assume fine".
    const { regressions, improvements } = evaluate({}, baseline);
    expect(regressions).toEqual([]);
    expect(improvements).toEqual([
      { rule: 'useButtonType', actual: 0, ceiling: 10 },
      { rule: 'noSvgWithoutTitle', actual: 0, ceiling: 5 },
    ]);
  });

  it('reports improvements so ceilings can be lowered', () => {
    const { improvements } = evaluate({ useButtonType: 3 }, baseline);
    expect(improvements).toContainEqual({
      rule: 'useButtonType',
      actual: 3,
      ceiling: 10,
    });
  });
});

describe('lint scope', () => {
  it('measures exactly the roots the lint:check script lints', () => {
    // If lint:check is rescoped and the ratchet is not, the ratchet silently
    // measures a different tree than the one being enforced.
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const lintRoots = pkg.scripts['lint:check'].trim().split(/\s+/).slice(3);
    expect(lintRoots).toContain('src-ui/');
    const invocationArgs = biomeLintInvocation().args.slice(3);
    const skipFlags = invocationArgs.filter((arg) => arg.startsWith('--skip='));
    const roots = invocationArgs.filter((arg) => !arg.startsWith('--skip='));
    expect(roots).toEqual(lintRoots);
    expect(skipFlags.length).toBeGreaterThan(0);
    expect(skipFlags).not.toContain('--skip=a11y');
  });

  it('skips non-a11y groups while still catching configured a11y warnings and errors', () => {
    const dir = makeTempDir('station-a11y-skip-');
    const file = join(dir, 'sample.tsx');
    writeFileSync(
      file,
      'const unused = 1;\nexport const C = () => <div><button>hi</button><img src="x" /><svg></svg></div>;\n',
    );
    const { binary, env } = biomeCommand();
    const skipFlags = biomeLintInvocation().args.filter((arg) =>
      arg.startsWith('--skip='),
    );
    const result = spawnSync(
      binary,
      [
        'lint',
        '--config-path',
        '.',
        ...skipFlags,
        '--max-diagnostics=5000',
        file,
      ],
      { encoding: 'utf8', env, windowsHide: true },
    );
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    expect(countViolations(output)).toEqual({
      noSvgWithoutTitle: 1,
      useButtonType: 1,
      useAltText: 1,
    });
    expect(output).not.toContain('lint/correctness/noUnusedVariables');
  });

  it('refuses a lint:check it cannot read roots from', () => {
    expect(
      lintCheckRoots('{"scripts":{"lint:check":"biome check src-ui/ tests/"}}'),
    ).toEqual(['src-ui/', 'tests/']);
    expect(
      lintCheckRoots(
        JSON.stringify({
          scripts: {
            'lint:check': 'node scripts/run-biome.mjs check src-ui/ tests/',
          },
        }),
      ),
    ).toEqual(['src-ui/', 'tests/']);
    for (const script of [
      'eslint src-ui/',
      'biome check',
      undefined,
      'biome check --diagnostic-level=error src-ui/',
      'biome check --write src-ui/',
      'biome check src-ui/ && tsc',
      'biome check src-ui/ | tee lint.log',
      'node scripts/unknown.mjs check src-ui/',
      'node scripts/run-biome.mjs check --write src-ui/',
      'node scripts/run-biome.mjs check src-ui/ && tsc',
    ]) {
      expect(() =>
        lintCheckRoots(JSON.stringify({ scripts: { 'lint:check': script } })),
      ).toThrow('lint:check must be "biome check <roots...>"');
    }
  });

  it('never lints generated output, signed attestations or Protected Standards', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const scoped = pkg.scripts['lint:check'];
    // Formatting these rewrites generated files, invalidates in-toto
    // signatures, and mutates files that require a Veritas policy-change
    // attestation. It happened once; this keeps it from happening again.
    for (const forbidden of [
      '.veritas',
      'delivery/',
      'src-desktop/gen',
      'veritas.claims.json',
    ]) {
      expect(scoped).not.toContain(forbidden);
    }
    expect(scoped.trim()).not.toBe('biome check .');
  });
});

// #2682: this gate never ran on Windows (its old entry guard never matched a
// Windows path). Once it did, its `npx.cmd` spawn threw EINVAL there
// (CVE-2024-27980 hardening). It must reach Biome without any PATH-resolved
// shim: the bounded Biome launcher runs under the current Node.
describe('biome invocation', () => {
  it('runs the bounded Biome launcher under the current Node', () => {
    const { command, args } = biomeLintInvocation();
    expect(command).toBe(process.execPath);
    expect(args[0]).toMatch(/[\\/]scripts[\\/]run-biome\.mjs$/);
    expect(existsSync(args[0] ?? '')).toBe(true);
    expect(args[1]).toBe('lint');
  });

  // Lints the whole tree in a child process, which the spawn allows 120s for.
  // The test's own budget must outlast that, or a loaded merge-queue runner
  // kills the test at vitest's 30s default first.
  it('measures the real tree with no PATH at all, run as the gate process', {
    timeout: 150_000,
  }, () => {
    // An empty PATH is the POSIX stand-in for Windows refusing the .cmd shim:
    // spawning `npx` fails here the way `npx.cmd` fails there.
    const result = spawnSync(process.execPath, ['scripts/a11y-ratchet.mjs'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: '' },
      timeout: 120_000,
      windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('failed to run biome');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /OK: \d+ violation\(s\), none above ceiling\./,
    );
  });
});

describe('assertMeasurable', () => {
  it('passes a run that printed its summary', () => {
    const output = 'warning\nChecked 12 files in 40ms. No fixes applied.\n';
    expect(assertMeasurable(output, { status: 0, signal: null })).toBe(output);
  });

  it('names the signal and keeps the tail of a killed run', () => {
    const output = `${Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')}\n`;
    expect(() =>
      assertMeasurable(output, { status: null, signal: 'SIGKILL' }),
    ).toThrowError(/killed by SIGKILL[\s\S]*line 29$/);
    expect(() =>
      assertMeasurable(output, { status: null, signal: 'SIGKILL' }),
    ).not.toThrowError(/line 9\b/);
  });

  it('names the exit status of a run that stopped early', () => {
    expect(() =>
      assertMeasurable('Waiting for a Biome slot…\n', {
        status: 1,
        signal: null,
      }),
    ).toThrowError(/exited with status 1[\s\S]*Waiting for a Biome slot/);
  });

  it('says when the run wrote nothing', () => {
    expect(() =>
      assertMeasurable('', { status: 2, signal: null }),
    ).toThrowError(/exited with status 2[\s\S]*It wrote no output\./);
  });
});
