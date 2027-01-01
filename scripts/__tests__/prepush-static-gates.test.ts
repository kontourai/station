import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  decideStaticGateScope,
  failureNote,
  isStaticGateInput,
  PREPUSH_STATIC_GATES,
  STATIC_GATE_INPUT_PREFIXES,
  staticGateInputs,
} from '../check-prepush-static-gates.mjs';
import { INDEPENDENT_GATES } from '../independent-gates.mjs';

const makeTempDir = trackTempDirs();

describe('static gate input detection', () => {
  it('recognizes the source roots these ratchets read', () => {
    for (const path of [
      'src-ui/src/views/HomeView.css',
      'src-ui/src/components/Button.tsx',
      'src-server/routes/agents/index.ts',
      'packages/contracts/src/layout.ts',
      'src-shared/monitoring-keys.ts',
      'tests/home.spec.ts',
      'examples/minimal-layout/src/index.ts',
      'schemas/agent-plugins/1.0.0/plugin.schema.json',
      // The root manifest names the typecheck:examples chain (#2343).
      'package.json',
      // Reviewed exception inventories the focus-visible, responsive-surface
      // and accent-foreground ratchets read.
      'docs/ui/focus-outline-exceptions.json',
      'docs/ui/responsive-surfaces.json',
      'docs/ui/accent-foreground-exceptions.json',
      // a11y-ratchet reads the root biome config to confirm its preset is on.
      'biome.json',
      // font-origin-ratchet scans the desktop shell's CSP.
      'src-desktop/tauri.conf.json',
    ]) {
      expect(isStaticGateInput(path), path).toBe(true);
    }
  });

  /**
   * A ceiling edit changes the verdict without touching a source file, so the
   * ratchets' own scripts and baselines are inputs too.
   */
  it('recognizes the ratchet scripts and their baselines', () => {
    expect(isStaticGateInput('scripts/a11y-baseline.json')).toBe(true);
    expect(isStaticGateInput('scripts/motion-contract-ratchet.mjs')).toBe(true);
  });

  /**
   * These are not inputs of the shared set, so they do not run every gate.
   * They are still text station-vocabulary-gate scans; the scope decision
   * below runs that one gate for them.
   */
  it('keeps paths outside the shared roots out of the every-gate inputs', () => {
    for (const path of [
      'docs/design/motion.md',
      'README.md',
      '.github/workflows/ci.yml',
      'src-desktop/src/lib.rs',
      // Only the named files are inputs, not their siblings.
      'src-desktop/package.json',
      'package.json.bak',
      'docs/biome.json',
      'docs/uix/responsive-surfaces.json',
    ]) {
      expect(isStaticGateInput(path), path).toBe(false);
    }
  });

  /**
   * Trailing slashes are load-bearing. Without them `src-ui/` matches
   * `src-uix/`, and a prefix gate that over-matches is a gate nobody can
   * reason about.
   */
  it('does not match a sibling directory sharing a prefix', () => {
    expect(isStaticGateInput('src-uix/src/App.tsx')).toBe(false);
    expect(isStaticGateInput('packages-old/contracts/src/x.ts')).toBe(false);
    for (const prefix of STATIC_GATE_INPUT_PREFIXES) {
      expect(prefix.endsWith('/'), prefix).toBe(true);
    }
  });

  it('filters a mixed change set to only the inputs', () => {
    expect(
      staticGateInputs(['README.md', 'src-ui/src/a.css', 'docs/x.md']),
    ).toEqual(['src-ui/src/a.css']);
  });
});

describe('scope decision', () => {
  it('skips only when the scope was computed and matched nothing', () => {
    const decision = decideStaticGateScope({
      baseSha: 'abc123',
      // Neither is text the vocabulary gate scans, nor a shared input.
      changedPaths: ['docs/assets/diagram.png', 'docs/assets/diagram.webp'],
    });
    expect(decision.run).toBe(false);
    expect(decision.gates).toEqual([]);
    expect(decision.reason).toContain('none of the 2 path(s)');
  });

  it('runs every gate when a shared input changed, and names what matched', () => {
    const decision = decideStaticGateScope({
      baseSha: 'abc123',
      changedPaths: ['README.md', 'src-ui/src/views/HomeView.css'],
    });
    expect(decision.run).toBe(true);
    expect(decision.gates).toEqual([...PREPUSH_STATIC_GATES]);
    expect(decision.matched).toEqual(['src-ui/src/views/HomeView.css']);
    expect(decision.reason).toContain('src-ui/src/views/HomeView.css');
  });

  it('runs every gate when only an inventory or config outside the source roots changed', () => {
    for (const path of [
      'docs/ui/responsive-surfaces.json',
      'docs/architecture/module-map.md',
      'docs/architecture/modules/orchestration.md',
      'config/protocol-schemas/acp-observed-schema.json',
      'pnpm-lock.yaml',
      'biome.json',
      'src-desktop/tauri.conf.json',
    ]) {
      const decision = decideStaticGateScope({
        baseSha: 'abc123',
        changedPaths: [path],
      });
      expect(decision.run, path).toBe(true);
      expect(decision.gates, path).toEqual([...PREPUSH_STATIC_GATES]);
    }
  });

  /**
   * station-vocabulary-gate scans every tracked text file, so docs, workflow
   * and Rust edits are its inputs even though no other gate here reads them.
   * A skip for those pushes let retired vocabulary through to the merge queue.
   */
  it('runs the vocabulary gate alone when only text outside the shared inputs changed', () => {
    for (const path of [
      'docs/design/motion.md',
      'README.md',
      '.github/workflows/ci.yml',
      'src-desktop/src/lib.rs',
    ]) {
      const decision = decideStaticGateScope({
        baseSha: 'abc123',
        changedPaths: [path, 'docs/assets/diagram.png'],
      });
      expect(decision.run, path).toBe(true);
      expect(decision.gates, path).toEqual(['station-vocabulary-gate']);
      expect(decision.matched, path).toEqual([path]);
      expect(decision.reason, path).toContain(path);
    }
  });

  /**
   * "I could not look" must not resolve to the same answer as "nothing
   * changed" — the failure mode this gate exists to prevent is a silent skip.
   */
  it('runs when the base ref is missing rather than assuming nothing changed', () => {
    const decision = decideStaticGateScope({
      baseSha: undefined,
      changedPaths: [],
    });
    expect(decision.run).toBe(true);
    expect(decision.gates).toEqual([...PREPUSH_STATIC_GATES]);
    expect(decision.reason).toContain('cannot be scoped');
  });
});

describe('the gate list', () => {
  /**
   * Resolution is proven with `node --check` (parse + resolve, no execution)
   * rather than running each gate: executing all eleven cost ~8s of the
   * process-heavy phase's 240s budget, and that group already runs at ~226s
   * on a quiet host — this suite's addition was most of the remaining
   * headroom (archive#3127). The stubbed CLI runs below keep the spawn path proven.
   */
  it('names scripts that exist and parse', () => {
    for (const name of PREPUSH_STATIC_GATES) {
      const result = spawnSync('node', ['--check', `scripts/${name}.mjs`], {
        encoding: 'utf8',
      });
      expect(result.error, name).toBeUndefined();
      expect(result.status, `${name}: ${result.stderr}`).toBe(0);
    }
  }, 30_000);

  /**
   * The real CLI, run from a scratch cwd whose `scripts/` holds a stub per
   * listed gate: `runRatchet` resolves gates relative to cwd, so this reaches
   * the spawn path, exit-status propagation, and the failure note in `main`
   * without paying for the real gates. An absent base ref forces the
   * "cannot be scoped, run anyway" branch.
   */
  function runCliAgainstStubs(failing: string | undefined) {
    const cwd = makeTempDir('station-prepush-static-gates-');
    mkdirSync(join(cwd, 'scripts'));
    for (const name of PREPUSH_STATIC_GATES) {
      writeFileSync(
        join(cwd, 'scripts', `${name}.mjs`),
        `console.log('ran ${name}'); process.exitCode = ${name === failing ? 3 : 0};\n`,
      );
    }
    return spawnSync(
      process.execPath,
      [resolve('scripts/check-prepush-static-gates.mjs')],
      {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, STATION_BASE_REF: 'refs/station-test/absent' },
        windowsHide: true,
      },
    );
  }

  it('the real CLI runs every gate and refuses the push when one fails', () => {
    const failing = 'motion-contract-ratchet';
    const result = runCliAgainstStubs(failing);
    expect(result.error).toBeUndefined();
    // Every gate still runs after the failure, in list order.
    expect(
      result.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith('ran '))
        .map((line) => line.slice('ran '.length)),
    ).toEqual([...PREPUSH_STATIC_GATES]);
    expect(result.stderr).toContain(failureNote([failing]));
    expect(result.status).toBe(40);
  }, 30_000);

  it('the real CLI passes when every gate passes', () => {
    const result = runCliAgainstStubs(undefined);
    expect(result.error).toBeUndefined();
    expect(result.stdout).toContain('Static gates: checking');
    expect(result.stderr).not.toContain('FAIL:');
    expect(result.status).toBe(0);
  }, 30_000);

  it('skips only Veritas-verified ratchets and honors STATION_PREPUSH_NO_REUSE=1', () => {
    const cwd = makeTempDir('station-prepush-static-gates-reuse-');
    mkdirSync(join(cwd, 'scripts'));
    for (const name of PREPUSH_STATIC_GATES) {
      writeFileSync(
        join(cwd, 'scripts', `${name}.mjs`),
        `console.log('ran ${name}');\n`,
      );
    }
    const runWith = (extraEnv: Record<string, string>) =>
      spawnSync(
        process.execPath,
        [resolve('scripts/check-prepush-static-gates.mjs')],
        {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            STATION_BASE_REF: 'refs/station-test/absent',
            ...extraEnv,
          },
          windowsHide: true,
        },
      );
    const verified = ['component-style-hygiene', 'windows-hide-ratchet'];
    const reused = runWith({
      STATION_VERITAS_VERIFIED_CHECKS: verified.join(','),
      STATION_PREPUSH_NO_REUSE: '',
    });
    expect(reused.status, reused.stderr).toBe(0);
    const ranReused = reused.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith('ran '))
      .map((line) => line.slice('ran '.length));
    expect(ranReused).toEqual(
      PREPUSH_STATIC_GATES.filter((name) => !verified.includes(name)),
    );

    const noReuse = runWith({
      STATION_VERITAS_VERIFIED_CHECKS: verified.join(','),
      STATION_PREPUSH_NO_REUSE: '1',
    });
    expect(noReuse.status, noReuse.stderr).toBe(0);
    const ranAll = noReuse.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith('ran '))
      .map((line) => line.slice('ran '.length));
    expect(ranAll).toEqual([...PREPUSH_STATIC_GATES]);
  }, 30_000);

  it('is ordered cheapest-first so a cheap failure reports before a slow one', () => {
    expect(PREPUSH_STATIC_GATES[0]).toBe('lazy-boundary-ratchet');
    expect(PREPUSH_STATIC_GATES).toContain('mobile-css-ratchet');
    // a11y is ~5s (its own biome pass); everything else is under 500ms.
    expect(PREPUSH_STATIC_GATES.at(-1)).toBe('a11y-ratchet');
  });

  /**
   * #2096. `gate:ui-contracts` is what CI's Windows portable floor runs, and
   * this list is what a lane can run before pushing. They were two lists with
   * no reconciliation, so seven gates were enforced and not runnable locally —
   * a lane could read a clean result here and still be refused. Epic #2058
   * paid for that twice: accent-foreground refused #2080 and
   * stored-path-expansion refused #2095, both after every local gate passed,
   * and both were real findings.
   *
   * This derives the CI chain from package.json rather than restating it, so
   * a gate added to that chain and not to this list fails HERE, on the change
   * that added it, rather than on whoever pushes next.
   *
   * It is deliberately one-directional. This list is allowed to be a superset:
   * the content gates below have no place in a UI-contract chain, and
   * requiring equality would either drag them into CI's UI job or push them
   * out of the pre-push set.
   */
  it('covers every gate the CI UI-contract chain runs', () => {
    // The sibling spawns above run `scripts/<name>.mjs` relative, so the
    // suite's cwd is the repository root.
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts['gate:ui-contracts']).toBe(
      'node scripts/independent-gates.mjs gate:ui-contracts',
    );
    const ciGates = new Set<string>();
    for (const task of INDEPENDENT_GATES['gate:ui-contracts']) {
      const resolved = /node scripts\/([a-z0-9-]+)\.mjs/.exec(
        manifest.scripts[task] ?? '',
      )?.[1];
      expect(resolved, task).toBeTruthy();
      if (resolved) ciGates.add(resolved);
    }

    // The chain has to have been read: an empty set would satisfy the
    // subset assertion by comparing nothing.
    expect(ciGates.size).toBeGreaterThan(10);

    const missing = [...ciGates]
      .filter((gate) => !PREPUSH_STATIC_GATES.includes(gate))
      .sort();
    expect(
      missing,
      'these gates are enforced by CI and cannot be run by the pre-push gate, ' +
        'so a lane can read a clean local result and still be refused. Add ' +
        'them to PREPUSH_STATIC_GATES, or remove them from gate:ui-contracts.',
    ).toEqual([]);
  });

  /**
   * The content gates belong here for the same reason the ratchets do: they
   * live in verify:static, so nothing evaluates them until after merge, and
   * coding-composition-inventory-gate broke main exactly that way (#3206).
   */
  it('covers the content gates, not only the UI-contract ratchets', () => {
    // 'rename-inventory' retired at the 2026-08-28 public reset (a public
    // denylist publishes itself; docs/cape.md carries the policy instead).
    for (const gate of [
      'noun-consistency-gate',
      'station-vocabulary-gate',
      'coding-composition-inventory-gate',
    ]) {
      expect(PREPUSH_STATIC_GATES, gate).toContain(gate);
    }
  });
});

describe('failure reporting', () => {
  /**
   * The note must not restate counts or ceilings: each ratchet already
   * printed its own, and a second copy here is a second thing to drift.
   */
  it('names the failures and how to reproduce them, without restating counts', () => {
    const note = failureNote(['motion-contract-ratchet']);
    expect(note).toContain('motion-contract-ratchet');
    expect(note).toContain('node scripts/motion-contract-ratchet.mjs');
    expect(note).not.toMatch(/ceiling \d+/);
  });
});
