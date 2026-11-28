/**
 * What "needs you" means on the Customize page, in words. A problem is one
 * connection or tool server with a failure Station recorded: the same
 * verdicts `deriveConnectionHealth` reaches for the rows, so the banner, the
 * cards, the item dots and the sidebar dot cannot disagree. Nothing here
 * decides whether something is a problem; it only names one.
 */

import type { ProviderReadiness } from '../provider-settings/providerCatalog';
import type { ConnectionHealth } from './connection-health';

export interface ConnectionProblem {
  /** Stable across renders: the item and the subject. */
  key: string;
  /** What is wrong, as a clause: "Z.AI failed its last check". */
  words: string;
  /** The fix, in the resolver's own label, and where it is done. */
  fix: { label: string; route: string };
}

type SubjectKind = 'engine' | 'provider';

/**
 * Every readiness label, keyed by the resolver's own type so a new label is a
 * typecheck failure here. `null` is a label that never raises a problem
 * (resting, off on purpose, or still being retried).
 */
const PROBLEM_WORDS: Record<
  ProviderReadiness,
  ((name: string, kind: SubjectKind) => string) | null
> = {
  'Sign in required': (name) => `${name} needs sign-in`,
  'API key required': (name) => `${name} needs an API key`,
  'Credentials required': (name) => `${name} needs credentials`,
  'Not installed': (name) => `${name} isn't installed`,
  'Setup required': (name) => `${name} needs setup`,
  'Check failed': (name) => `${name} failed its last check`,
  'Cannot reach provider': (name, kind) =>
    kind === 'engine' ? `${name} couldn't start` : `${name} can't be reached`,
  Unreachable: (name, kind) =>
    kind === 'engine' ? `${name} couldn't start` : `${name} can't be reached`,
  Limited: (name) => `${name} is limited`,
  Ready: null,
  'Found, not connected': null,
  'Saved — not verified': null,
  'Reachable — no model catalog': null,
  'Unreachable — retrying': null,
  Disabled: null,
};

/**
 * The problem a connection raises, or null when it raises none. The words come
 * from the verdict's label; the fix is its action and the connection's own
 * page.
 */
export function connectionProblem(
  health: ConnectionHealth,
  subject: { kind: SubjectKind; id: string; name: string; route: string },
): ConnectionProblem | null {
  if (!health.needsAttention) return null;
  const words = PROBLEM_WORDS[health.label as ProviderReadiness];
  return {
    key: `${subject.kind}:${subject.id}`,
    words: words
      ? words(subject.name, subject.kind)
      : `${subject.name} needs you`,
    fix: {
      label: health.action?.label ?? 'Open',
      route: subject.route,
    },
  };
}
