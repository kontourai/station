import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { scaleLivenessMs } from '../lib/liveness-scale.mjs';

/**
 * station#2299: this proof used to read every required source with a bare
 * `readFileSync`, so one retired file (`CodingLayout.tsx`) aborted the whole
 * run with an uncaught ENOENT before a single guardrail was evaluated — and
 * nothing noticed, because the aggregate never got to print a verdict.
 *
 * `repo-guardrail-source.test.ts` covers the helper readers and AST checks in
 * isolation. This suite executes the real script as a child process to prove
 * its exit status, fail-closed missing-source/JSON handling, representative
 * AST bypass detection, and empty-baseline ratchet without spawning dozens of
 * redundant full-repo copies.
 */

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const scriptPath = join(repoRoot, 'scripts/proof-repo-guardrails.mjs');
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * Copies the proof into a sibling directory of `scripts/` so its `../` reads
 * still resolve against the repo root, rewriting only its sibling-module
 * imports and its baseline path. `mutate` may then patch the copy's source.
 */
function runProofCopy(
  mutate: (source: string) => string = (source) => source,
  sourceMutation?: { path: string; mutate: (source: string) => string },
) {
  const root = join(repoRoot, `.proof-guardrails-negative-${process.pid}`);
  rmSync(root, { force: true, recursive: true });
  mkdirSync(root, { recursive: true });
  temporaryRoots.push(root);

  let source = readFileSync(scriptPath, 'utf8');
  for (const siblingModule of [
    'ci-workflow-governance.mjs',
    'repo-guardrail-source.mjs',
    'route-error-egress-gate.mjs',
    'lib/ratchet-utils.mjs',
  ]) {
    source = source.replace(
      `from './${siblingModule}'`,
      `from '../scripts/${siblingModule}'`,
    );
  }
  const baselineRewrite = source.replace(
    "readRequiredJson('./proof-repo-guardrails-baseline.json')",
    "readRequiredJson('../scripts/proof-repo-guardrails-baseline.json')",
  );
  if (baselineRewrite === source) {
    throw new Error(
      'baseline path rewrite did not match; update the anchor in this test',
    );
  }
  source = baselineRewrite;

  if (sourceMutation) {
    const filename = basename(sourceMutation.path);
    writeFileSync(
      join(root, filename),
      sourceMutation.mutate(
        readFileSync(join(repoRoot, sourceMutation.path), 'utf8'),
      ),
    );
    const sourcePathRewrite = source.replace(
      `'../${sourceMutation.path}'`,
      `'./${filename}'`,
    );
    if (sourcePathRewrite === source) {
      throw new Error(
        `${filename} path rewrite did not match; update the anchor in this test`,
      );
    }
    source = sourcePathRewrite;
  }

  const copy = join(root, 'proof-repo-guardrails.mjs');
  writeFileSync(copy, mutate(source));

  const result = spawnSync(process.execPath, [copy], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

describe('proof:repo-guardrails fails closed on a missing source', () => {
  test('positive control: the unmutated proof passes', () => {
    const { status, output } = runProofCopy();

    expect(output).toContain('Repo guardrail proof passed');
    expect(status).toBe(0);
    expect(output).not.toMatch(/(?:node:fs|at readFileSync|uncaught)/i);
  });

  test(
    'rejects a raw fetch bypass of an SDK query refetch at the child-process boundary',
    () => {
      const { status, output } = runProofCopy(undefined, {
        path: 'src-ui/src/views/KnowledgeConnectionView.tsx',
        mutate: (source) => {
          const retry = 'void connectionsQuery.refetch();';
          const mutated = source.replace(
            retry,
            "void fetch('/api/connections');",
          );
          if (mutated === source) {
            throw new Error(
              'negative mutation did not find the refetch callback',
            );
          }
          return mutated;
        },
      });

      expect(output).toContain(
        'KnowledgeConnectionView must not issue raw fetch() calls.',
      );
      expect(output).toContain('Repo guardrail proof failed');
      expect(status).toBe(1);
    },
    scaleLivenessMs(30_000),
  );

  test('a retired required source is a named finding and evaluation continues', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredSource(\n  '../src-ui/src/views/MonitoringView.tsx',\n)",
        "readRequiredSource('../src-ui/src/components/coding-layout/CodingLayout.tsx')",
      ),
    );

    expect(output).not.toContain('ERR_MODULE_NOT_FOUND');
    expect(output).not.toMatch(/^\s*at .+:\d+:\d+$/m);
    expect(output).toContain(
      'Missing required guardrail source: ../src-ui/src/components/coding-layout/CodingLayout.tsx',
    );
    expect(output).toContain(
      'MonitoringView must use the shared session diagnostics query.',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });
});

describe('proof:repo-guardrails parses required JSON without crashing', () => {
  test('a missing JSON source is a finding, not a SyntaxError', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredJson('../package.json')",
        "readRequiredJson('../package.json.retired')",
      ),
    );

    expect(output).not.toContain('SyntaxError');
    expect(output).toContain(
      'Missing required guardrail source: ../package.json.retired',
    );
    expect(output).toContain('package.json is missing required script');
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test('a required source that is not JSON is a named finding', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredJson('../package.json')",
        "readRequiredJson('../README.md')",
      ),
    );

    expect(output).not.toContain('SyntaxError:');
    expect(output).toContain(
      'Required guardrail source ../README.md is not valid JSON',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });
});

describe('proof:repo-guardrails baseline can only shrink', () => {
  test('the historical violation baseline is fully burned down', () => {
    const known = JSON.parse(
      readFileSync(
        join(repoRoot, 'scripts/proof-repo-guardrails-baseline.json'),
        'utf8',
      ),
    ).knownViolations as string[];

    expect(known).toEqual([]);
  });

  test('a violation outside the baseline fails the proof by name', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "for (const requiredHook of ['useAuthStatusQuery', 'useRenewAuthMutation']) {",
        "for (const requiredHook of ['useAHookThatIsNotCalled']) {",
      ),
    );

    expect(output).toContain('AuthContext must use useAHookThatIsNotCalled.');
    expect(status).toBe(1);
  });

  test('a missing source can never be baselined away', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        'const baselinedMissingSources = (baseline.knownViolations ?? []).filter(',
        `const baselinedMissingSources = [...(baseline.knownViolations ?? []), 'Missing required guardrail source: ../src-ui/src/components/coding-layout/CodingLayout.tsx.'].filter(`,
      ),
    );

    expect(output).toContain(
      'a missing guardrail source may never be baselined',
    );
    expect(output).toContain('do not record its absence');
    expect(status).toBe(1);
  });

  test('a baselined violation that no longer occurs fails until it is deleted', () => {
    const known = JSON.parse(
      readFileSync(
        join(repoRoot, 'scripts/proof-repo-guardrails-baseline.json'),
        'utf8',
      ),
    ).knownViolations as string[];
    expect(known).toEqual([]);

    const { status, output } = runProofCopy((source) =>
      source.replace(
        'const knownViolations = new Set(baseline.knownViolations ?? []);',
        `const knownViolations = new Set([...(baseline.knownViolations ?? []), 'a violation nothing emits']);`,
      ),
    );

    expect(output).toContain('baselined violation(s) no longer occur');
    expect(output).toContain('a violation nothing emits');
    expect(status).toBe(1);
  });
});
