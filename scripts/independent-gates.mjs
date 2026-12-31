import { resolveGateConcurrency } from './lib/gate-concurrency.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { runLanesWithExitCode } from './lib/npm-lane-aggregate.mjs';

// These checks share no prerequisites within a group. Run them with bounded
// parallelism while preserving catalog-order reporting, full failure output,
// and the first failing exit code in catalog order.
export const INDEPENDENT_GATES = {
  'verification:policy:gate': [
    'verification:policy:check',
    'product-law:gate',
    'test-temp-dir:ratchet',
    'windows-hide:ratchet',
    'type-laundering:gate',
    'conversation-boundary:gate',
    'durability:provider-branch:gate',
    'architecture:ratchet',
    'providers:protocol:check',
    'proof:repo-guardrails',
    'test:fixtures:guard',
  ],
  'gate:ui-contracts': [
    'unsaved-guard:gate',
    'state-primitives:ratchet',
    'source-size:ratchet',
    'mobile-css:ratchet',
    'motion-contract:ratchet',
    'responsive-surface:ratchet',
    'focus-visible:ratchet',
    'accent-foreground:ratchet',
    'shell-conformance:ratchet',
    'a11y:ratchet',
    'claim-fixture:ratchet',
    'font-origin:ratchet',
    'ui-glyph-coverage:ratchet',
    'lazy-boundary:ratchet',
    'button-cap:ratchet',
    'sdk-error-message:ratchet',
    'random-uuid:guard',
    'dialog-surface-class:guard',
    'stored-path-expansion:guard',
    'lint:component-style',
    'ui-copy-length:ratchet',
    'ui-copy-style:ratchet',
    'ui-css-slop:ratchet',
  ],
  'gate:platform': [
    'knowledge-kit-import:gate',
    'builder-delivery-viewer-import:gate',
    'monument-import-boundary:gate',
    'agent-runtime-import-boundary:gate',
    'native-platform:ratchet',
    'release:static',
    'examples:conformance',
    'docs:reference:gate',
  ],
};

export function runIndependentGates(group, options = {}) {
  if (!Object.hasOwn(INDEPENDENT_GATES, group)) {
    throw new Error(`Unknown gate group: ${group}`);
  }
  const concurrency = resolveGateConcurrency({
    env: options.env,
    concurrency: options.concurrency,
    cpuCount: options.cpuCount,
  });
  return runLanesWithExitCode({
    ...options,
    label: group,
    concurrency,
    lanes: INDEPENDENT_GATES[group].map((script) => ({ id: script, script })),
  });
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runIndependentGates(process.argv[2]);
}
