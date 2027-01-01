/**
 * Pre-push scope guard for the cheap `verify:static` gates.
 *
 * The UI-contract ratchets (motion-contract, a11y, focus-visible,
 * state-primitives, shell-conformance, responsive-surface, lazy-boundary),
 * the content gates (noun-consistency, station-vocabulary,
 * coding-composition-inventory), and the cross-package random-uuid-guard
 * (station#1137) all live in `verify:static`, which is composed only by
 * `full:regression`, which CI runs only on push-to-main or
 * `workflow_dispatch`. Pull requests get `ci:fast`, which by design never runs
 * broad static verification. So nothing evaluates a candidate diff against any
 * of them until it is already on main.
 *
 * The consequence: a ratchet fails on whoever gates next, never on whoever
 * added the violation. Observed twice in one day
 * (2026-08-18): 3af6c1820 added `animation: … 1.2s ease-in-out` and 6600ad8b8
 * added `transition: … 0.15s`, each putting motion-contract over its ceiling
 * on main. A third, f6aa6568d, added a file the coding-composition inventory
 * did not declare. Each was found only when an unrelated branch tried to take
 * a completion receipt and inherited a red main (#3208).
 *
 * This adds no new opinion about motion, accessibility, or shells. It decides
 * one thing — does this push change anything these ratchets read — and then
 * delegates to the existing scripts, so the counts, the ceilings, and the
 * remedies all keep coming from one voice.
 *
 * Cost, measured on this repo: 8.6s for the twenty-two gates listed before
 * #2333 added `test-path-import-gate` (~1.5s alone, not re-measured together). Most are
 * under 500ms each; `a11y` is ~5s of that because it runs its own biome pass,
 * and `ui-glyph-coverage` (~0.7s) and `stored-path-expansion` (~0.6s) are the
 * next slowest. A push that changes only text outside the roots below (docs,
 * workflows, Rust) pays for `station-vocabulary-gate` alone (~3s), because
 * that gate scans every tracked text file; a push that changes no text file
 * pays nothing.
 *
 * When the scope cannot be computed the gate runs anyway: "I could not look"
 * must not resolve to the same answer as "nothing changed"
 * (docs/guides/code-quality.md, "a default that decides").
 */

import { spawnSync } from 'node:child_process';
import { changedPathsSince, describeMatches } from './lib/change-scope.mjs';
import { resolveRef } from './lib/git-ref.mjs';
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { PREPUSH_FINDING_EXIT } from './lib/prepush-verdict.mjs';
import { isVocabularyTextFile } from './station-vocabulary-gate.mjs';

const BASE_REF = process.env.STATION_BASE_REF ?? 'origin/main';

/**
 * The ratchets this guard runs, in ascending cost so a cheap failure reports
 * before an expensive one starts. Each is the same script `verify:static`
 * composes — this file never reimplements a count.
 */
export const PREPUSH_STATIC_GATES = Object.freeze([
  'lazy-boundary-ratchet',
  'focus-visible-ratchet',
  'responsive-surface-ratchet',
  'mobile-css-ratchet',
  'coding-composition-inventory-gate',
  'noun-consistency-gate',
  'check-provider-protocol-schemas',
  'architecture-ratchet',
  'source-size-ratchet',
  // 'rename-inventory' retired at the 2026-08-28 public reset: a denylist in
  // a public repo publishes its own denylist. The competitor-name policy
  // lives in docs/cape.md; no replacement name gate by design.
  'motion-contract-ratchet',
  'shell-conformance-ratchet',
  'state-primitives-ratchet',
  'station-vocabulary-gate',
  'random-uuid-guard',
  'dialog-surface-class-guard',
  'agent-plugin-validators-gate',
  // #2067: fails when a handler returns plugin identity and no disposition is
  // recorded for it. The family was found incomplete twice by review; this is
  // what computes the promise the inventory makes.
  'plugin-identity-enumeration-scan',
  // #2096: these seven were in `gate:ui-contracts` and not here, so a lane
  // could run this gate, read a clean result, and still be refused by the
  // Windows portable floor on a ratchet it had no local way to run. It cost
  // epic #2058 two round trips — accent-foreground on #2080, and
  // stored-path-expansion on #2095 — each a real finding the lane could not
  // see. `covers every gate the CI UI-contract chain runs` now derives the
  // comparison rather than trusting this list to stay synced by hand.
  'claim-fixture-ratchet',
  'sdk-error-message-ratchet',
  'accent-foreground-ratchet',
  'font-origin-ratchet',
  'unsaved-guard-gate',
  'stored-path-expansion-guard',
  'ui-glyph-coverage-ratchet',
  // #2333: ~1.5s. CodeQL and the iOS classifier skip test paths on the
  // premise that no product module imports one; this computes that premise.
  // It also runs in `gate:workflows` (ci:fast); listed here so a pre-push and
  // `gate:for` surface it on the change that breaks it.
  'test-path-import-gate',
  // #2343: ~0.3s, no build. Every example that ships TypeScript must be in a
  // project `typecheck:examples` compiles. It ran only in `gate:platform`,
  // so an uncovered example was found in the merge queue.
  'examples-conformance',
  // #3045: ~2s — it parses every UI .tsx file with the TypeScript compiler
  // rather than matching text, so it sits with the slower gates.
  'button-cap-ratchet',
  'component-style-hygiene',
  // A few seconds each on an idle machine: a TypeScript AST over src-ui copy
  // (ui-copy-length, ui-copy-style) and a declaration scan of src-ui
  // stylesheets (ui-css-slop). Each fails only on growth.
  'ui-copy-length',
  'ui-copy-style',
  'ui-css-slop',
  // ~4s: TypeScript AST over every file that mentions child_process; fails
  // only on growth. Also in `verification:policy:gate` (ci:fast); listed here
  // so the push that adds a launch without windowsHide is the one refused.
  'windows-hide-ratchet',
  'a11y-ratchet',
]);

/**
 * Source roots these ratchets read. `a11y` scans the whole `lint:check` set,
 * which is why this is broader than the UI build's inputs; the rest are
 * `src-ui`-scoped. Their own scripts and baselines count as inputs too — a
 * ceiling edit changes the verdict without touching a source file. `docs/ui/`
 * holds the reviewed exception inventories the focus-visible,
 * responsive-surface and accent-foreground ratchets read.
 */
export const STATIC_GATE_INPUT_PREFIXES = Object.freeze([
  'src-ui/',
  'src-server/',
  'src-shared/',
  'packages/',
  'tests/',
  'examples/',
  'scripts/',
  'schemas/agent-plugins/',
  'docs/ui/',
  'docs/architecture/modules/',
  'config/protocol-schemas/',
]);

/**
 * Single files these gates read. The root manifest names the
 * `typecheck:examples` chain that examples-conformance checks coverage
 * against, so editing it alone can uncover an example. `biome.json` decides
 * whether the a11y preset the a11y ratchet counts is enabled at all, and
 * font-origin-ratchet scans the desktop shell's `tauri.conf.json` CSP.
 */
const STATIC_GATE_INPUT_FILES = Object.freeze([
  'package.json',
  'pnpm-lock.yaml',
  'docs/architecture/module-map.md',
  'docs/glossary.md',
  'biome.json',
  'src-desktop/tauri.conf.json',
]);

/**
 * The one gate whose inputs are wider than the roots above: it scans every
 * tracked text file, so docs, workflow, Rust and root-manifest edits feed it
 * and nothing else here. It is scoped separately so those pushes run the one
 * gate that reads them rather than all of them, or none.
 */
const VOCABULARY_GATE = 'station-vocabulary-gate';
const VOCABULARY_ONLY_GATES = Object.freeze([VOCABULARY_GATE]);

/** Does one repo-relative path feed any of these gates? */
export function isStaticGateInput(path) {
  const normalized = String(path).replaceAll('\\', '/');
  if (!normalized) return false;
  if (STATIC_GATE_INPUT_FILES.includes(normalized)) return true;
  // Trailing slashes are load-bearing: `src-ui/` must not match `src-uix/`.
  return STATIC_GATE_INPUT_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

export function staticGateInputs(paths) {
  return paths.filter((path) => isStaticGateInput(path));
}

/** Changed paths only the vocabulary gate reads: any tracked text file. */
function vocabularyGateInputs(paths) {
  return paths.filter((path) =>
    isVocabularyTextFile(String(path).replaceAll('\\', '/')),
  );
}

/**
 * `run: false` is only ever returned when the scope was computed AND
 * contained nothing these ratchets read. `gates` names what a run executes:
 * every gate when a shared input changed (or the scope is unknown), the
 * vocabulary gate alone when the only changes are text outside those inputs.
 */
export function decideStaticGateScope({ baseSha, changedPaths }) {
  if (!baseSha) {
    return {
      run: true,
      matched: [],
      gates: PREPUSH_STATIC_GATES,
      reason: `no ${BASE_REF} ref here, so this push cannot be scoped; running rather than assuming`,
    };
  }
  const matched = staticGateInputs(changedPaths);
  if (matched.length > 0) {
    return {
      run: true,
      matched,
      gates: PREPUSH_STATIC_GATES,
      reason: `this branch changes ${matched.length} gate input(s): ${describeMatches(matched)}`,
    };
  }
  const vocabularyOnly = vocabularyGateInputs(changedPaths);
  if (vocabularyOnly.length > 0) {
    return {
      run: true,
      matched: vocabularyOnly,
      gates: VOCABULARY_ONLY_GATES,
      reason: `this branch changes ${vocabularyOnly.length} text file(s) that only ${VOCABULARY_GATE} reads: ${describeMatches(vocabularyOnly)}`,
    };
  }
  return {
    run: false,
    matched,
    gates: [],
    reason: `none of the ${changedPaths.length} path(s) this branch changes feed one of these gates`,
  };
}

function runRatchet(name) {
  const result = spawnSync('node', [`scripts/${name}.mjs`], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status === null)
    throw new Error(
      `${name} did not complete: ${result.signal ?? 'missing exit status'}`,
    );
  return result.status;
}

/**
 * Deliberately does not restate the counts or ceilings — each ratchet has
 * already printed its own, and duplicating them here would let the two drift.
 */
export function failureNote(failed) {
  return [
    '',
    `FAIL: ${failed.length} static gate(s) did not pass, so this push is refused:`,
    ...failed.map((name) => `  - ${name}`),
    '',
    'Each printed its own counts, ceilings, and remedy above. Reproduce with:',
    '',
    ...failed.map((name) => `  node scripts/${name}.mjs`),
    '',
    'These run here rather than only in full:regression so the failure lands on',
    'the change that caused it, not on whoever gates next (#3208).',
    '',
  ].join('\n');
}

async function main() {
  const baseSha = resolveRef(BASE_REF);
  const decision = decideStaticGateScope({
    baseSha,
    changedPaths: baseSha ? changedPathsSince(baseSha) : [],
  });

  if (!decision.run) {
    console.log(`Static gates: skipped — ${decision.reason}.`);
    return;
  }

  const noReuse =
    process.env.STATION_PREPUSH_NO_REUSE === '1' ||
    process.env.STATION_PREPUSH_NO_REUSE === 'true';
  const verifiedSet = noReuse
    ? new Set()
    : new Set(
        String(process.env.STATION_VERITAS_VERIFIED_CHECKS ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      );
  const gatesToRun = decision.gates.filter((name) => !verifiedSet.has(name));
  const reusedCount = decision.gates.length - gatesToRun.length;
  if (gatesToRun.length === 0) {
    console.log(
      `Static gates: skipped — all ${decision.gates.length} required gate(s) already verified by Veritas receipt.`,
    );
    return;
  }

  console.log(
    `Static gates: checking — ${decision.reason}.${reusedCount > 0 ? ` (${reusedCount} gate(s) reused from Veritas receipt)` : ''}`,
  );
  if (!(await holdHeavyCheckSlotForProcess('pre-push:static-gates'))) {
    process.exitCode = 1;
    return;
  }
  const failed = gatesToRun.filter((name) => runRatchet(name) !== 0);
  if (failed.length > 0) {
    console.error(failureNote(failed));
    process.exitCode = PREPUSH_FINDING_EXIT;
  }
}

if (invokedDirectly(import.meta.url)) await main();
