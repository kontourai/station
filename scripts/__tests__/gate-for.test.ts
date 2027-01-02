import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideOrchestrationTransferScope } from '../check-prepush-orchestration-transfer.mjs';
import { decideSdkBarrelScope } from '../check-prepush-sdk-barrel.mjs';
import { decideStaticGateScope } from '../check-prepush-static-gates.mjs';
import {
  gatePlan,
  gateReport,
  gateScopes,
  veritasGuidanceForPaths,
  veritasGuidanceRules,
} from '../gate-for.mjs';

// gate:for must stay a COMPOSER of the pre-push deciders, never a parallel
// encoding of their path lists — these tests therefore assert agreement with
// the deciders' own verdicts on representative surfaces, not hardcoded path
// knowledge of this test's own.

const baseSha = 'f'.repeat(40);

// Assertions read the plan and the rules as data (#2927): rewording a line
// of the report fails nothing here, while dropping a gate, a rule or a lane
// does.
const PRE_PUSH = readFileSync('.githooks/pre-push', 'utf8');
const SCRIPTS: Record<string, string> = JSON.parse(
  readFileSync('package.json', 'utf8'),
).scripts;

function hookChecks() {
  return PRE_PUSH.split('\n')
    .filter((line) => !/^\s*(?:#|echo\b)/.test(line))
    .flatMap((line) => {
      const wrapped =
        /^prepush_slotted_step pre-push:\S+ (scripts\/\S+\.mjs)$/.exec(line);
      if (wrapped) return [`node ${wrapped[1]}`];
      const match =
        /(npm run --silent \S+|node scripts\/\S+\.mjs(?: --\S+)*)/.exec(line);
      return match ? [match[1].replace('npm run --silent ', 'npm run ')] : [];
    });
}

function runJson(args: string[]) {
  const run = spawnSync('node', ['scripts/gate-for.mjs', '--json', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: run.status,
    stderr: run.stderr,
    plan: JSON.parse(run.stdout),
  };
}

describe('gate-for report', () => {
  it('routes conversation changes through the scanner classifier and prints its executable checks', () => {
    const changedPaths = ['scripts/conversation-surfaces.json'];
    const plan = gatePlan({ changedPaths, baseSha });
    expect(plan.conversationBoundaryCommands).toContain(
      'node scripts/conversation-boundary-gate.mjs',
    );
    expect(plan.conversationBoundaryCommands.join('\n')).toContain(
      'conversation-boundary-gate.test.ts',
    );
    const report = gateReport({ changedPaths, baseSha });
    for (const command of plan.conversationBoundaryCommands)
      expect(report).toContain(command);
    expect(
      gatePlan({ changedPaths: ['docs/README.md'], baseSha })
        .conversationBoundaryCommands,
    ).toEqual([]);
  });
  it.each([
    'src-server/services/orchestration/session-turn-boundary-binding.ts',
    'packages/monument/src/session-boundary.ts',
  ])(
    'shows the linked behavior check before a governed Session edit: %s',
    (path) => {
      const rules = veritasGuidanceRules([path]);
      const byId = new Map(rules.map((rule) => [rule.id, rule]));
      expect(byId.get('session-lifecycle-recovery-contract')).toMatchObject({
        enforcementLevel: 'Require',
      });
      // The behavior check the rule links, as an evidence-check id.
      expect(rules.flatMap((rule) => rule.evidenceCheckIds)).toContain(
        'session-transition-contract',
      );
      expect(
        byId.get('session-lifecycle-recovery-contract')?.mustDo.length,
      ).toBeGreaterThan(0);
      // The rendered briefing carries every selected rule.
      const guidance = veritasGuidanceForPaths([path]);
      for (const rule of rules) expect(guidance).toContain(rule.id);
    },
  );

  it('does not invent path guidance for an unrelated file', () => {
    // documentation-source-currentness is a repo-wide Guide, so every path
    // receives it; an unrelated file must receive nothing path-specific.
    const rules = veritasGuidanceRules([
      'docs/plans/issue-class-prevention.md',
    ]);
    expect(rules.map((rule) => rule.id)).toContain(
      'documentation-source-currentness',
    );
    expect(rules.filter((rule) => rule.enforcementLevel === 'Require')).toEqual(
      [],
    );
    expect(rules.flatMap((rule) => rule.evidenceCheckIds)).not.toContain(
      'session-transition-contract',
    );
  });

  it('marks every scoped gate as running for a surface that feeds all three, each a command the hook runs', () => {
    const scopes = gateScopes({
      changedPaths: [
        'src-ui/src/App.tsx',
        'packages/sdk/src/api.ts',
        'src-ui/src/styles/motion.css',
        'src-server/services/orchestration/orchestration-service.ts',
      ],
      baseSha,
    });
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(scope.runs, scope.name).toBe(true);
      expect(hookChecks(), scope.name).toContain(scope.command);
    }
  });

  it("marks every scoped gate skipped for a surface none of them reads, with the deciders' own reasons", () => {
    // Not text: a docs prose edit still feeds the static gates' vocabulary
    // scan, which the next test covers.
    const changedPaths = ['docs/assets/diagram.png'];
    const scopes = gateScopes({ changedPaths, baseSha });
    expect(scopes.filter((scope) => scope.runs)).toEqual([]);
    expect(scopes.map((scope) => scope.reason)).toEqual(
      [
        decideOrchestrationTransferScope,
        decideStaticGateScope,
        decideSdkBarrelScope,
      ].map((decide) => decide({ baseSha, changedPaths }).reason),
    );
  });

  it("names CI's full code-health command, which the hook no longer runs", () => {
    const plan = gatePlan({ changedPaths: ['src-server/a.ts'], baseSha });
    expect(plan.codeHealth.command).toBe(
      'node scripts/code-health-gate.mjs --base=$(git merge-base origin/main HEAD)',
    );
    expect(hookChecks().join('\n')).not.toContain('code-health');
    expect(
      gateReport({ changedPaths: ['src-server/a.ts'], baseSha }),
    ).toContain(plan.codeHealth.command);
  });

  it('reports the static gates as running for a docs-only text surface, because the vocabulary gate reads it', () => {
    const changedPaths = ['docs/guides/testing.md'];
    const scopes = gateScopes({ changedPaths, baseSha });
    expect(
      scopes.filter((scope) => scope.runs).map((scope) => scope.name),
    ).toEqual(['static gates (UI contracts, content)']);
    expect(decideStaticGateScope({ baseSha, changedPaths }).gates).toEqual([
      'station-vocabulary-gate',
    ]);
  });

  it('names the source-edit hook commands and a ladder of real commands', () => {
    const plan = gatePlan({ changedPaths: [], baseSha });
    expect(plan.everyPush.length).toBeGreaterThan(0);
    for (const { command } of plan.everyPush)
      expect(PRE_PUSH, command).toContain(
        command.replace('npm run ', 'npm run --silent '),
      );
    // Each runnable rung is a real package script; the rungs that are not
    // local commands (the merge queue, a manual dispatch) say so with null.
    const runnable = plan.ladder.filter((rung) => rung.command !== null);
    expect(runnable.map((rung) => rung.command)).toEqual(
      expect.arrayContaining([
        'npm run check:implementation',
        expect.stringContaining('test:changed'),
        expect.stringContaining('ci:fast'),
        expect.stringContaining('full:regression'),
      ]),
    );
    for (const { command } of runnable) {
      const script = /^npm run ([^ ]+)/.exec(command ?? '')?.[1];
      expect(script && Object.hasOwn(SCRIPTS, script), command ?? '').toBe(
        true,
      );
    }
  });

  it('reports exactly the commands the pre-push hook runs', () => {
    // Derived from the hook itself: every executed `npm run` or
    // `node scripts/...` line is either an every-push check or a scoped
    // gate. A check dropped from the report, or a hook step the report
    // never mentions, fails here. Setup steps that check nothing are named
    // here with their reason, so a new one is still a deliberate decision.
    const SETUP_STEPS = new Map([
      [
        'node scripts/lib/liveness-scale-resolve.mjs',
        'resolves the liveness factor the checks inherit (#3302); refuses only a malformed override',
      ],
      [
        'node scripts/lib/prepush-pass-record.mjs --begin',
        'ends the hook early only when these exact refs already passed every check from this same clean checkout (#6676); checks nothing itself',
      ],
      [
        'node scripts/lib/prepush-pass-record.mjs --record',
        'records that the hook reached its end (#6676); never refuses',
      ],
      [
        'node scripts/lib/local-verified-sha.mjs --check',
        'reuses a verified local exact-SHA Veritas readiness receipt for overlapping checks when HEAD, tree, base and working tree match; fails closed otherwise',
      ],
    ]);
    const hookCommands = hookChecks();
    for (const step of SETUP_STEPS.keys())
      expect(hookCommands, `setup step ${step} left the hook`).toContain(step);
    const plan = gatePlan({ changedPaths: [], baseSha });
    expect(hookCommands.length).toBeGreaterThan(0);
    expect(
      new Set(hookCommands.filter((command) => !SETUP_STEPS.has(command))),
    ).toEqual(
      new Set([
        ...plan.everyPush.map((check) => check.command),
        ...plan.scoped.map((scope) => scope.command),
      ]),
    );
  });

  it('with no base sha, every decider fails open to running by its own rule', () => {
    const scopes = gateScopes({
      changedPaths: ['docs/guides/testing.md'],
      baseSha: '',
    });
    // Deciders treat an unresolvable base as "cannot scope, so run" — the
    // report must reflect that, not soften it.
    expect(scopes.filter((scope) => !scope.runs)).toEqual([]);
  });

  it('accepts --base in both = and space form, and both scope the same branch', () => {
    const eq = runJson(['--base=HEAD']);
    const space = runJson(['--base', 'HEAD']);
    // The space form used to absorb the ref as a changed PATH and answer
    // "nothing applies" about a branch it never looked at — the one output a
    // scoping advisor must never emit.
    expect(space.plan).toEqual(eq.plan);
    expect(space.plan.changedPaths).not.toContain('HEAD');
  });

  it('refuses an unrecognized flag instead of treating it as a path', () => {
    const run = spawnSync('node', ['scripts/gate-for.mjs', '--bogus'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // The usage refusal (exit 2), naming the flag, and no report at all.
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--bogus');
    expect(run.stdout).toBe('');
  });

  it.each(['-h', '-j'])(
    'refuses the short flag %s the Veritas plan refuses',
    (flag) => {
      const run = spawnSync('node', ['scripts/gate-for.mjs', '--json', flag], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(flag);
      expect(run.stdout).toBe('');
    },
  );

  it('the npm entry point exists and reports on the explicit paths', () => {
    expect(SCRIPTS['gate:for']).toBe('node scripts/gate-for.mjs');
    const { status, plan } = runJson(['docs/guides/testing.md']);
    expect(status).toBe(0);
    expect(plan.changedPaths).toEqual(['docs/guides/testing.md']);
    expect(plan.guidance.map((rule: { id: string }) => rule.id)).toContain(
      'documentation-source-currentness',
    );
  });

  it('computes Veritas guidance in-process without npm on PATH and still rejects escaping paths', () => {
    const run = spawnSync(
      process.execPath,
      [
        'scripts/gate-for.mjs',
        '--json',
        'src-server/services/orchestration/session-turn-boundary-binding.ts',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: '' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    expect(run.status, run.stderr).toBe(0);
    const plan = JSON.parse(run.stdout);
    expect(plan.guidance.map((rule: { id: string }) => rule.id)).toContain(
      'session-lifecycle-recovery-contract',
    );
    expect(() => veritasGuidanceRules(['../outside-repo.ts'])).toThrow(
      'Plan paths must stay inside the repository',
    );
  });
});
