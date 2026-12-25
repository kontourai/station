/**
 * Repo Map contract test (Veritas 1.7).
 *
 * Replaces the retired scripts/veritas-report.mjs test. Its load-bearing
 * protection is route selection: runtime/server changes must keep selecting
 * the connected-agents behavioral suite (the move-to-test replacement proof
 * for the runtime-contracts family), and the required governance gate must
 * stay wired. See docs/strategy/veritas/migration-0.5-record.md.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- @kontourai/veritas ships untyped ESM
import { classifyNodes, loadRepoStandards } from '@kontourai/veritas';
import { describe, expect, it } from 'vitest';
import {
  codexHookFeatureFindings,
  codexPreEditHookFindings,
  findUnexecutableRoutedProofFamilyIds,
  runRepoGovernanceChecks,
} from '../proof-family-lane.mjs';

const rootDir = process.cwd();

function readJson(relativePath: string) {
  return JSON.parse(readFileSync(resolve(rootDir, relativePath), 'utf8'));
}

const repoMap = readJson('.veritas/repo-map.json');
const standards = loadRepoStandards(
  resolve(rootDir, '.veritas/repo-standards/default.repo-standards.json'),
);
const inventory = readJson(
  '.veritas/proof-families/repo-guardrails.families.json',
);
const claimStore = readJson('veritas.claims.json');
const packageJson = readJson('package.json');
const veritasReadme = readFileSync(
  resolve(rootDir, '.veritas/README.md'),
  'utf8',
);

interface EvidenceCheckRoute {
  nodeIds: string[];
  evidenceCheckIds: string[];
}

function routes(): EvidenceCheckRoute[] {
  return repoMap.evidence.evidenceCheckRoutes ?? [];
}

function routedCheckIdsFor(nodeId: string): string[] {
  return routes()
    .filter((route) => route.nodeIds.includes(nodeId))
    .flatMap((route) => route.evidenceCheckIds);
}

/**
 * The declared major for a dependency, resolved from whichever section holds
 * it and independent of `^`/`~`/exact pinning. Throws rather than returning a
 * sentinel when the dependency is absent, so a rename fails saying what is
 * missing instead of comparing `undefined`.
 */
function dependencyMajor(
  manifest: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  },
  name: string,
): number {
  const range =
    manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
  if (range === undefined)
    throw new Error(
      `${name} is in neither dependencies nor devDependencies of package.json`,
    );
  const major = /^[\^~]?(\d+)\./.exec(range)?.[1];
  if (major === undefined)
    throw new Error(`${name} version "${range}" has no leading major`);
  return Number(major);
}

describe('veritas repo map (1.5)', () => {
  it('maps files to the expected work areas', () => {
    const result = classifyNodes(
      [
        'src-server/routes/chat/chat.ts',
        'packages/sdk/src/index.ts',
        '.github/workflows/ci.yml',
        'tests/registry.spec.ts',
        'package.json',
      ],
      repoMap,
      rootDir,
    );

    expect(result.affectedNodes).toEqual(
      expect.arrayContaining([
        'product.src-server',
        'package.sdk',
        'delivery.github',
        'verification.tests',
        'governance.root-manifests',
      ]),
    );
    expect(result.unmatchedFiles).toEqual([]);
  });

  it('does not treat root-manifest prefixes as exact matches', () => {
    const result = classifyNodes(['package.json.backup'], repoMap, rootDir);
    expect(result.affectedNodes).toEqual([]);
    expect(result.unmatchedFiles).toEqual(['package.json.backup']);
  });

  it('keeps governance, style, documentation and hygiene required, verification-policy default-only', () => {
    // #2220: the style standard is a REQUIRED evidence check — the readiness
    // verdict carries the style standard, so a lint violation reads as
    // not-ready (owner-approved 2026-09-17, attested policy-change
    // policy-change-2026-09-18T03-59-57-595Z / -04-06-56-449Z).
    // documentation-truth is required since the documentation-maintenance
    // activation (owner-approved, attested
    // policy-change-2026-09-27T21-40-57-476Z-1d79d99785fc).
    expect(repoMap.evidence.requiredEvidenceCheckIds).toEqual([
      'repo-governance',
      'style-standard',
      'documentation-truth',
      'code-hygiene',
      'component-style-hygiene',
    ]);
    expect(repoMap.evidence.defaultEvidenceCheckIds).toContain(
      'repo-governance',
    );
    expect(repoMap.evidence.defaultEvidenceCheckIds).toContain(
      'verification-policy',
    );
    expect(repoMap.evidence.defaultEvidenceCheckIds).toContain(
      'style-standard',
    );
    expect(repoMap.evidence.requiredEvidenceCheckIds).not.toContain(
      'verification-policy',
    );
    expect(
      repoMap.evidence.evidenceChecks.find(
        (check: { id: string }) => check.id === 'verification-policy',
      ),
    ).toMatchObject({
      command: 'npm run verification:policy:gate',
      method: 'validation',
    });
    expect(veritasReadme).toContain('`verification-policy` (default)');
  });

  it('keeps generated evidence and external-tool artifacts in the Veritas 1.5 artifact root', () => {
    expect(repoMap.evidence.artifactDir).toBe('.kontourai/veritas/evidence');
    const externalArtifacts = repoMap.evidence.evidenceChecks
      .map(
        (check: { externalTool?: { artifactPath?: string } }) =>
          check.externalTool?.artifactPath,
      )
      .filter(Boolean);
    expect(externalArtifacts).not.toHaveLength(0);
    expect(
      externalArtifacts.every((path: string) =>
        path.startsWith('.kontourai/veritas/'),
      ),
    ).toBe(true);
  });

  it('keeps Veritas and Surface on compatible contracts and authors claim facets', () => {
    // Keep the reviewed root majors explicit: the next major bump must red
    // this migration tripwire. For #3683, Veritas 1's schema-5/facet output
    // and Station's Surface 6 reader were source-reviewed; Veritas keeps its
    // own Surface 2 dependency. This is not full runtime qualification.
    // The earlier Surface 2 -> 3 acknowledgement was station#4440.
    //
    // What it must NOT red on is where the dependency is declared or how it
    // is pinned. It went stale three ways at once: Veritas moved
    // devDependencies -> dependencies (which read back `undefined` and threw
    // before the Surface line was even reached), and Surface is pinned
    // EXACTLY, which is this repo's majority convention for Kontour siblings
    // (conduit, dispatch, flow, thread, ... are all exact). So resolve from
    // either section and compare the major, not the range syntax.
    expect(dependencyMajor(packageJson, '@kontourai/veritas')).toBe(1);
    expect(dependencyMajor(packageJson, '@kontourai/surface')).toBe(6);
    expect(claimStore.claims.length).toBeGreaterThan(0);
    for (const claim of claimStore.claims) {
      expect(claim.facet).toEqual(expect.any(String));
      expect(claim).not.toHaveProperty('surface');
    }
  });

  it('routes runtime server changes to connected-agents as replacement proof', async () => {
    const routed = routedCheckIdsFor('product.src-server');
    expect(routed).toEqual(['connected-agents']);
    // @ts-expect-error -- @kontourai/veritas ships untyped ESM
    const veritas = await import('@kontourai/veritas');
    const runtimePlan = veritas.resolveEvidenceCheckCommands({
      repoMapPath: resolve(rootDir, '.veritas/repo-map.json'),
      files: ['src-server/services/orchestration/session-lifecycle-module.ts'],
      rootDir,
    });
    expect(
      runtimePlan.evidenceChecks.map((check: { id: string }) => check.id),
    ).toContain('connected-agents');
  });

  it('keeps the installed Veritas edit hook singular and scoped while allowing other handlers', () => {
    const installed = readJson('.codex/hooks.json');
    expect(codexPreEditHookFindings(installed)).toEqual([]);
    const withUserHandler = structuredClone(installed);
    withUserHandler.hooks.PostToolUse = [
      { hooks: [{ type: 'command', command: 'user-owned-hook' }] },
    ];
    expect(codexPreEditHookFindings(withUserHandler)).toEqual([]);

    const duplicate = structuredClone(installed);
    duplicate.hooks.PreToolUse.push(duplicate.hooks.PreToolUse[0]);
    expect(codexPreEditHookFindings(duplicate)).toHaveLength(1);
    expect(codexPreEditHookFindings({ hooks: {} })).toHaveLength(1);
    expect(
      runRepoGovernanceChecks({
        codexHookConfig: duplicate,
        routeErrorEgressCheck: () => [],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'veritas-codex-preedit-hook',
          severity: 'block',
        }),
      ]),
    );
  });

  it('enables Codex project hooks through the tracked project config', () => {
    const config = readFileSync(resolve(rootDir, '.codex/config.toml'), 'utf8');
    expect(codexHookFeatureFindings(config)).toEqual([]);
    expect(
      codexHookFeatureFindings(`${config}\n[tools]\nview_image = true\n`),
    ).toEqual([]);
    expect(
      codexHookFeatureFindings('[features]\nhooks = false\n'),
    ).toHaveLength(1);
    expect(
      codexHookFeatureFindings('[features]\nhooks = true\nhooks = false\n'),
    ).toHaveLength(1);
    expect(
      runRepoGovernanceChecks({
        codexConfigToml: '[features]\nhooks = false\n',
        routeErrorEgressCheck: () => [],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'codex-project-hooks-enabled',
          severity: 'block',
        }),
      ]),
    );
  });

  it('keeps assertion-free proof families out of readiness routing', () => {
    expect(findUnexecutableRoutedProofFamilyIds(repoMap, inventory)).toEqual(
      [],
    );

    expect(routedCheckIdsFor('product.src-ui')).toEqual([]);
    expect(routedCheckIdsFor('package.sdk')).toEqual([]);
  });

  it('rejects a fault-injected assertion-free proof-family route', () => {
    const nonConformantRoute: EvidenceCheckRoute = {
      nodeIds: ['package.sdk'],
      evidenceCheckIds: ['architecture-boundaries'],
    };

    const nonConformantRepoMap = {
      ...repoMap,
      evidence: {
        ...repoMap.evidence,
        evidenceCheckRoutes: [nonConformantRoute],
      },
    };

    expect(
      findUnexecutableRoutedProofFamilyIds(nonConformantRepoMap, inventory),
    ).toEqual(['architecture-boundaries']);
    expect(
      runRepoGovernanceChecks({
        routeErrorEgressCheck: () => [],
        repoMap: nonConformantRepoMap,
        proofFamilyManifest: inventory,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'routed-proof-family-not-executable',
          severity: 'block',
        }),
      ]),
    );
  });

  it('uses only schema nodeIds on every route', () => {
    for (const route of routes()) {
      expect(route).not.toHaveProperty('componentIds');
      expect(route.nodeIds.length).toBeGreaterThan(0);
    }
  });

  it('only routes declared evidence checks', () => {
    const declared = new Set(
      repoMap.evidence.evidenceChecks.map((check: { id: string }) => check.id),
    );
    const referenced = [
      ...repoMap.evidence.requiredEvidenceCheckIds,
      ...repoMap.evidence.defaultEvidenceCheckIds,
      ...(repoMap.evidence.evidenceCheckRoutes ?? []).flatMap(
        (route: { evidenceCheckIds: string[] }) => route.evidenceCheckIds,
      ),
    ];
    for (const id of referenced) {
      expect(declared).toContain(id);
    }
  });

  it('declares the check-family inventory manifest', () => {
    expect(repoMap.evidence.evidenceInventoryManifests).toContain(
      '.veritas/proof-families/repo-guardrails.families.json',
    );
    expect(inventory.items.length).toBeGreaterThan(0);
    const repoGovernance = inventory.items.find(
      (item: { id: string }) => item.id === 'repo-governance',
    );
    expect(repoGovernance).toMatchObject({
      defaultDisposition: 'required',
      evidenceCheckId: 'repo-governance',
    });
  });

  it('keeps the migrated trust-contract requirements in repo standards', () => {
    const ruleIds = standards.rules.map((rule: { id: string }) => rule.id);
    expect(ruleIds).toEqual(
      expect.arrayContaining([
        'required-station-governance-artifacts',
        'ai-instruction-files-synced',
        'forbid-shared-root-imports',
        'brownfield-gap-log-present',
      ]),
    );
  });

  it('keeps every rule on the 1.5 enforcementLevel field and off the inert stage field', () => {
    // `stage` was never in veritas-repo-standards.schema.json, and
    // src/rules/result.mjs reads `enforcementLevel` alone — so a rule carrying
    // only `stage` is advisory no matter what it says, which is how
    // `"stage": "block"` rules sat unarmed from the 1.5 migration until
    // station#1561 caught it. A rule that reintroduces `stage` reads as armed
    // and is not, so assert the absence rather than trusting review.
    for (const rule of standards.rules as Record<string, unknown>[]) {
      expect(
        rule,
        `rule ${String(rule.id)} carries the inert stage field`,
      ).not.toHaveProperty('stage');
      expect(
        ['Observe', 'Guide', 'Require'],
        `rule ${String(rule.id)}`,
      ).toContain(rule.enforcementLevel);
    }
  });

  it('binds scoped issue-class rules to focused behavioral evidence', () => {
    for (const [id, checkId] of [
      ['session-lifecycle-recovery-contract', 'session-transition-contract'],
      ['bounded-background-work-contract', 'bounded-work-contract'],
    ]) {
      const rule = standards.rules.find(
        (candidate: { id: string }) => candidate.id === id,
      );
      expect(rule, `missing advisory rule ${id}`).toBeDefined();
      expect(rule.enforcementLevel).toBe('Require');
      expect(rule.kind).toBe('required-artifacts');
      expect(rule.evidenceCheckIds).toEqual([checkId]);
      expect(
        repoMap.evidence.evidenceChecks.some(
          (check: { id: string }) => check.id === checkId,
        ),
      ).toBe(true);
      expect(rule.explain.contextLinks).toContain(
        'docs/plans/issue-class-prevention.md',
      );
      expect(rule.match.artifacts.length).toBeGreaterThan(0);
      for (const artifact of rule.match.artifacts) {
        expect(
          existsSync(resolve(rootDir, artifact)),
          `${id} references missing artifact ${artifact}`,
        ).toBe(true);
      }
    }
    expect(veritasReadme).toContain('session-lifecycle-recovery-contract');
    expect(veritasReadme).toContain('bounded-background-work-contract');
  });

  it('keeps the delivery-conduct standards routable, and blocking only where attested', () => {
    // Enforcement level per rule is a human decision recorded by
    // `veritas attest policy-change`; this pins the current decision so a
    // promotion or demotion cannot land as an unreviewed config edit.
    // Two promoted on the station#1480 owner-approved plan; the other two are
    // held at Guide with per-rule reasons on that issue, and their date gate
    // is replaced by an evidence trigger recorded in each explain.summary.
    const expectedLevels: Record<string, string> = {
      'trust-surfaces-name-their-gaps': 'Require',
      'evidence-claims-anchor-to-executed-commands': 'Guide',
      'read-paths-join-exactly-and-never-write': 'Guide',
      'verification-conduct-sentinels-and-fault-injection': 'Require',
    };
    const deliveryRuleIds = Object.keys(expectedLevels);
    const byId = new Map<string, Record<string, unknown>>(
      standards.rules.map((rule: { id: string }) => [rule.id, rule]),
    );

    for (const id of deliveryRuleIds) {
      const rule = byId.get(id);
      expect(rule, `missing delivery-conduct rule ${id}`).toBeDefined();
      expect(rule?.enforcementLevel, `enforcement level for ${id}`).toBe(
        expectedLevels[id],
      );
      expect(rule?.classification).not.toBe('hard-invariant');
      // The routing key is also the deterministic check: every listed path
      // must exist, or `veritas explain --file` stops reaching agents.
      const artifacts = (rule?.match as { artifacts?: string[] })?.artifacts;
      expect(artifacts?.length ?? 0).toBeGreaterThan(0);
      for (const artifact of artifacts ?? []) {
        expect(
          existsSync(resolve(rootDir, artifact)),
          `${id} references missing artifact ${artifact}`,
        ).toBe(true);
      }
      // Each rule points at the protocol it codifies, and every pointer it
      // hands an agent has to resolve — a dead contextLink degrades the
      // just-in-time guidance silently.
      const contextLinks = (rule?.explain as { contextLinks?: string[] })
        ?.contextLinks;
      expect(contextLinks).toContain(
        'docs/strategy/multi-agent-delivery-protocol.md',
      );
      for (const link of contextLinks ?? []) {
        expect(
          existsSync(resolve(rootDir, link)),
          `${id} references missing contextLink ${link}`,
        ).toBe(true);
      }
    }
  });

  it('routes the delivery-conduct work areas to their existing lanes only', () => {
    // New work areas must reuse the lane their parent area already runs, so
    // naming a surface adds guidance without adding an evidence command.
    expect(routedCheckIdsFor('product.src-ui.trust-surfaces')).toEqual(
      routedCheckIdsFor('product.src-ui'),
    );
    expect(routedCheckIdsFor('product.src-server.evidence-services')).toEqual(
      routedCheckIdsFor('product.src-server'),
    );
  });

  it('classifies a trust surface and an evidence service into their work areas', () => {
    const result = classifyNodes(
      [
        'src-ui/src/components/trust/TrustPanel.tsx',
        'src-server/services/evidence/command-evidence-routing-policy.ts',
      ],
      repoMap,
      rootDir,
    );

    expect(result.affectedNodes).toEqual(
      expect.arrayContaining([
        'product.src-ui',
        'product.src-ui.trust-surfaces',
        'product.src-server',
        'product.src-server.evidence-services',
      ]),
    );
    expect(result.unmatchedFiles).toEqual([]);
  });
});

/**
 * Zone 1 byte stability.
 *
 * `policy-changes-require-attestation` binds HASHES of the protected standards,
 * so a change that alters their bytes invalidates the attestation even when it
 * alters no policy. #1787 did exactly that: a formatter sweep expanded
 * single-line JSON arrays in `.veritas/repo-standards/`, `veritas.claims.json`
 * and `.veritas/init-plans/explore.json`. All three remained semantically
 * identical — I verified by parsing both revisions and comparing — and
 * `veritas readiness` still went red on `main` for every contributor and every
 * agent, while `CLAUDE.md` instructs all of them to clear FAIL lines before
 * finishing (#1888).
 *
 * The formatter is the mechanism, so the formatter is where this is closed:
 * Zone 1 is excluded in `biome.json`. The test asks Biome itself, without
 * `--write`, whether it would touch each file. It does not pin the spelling of
 * the exclusion: a pinned one went red on `main` twice (#1930, #7016) after
 * Biome's own fix had reworded it, once with the protection intact.
 */
describe('Veritas protected standards are not formatter-owned', () => {
  // Biome answers for itself: `!!.veritas` and `!!.veritas/**` both exclude the
  // folder, and Biome's own fix rewrites the second into the first.
  const formatterIgnores = (path: string) => {
    const { status, stdout, stderr, error } = spawnSync(
      resolve(rootDir, 'node_modules/.bin/biome'),
      ['format', path],
      { cwd: rootDir, encoding: 'utf8', windowsHide: true },
    );
    if (error) throw error;
    const output = `${stdout}${stderr}`;
    if (/paths were provided but ignored/.test(output)) return true;
    expect(output, `Biome did not read ${path} (exit ${status})`).toMatch(
      /Checked 1 file/,
    );
    return false;
  };

  it.each([
    // The Zone 1 list from .veritas/GOVERNANCE.md. AGENTS.md and CLAUDE.md are
    // omitted deliberately: they are Markdown the formatter does not rewrite in
    // a hash-breaking way, and excluding them would stop lint:check reading
    // them at all.
    '.veritas/repo-map.json',
    '.veritas/repo-standards/default.repo-standards.json',
    'veritas.claims.json',
  ])('Biome leaves %s alone', (path) => {
    expect(existsSync(resolve(rootDir, path))).toBe(true);
    expect(formatterIgnores(path)).toBe(true);
  });

  it('Biome still formats an ordinary file', () => {
    expect(formatterIgnores('biome.json')).toBe(false);
  });
});
