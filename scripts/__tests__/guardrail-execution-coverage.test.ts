/**
 * Every gate `verify:static:raw`, the docs-truth lanes, and
 * `verification:policy:gate` compose is accounted for by name.
 *
 * ## Why an exact-set assertion and not a grep
 *
 * The classification that motivated `guardrail-process-boundary.test.ts` was
 * a heuristic: "some test names this script inside a spawn call." Heuristics
 * drift in both directions — a loose one counted seven gates as executed that
 * were only ever *imported*, and a tight one dropped five that really are
 * spawned. A number produced that way is not a property anything computes.
 *
 * So this file does not re-run the heuristic. It derives the gate set from
 * the package-script graph and requires an exact partition: every gate is in
 * exactly one bucket, and every bucket entry is a real gate. A gate joining
 * `verify:static:raw` fails here until someone says how it is executed under
 * test — including by saying, with a reason, that it is not.
 *
 * That is the point. The defect this closes was never "a gate is untested";
 * it was that nothing anywhere could tell you which gates were.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// The aggregate runner spawns its lanes through `npm run`, so the walk
// below cannot see through it. Seeding from the runner's OWN exported
// catalog rather than a hand-typed copy is what stops a lane added there
// from being silently excluded from the derivation — a hand-typed list was
// already two short of it.
import { DOCS_TRUTH_GATE_LANES } from '../docs-truth-gate-aggregate.mjs';
import { INDEPENDENT_GATES } from '../independent-gates.mjs';

/**
 * Walk the package-script graph from `verify:static:raw`, collecting every
 * `node`/`tsx scripts/*.mjs` invocation. `npm run <x>` recurses; anything
 * else is a leaf command.
 *
 * Leaves the gate regex does NOT match are collected too, and asserted
 * against below. Without that, a composition shape the regex cannot see —
 * `node --enable-source-maps scripts/x.mjs`, `node ./scripts/x.mjs`,
 * `bash scripts/x.sh`, `pnpm run`, `npm exec` — makes a gate vanish from the
 * derivation entirely, and the exact-set assertion agrees with itself about
 * a set that is missing it. A count floor cannot notice that; only naming
 * every leaf can.
 */
function walkPackageScripts(): { gates: string[]; unmatchedLeaves: string[] } {
  const scripts: Record<string, string> = JSON.parse(
    readFileSync('package.json', 'utf8'),
  ).scripts;
  const gates = new Set<string>();
  const unmatchedLeaves = new Set<string>();
  const seen = new Set<string>();
  const GATE = /(?:^|\s)(?:node|tsx)\s+scripts\/([A-Za-z0-9._-]+\.(?:mjs|ts))/g;
  const walk = (entry: string) => {
    if (seen.has(entry) || scripts[entry] === undefined) return;
    seen.add(entry);
    for (const [group, members] of Object.entries(INDEPENDENT_GATES)) {
      if (entry === group) {
        expect(scripts[entry]).toBe(
          `node scripts/independent-gates.mjs ${group}`,
        );
        for (const member of members) walk(member);
      }
    }
    for (const segment of scripts[entry]
      .split(/&&|\|\||;|\n/)
      .map((part) => part.trim())
      .filter(Boolean)) {
      const nested = segment.match(/^npm run ([A-Za-z0-9:._-]+)/);
      if (nested) {
        walk(nested[1]);
        continue;
      }
      // The slot runner executes the named script as its child, not itself
      // as a policy gate. Keep unknown wrapper shapes visible as leaves.
      const wrapped =
        /^node scripts\/heavy-check-slot\.mjs\s+\S+\s+(scripts\/[A-Za-z0-9._-]+\.(?:mjs|ts))(?:\s|$)/.exec(
          segment,
        );
      const command = wrapped ? `node ${wrapped[1]}` : segment;
      GATE.lastIndex = 0;
      let matched = false;
      for (const match of command.matchAll(GATE)) {
        gates.add(match[1]);
        matched = true;
      }
      if (!matched) unmatchedLeaves.add(segment);
    }
  };
  walk('verify:static:raw');
  for (const lane of DOCS_TRUTH_GATE_LANES) walk(lane.script);
  // The required Windows portable-floor job runs this chain on its own
  // (.github/workflows/windows-pr-verification.yml). Before it was seeded
  // here, type-laundering-gate.mjs sat outside the partition while its entry
  // check made it a silent no-op on Windows.
  walk('verification:policy:gate');
  return {
    gates: [...gates].sort(),
    unmatchedLeaves: [...unmatchedLeaves].sort(),
  };
}

/**
 * Executed as a child process against a known-bad fixture tree AND a clean
 * control, in `guardrail-known-bad-fixtures.test.ts` (station#1555).
 */
const KNOWN_BAD_FIXTURES_SUITE = [
  'check-dist-freshness.mjs',
  'mobile-css-ratchet.mjs',
  'noun-consistency-gate.mjs',
  'shell-conformance-ratchet.mjs',
  'state-primitives-ratchet.mjs',
];

/** Same, in `guardrail-process-boundary.test.ts`. */
const PROCESS_BOUNDARY_FIXTURES = [
  'a11y-ratchet.mjs',
  'accent-foreground-ratchet.mjs',
  'builder-delivery-viewer-import-gate.mjs',
  'check-markdown-links.mjs',
  'check-mobile-permissions.mjs',
  'claim-fixture-ratchet.mjs',
  'docs-reference-gate.mjs',
  'focus-visible-ratchet.mjs',
  'font-origin-ratchet.mjs',
  'knowledge-kit-import-gate.mjs',
  'responsive-surface-ratchet.mjs',
  'station-vocabulary-gate.mjs',
  'unsaved-guard-gate.mjs',
];

/**
 * Run against this repo by `guardrail-process-boundary.test.ts`, which proves
 * the accept path and (for the silent ones) that the gate reaches its own
 * inputs — not the rejection path. Weaker, and recorded as such.
 */
const PROCESS_BOUNDARY_ACCEPT_RUNS = [
  'agent-plugin-validators-gate.mjs',
  'channel-ports.mjs',
  'coding-composition-inventory-gate.mjs',
  'dependency-lifecycle-workflow-gate.mjs',
  'examples-conformance.mjs',
  'generate-issue-lifecycle-reference.mjs',
  'just-interface.mjs',
  'label-manifest.mjs',
  'motion-contract-ratchet.mjs',
  'native-platform-boundary.mjs',
  'node-runtime-contract.mjs',
  'product-version.mjs',
  'public-contribution-surfaces.mjs',
  'public-doc-contract-examples.mjs',
  'public-docs-hygiene.mjs',
  'release-platform-matrix.mjs',
  'stored-path-expansion-guard.mjs',
  'test-fixture-policy.mjs',
];

/**
 * Gates a test outside these two suites already runs as a child process. The
 * named file is checked below for the script name and a child-process call —
 * a text check, which is why it is a pin on this declaration rather than the
 * proof itself. The proof is the named test.
 */
const EXECUTED_BY_OWN_TEST: ReadonlyArray<readonly [string, string]> = [
  [
    'proof-repo-guardrails.mjs',
    'scripts/__tests__/proof-repo-guardrails-fail-closed.test.ts',
  ],
  [
    'architecture-ratchet.mjs',
    'scripts/__tests__/architecture-ratchet.test.ts',
  ],
  [
    'check-durability-provider-branches.mjs',
    'scripts/__tests__/durability-provider-branches.test.ts',
  ],
  [
    'component-style-hygiene.mjs',
    'scripts/__tests__/component-style-hygiene.process.test.ts',
  ],
  [
    'conversation-boundary-gate.mjs',
    'scripts/__tests__/conversation-boundary-gate.test.ts',
  ],
  ['run-biome.mjs', 'scripts/__tests__/run-biome.process.test.ts'],
  ['cli-doc-parity.mjs', 'scripts/__tests__/cli-doc-parity.test.ts'],
  ['cli-mcp-parity.mjs', 'scripts/__tests__/cli-mcp-parity.test.ts'],
  [
    'feature-preview-docs-check.mjs',
    'scripts/__tests__/feature-preview-docs-check.test.ts',
  ],
  [
    'generate-metric-reference.mjs',
    'scripts/__tests__/metric-reference.test.ts',
  ],
  [
    'install-script-generated.mjs',
    'scripts/__tests__/install-script-generated.test.ts',
  ],
  [
    'dependency-lifecycle.mjs',
    'scripts/__tests__/version-packages-lock.test.ts',
  ],
  [
    'dialog-surface-class-guard.mjs',
    'scripts/__tests__/dialog-surface-class-guard.test.ts',
  ],
  ['docs-index.mjs', 'scripts/__tests__/docs-index-reachability.test.ts'],
  // Reached through `docs:foundations:test`, which is a docs-truth lane.
  [
    'run-focused-tests.mjs',
    'scripts/__tests__/vitest-worktree-exclusion.test.ts',
  ],
  [
    'evidence-check-execution-gate.mjs',
    'scripts/__tests__/evidence-check-execution-gate.test.ts',
  ],
  [
    'lazy-boundary-ratchet.mjs',
    'scripts/__tests__/lazy-boundary-ratchet.test.ts',
  ],
  ['button-cap-ratchet.mjs', 'scripts/__tests__/button-cap-ratchet.test.ts'],
  [
    'monument-import-boundary-gate.mjs',
    'scripts/__tests__/monument-import-boundary-gate.test.ts',
  ],
  ['lockfile-sync-gate.mjs', 'scripts/__tests__/version-packages-lock.test.ts'],
  ['random-uuid-guard.mjs', 'scripts/__tests__/random-uuid-guard.test.ts'],
  ['repo-docs-hygiene.mjs', 'scripts/__tests__/repo-docs-hygiene.test.ts'],
  [
    'sdk-error-message-ratchet.mjs',
    'scripts/__tests__/sdk-error-message-ratchet.test.ts',
  ],
  [
    'supported-engines-doc-check.mjs',
    'scripts/__tests__/supported-engines-doc-check.test.ts',
  ],
  ['whats-new-page.mjs', 'scripts/__tests__/whats-new-page.test.ts'],
  [
    'test-import-existence-gate.mjs',
    'scripts/__tests__/test-import-existence-gate.test.ts',
  ],
  [
    'test-path-import-gate.mjs',
    'scripts/__tests__/test-path-import-gate.test.ts',
  ],
  [
    'test-temp-dir-ratchet.mjs',
    'scripts/__tests__/test-temp-dir-ratchet.test.ts',
  ],
  [
    'type-laundering-gate.mjs',
    'scripts/__tests__/type-laundering-gate.process.test.ts',
  ],
  ['source-size-ratchet.mjs', 'scripts/__tests__/source-size-ratchet.test.ts'],
  ['ui-copy-length.mjs', 'scripts/__tests__/ui-copy-length.process.test.ts'],
  ['ui-copy-style.mjs', 'scripts/__tests__/ui-copy-style.process.test.ts'],
  ['ui-css-slop.mjs', 'scripts/__tests__/ui-css-slop.process.test.ts'],
  [
    'ui-glyph-coverage-ratchet.mjs',
    'scripts/__tests__/ui-glyph-coverage-gate.cli.test.ts',
  ],
  [
    'windows-hide-ratchet.mjs',
    'scripts/__tests__/windows-hide-ratchet.test.ts',
  ],
];

/**
 * Gates no test executes, each with the reason. This list is the honest gap,
 * not a backlog marker: every entry names a cost or a dependency that made a
 * process-boundary case worth less than it cost. Shrinking it is welcome;
 * growing it silently is what the exact-set assertion prevents.
 */
const NOT_EXECUTED: ReadonlyArray<readonly [string, string]> = [
  [
    'check-provider-protocol-schemas.mjs',
    'provider-protocol-schemas.test.ts exercises acceptance and rejection through the same verifier in-process',
  ],
  [
    'agent-runtime-import-boundary-gate.mjs',
    'agent-runtime-import-boundary-gate.test.ts proves scanner acceptance and Station-coupling refusal in-process; it does not execute the CLI entry point as a child process',
  ],
  [
    'actionlint-gate.mjs',
    'shells out to the external `actionlint` binary, which is not a repository dependency; a run without it proves the shim, not the gate',
  ],
  [
    'check-kontour-dependency-drift.ts',
    'a TypeScript entry point invoked through tsx, so a `node scripts/...` child would not reach it',
  ],
  [
    'ui-message-gate.mjs',
    'check-ui-messages.test.ts exercises parser failures, catalog integrity and missing translations in-process. A CLI run would repeat the full interface scan from the static gates.',
  ],
  [
    'gen-settings-registry.ts',
    'a TypeScript entry point invoked through tsx; its --check verdict is proven in-process by gen-settings-registry.test.ts (stale, missing, current), which is stronger than a process-boundary accept run would be',
  ],
  [
    'independent-gates.mjs',
    'its production catalog and multiple failure reporting are exercised by npm-lane-aggregate.test.ts without recursively running the entire policy suite',
  ],
  [
    'docs-truth-gate-aggregate.mjs',
    'spawns twelve `npm run` lanes; executing it under test would run most of this table again as grandchildren',
  ],
  [
    'generate-runtime-conformance.mjs',
    'invoked through tsx and writes generated conformance output; --check still resolves the generator, not a gate decision',
  ],
  [
    'product-law-gate.mjs',
    'runs a focused vitest child per product law (~14s here); executing it under test would run those law suites again as grandchildren. Its exit-code contract is proven in-process by product-laws.test.ts',
  ],
  [
    'prepare-verify-static.mjs',
    'a mutating preparation step that rebuilds packages/connect/dist and packages/cli/dist, not a gate with a verdict',
  ],
  [
    'verification-policy-gate.mjs',
    'silent on the accept path, so an accept run would need a broken-tree probe, and the gate imports most of the verification manifests (prepush, impact, resource, e2e); its rules are proven in-process by verification-policy-gate.test.ts. Follow-up: a process-boundary case',
  ],
  [
    'typecheck-aggregate.mjs',
    'runs twelve tsc lanes (~25s here); run-ci-fast.test.ts pins its command, and the lanes are covered by typecheck:scripts',
  ],
];

describe('every gate the static and policy chains compose is accounted for', () => {
  const { gates: derived, unmatchedLeaves } = walkPackageScripts();

  it('reaches the far end of the chain', () => {
    // Not a count floor. A floor cannot notice a handful of gates vanishing,
    // which is the exact shape the leaf assertion below exists to catch; and
    // it is redundant against the partition, since a walk that stopped early
    // yields a `derived` the classified set no longer equals. What is worth
    // pinning is that the walk reaches BOTH ends: the first gate the chain
    // names and the last.
    expect(derived).toContain('a11y-ratchet.mjs');
    expect(derived).toContain('typecheck-aggregate.mjs');
    // Reached only through the docs-truth aggregate's own lane catalog, so
    // this is also the pin that the seed comes from that catalog.
    expect(derived).toContain('check-markdown-links.mjs');
    // Reached only through the `verification:policy:gate` seed.
    expect(derived).toContain('type-laundering-gate.mjs');
  });

  it('accounts for every leaf the gate pattern does not match', () => {
    // The derivation is a regex over shell text, and a shape it cannot see is
    // a gate that silently leaves the set — after which the exact partition
    // below agrees with itself about an incomplete world. So every leaf that
    // is not a gate invocation must be one of the two things the chain
    // legitimately ends in, named here. `node --flag scripts/x.mjs`,
    // `node ./scripts/x.mjs`, `bash scripts/x.sh`, `pnpm run x` and
    // `npm exec x` all fail this rather than vanishing.
    const ALLOWED_LEAF = /^(?:npx\s+)?(?:biome check|vitest run)\s/;
    const unexpected = unmatchedLeaves.filter(
      (leaf) => !ALLOWED_LEAF.test(leaf),
    );
    expect(
      unexpected,
      'a composed leaf command is neither a `node|tsx scripts/<name>` gate nor a biome/vitest invocation; if it is a gate, the derivation regex cannot see it',
    ).toEqual([]);
    // And the leaf set is non-empty, so a walk that collected nothing cannot
    // pass this by having nothing to reject.
    expect(unmatchedLeaves.length).toBeGreaterThan(0);
  });

  it('partitions that set exactly — no gate unclassified, no entry invented', () => {
    const classified = [
      ...KNOWN_BAD_FIXTURES_SUITE,
      ...PROCESS_BOUNDARY_FIXTURES,
      ...PROCESS_BOUNDARY_ACCEPT_RUNS,
      ...EXECUTED_BY_OWN_TEST.map(([script]) => script),
      ...NOT_EXECUTED.map(([script]) => script),
    ].sort();
    // Both directions in one assertion: a new gate in the chain shows up as a
    // missing entry, and a renamed or deleted gate shows up as an extra one.
    expect(classified).toEqual(derived);
    // And the buckets are disjoint, so a gate cannot be counted twice into
    // an accidental match.
    expect(new Set(classified).size).toBe(classified.length);
  });

  it('every gate delegated to its own test names that gate in a child-process call', () => {
    for (const [script, testFile] of EXECUTED_BY_OWN_TEST) {
      const source = readFileSync(testFile, 'utf8');
      expect(source, `${testFile} does not name ${script}`).toContain(script);
      expect(source, `${testFile} starts no child process`).toMatch(
        /spawnSync|execFileSync|execFile\(|spawn\(/,
      );
    }
  });

  it('every recorded gap carries a reason', () => {
    for (const [script, reason] of NOT_EXECUTED) {
      expect(script).toMatch(/\.(mjs|ts)$/);
      expect(reason.length, `${script} has a token reason`).toBeGreaterThan(40);
    }
  });
});
