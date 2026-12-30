/**
 * What "needs you" means on the Customize page, in words. A problem is one
 * connection or tool server with a failure Station recorded: the same
 * verdicts `deriveConnectionHealth` reaches for the rows, so the banner, the
 * cards, the item dots and the sidebar dot cannot disagree. Nothing here
 * decides whether something is a problem; it only names one.
 */

import { ACP_SLOW_LABEL } from '../../components/acp-connections/utils';
import { type EngineRepair, engineRepair } from '../engines/engine-repair';
import type { ProviderReadiness } from '../provider-settings/providerCatalog';
import type { ConnectionHealth } from './connection-health';

export interface ConnectionProblem {
  /** Stable across renders: the item and the subject. */
  key: string;
  /** What is wrong, as a clause: "Example API needs an API key". */
  words: string;
  turnOff?: { kind: 'engine'; id: string };
  /**
   * The fix, labelled as the button on the connection's own page, and where
   * it opens. `check` is set when the fix needs no input: the card runs it.
   */
  fix: {
    label: string;
    route: string;
    check?:
      | { kind: 'engine'; id: string; repair: EngineRepair }
      | { kind: 'provider' | 'tool'; id: string };
  };
}

type SubjectKind = 'engine' | 'provider';

/**
 * Every readiness label, keyed by the resolver's own type so a new label is a
 * typecheck failure here. `null` is a label whose problem, if it raises one,
 * reads "{name} needs you".
 */
const PROBLEM_WORDS: Record<
  ProviderReadiness,
  ((name: string, kind: SubjectKind) => string) | null
> = {
  'Sign in required': (name) => `${name} needs sign-in`,
  'API key required': (name) => `${name} needs an API key`,
  'Credentials required': (name) => `${name} needs credentials`,
  'Not installed': (name) => `${name} isn't installed`,
  'Program not found': (name) => `${name} can't find its program`,
  'Setup required': (name) => `${name} needs setup`,
  'Check failed': (name) => `${name} failed its last check`,
  'Cannot reach provider': (name, kind) =>
    kind === 'engine' ? `${name} couldn't start` : `${name} can't be reached`,
  Unreachable: (name, kind) =>
    kind === 'engine' ? `${name} couldn't start` : `${name} can't be reached`,
  Limited: (name) => `${name} is limited`,
  Ready: null,
  'Unclear answer': null,
  // Not a problem: Station is still asking.
  'Checking…': null,
  'No answer yet': null,
  // Added with the slow-check change. Both raise attention through
  // `connection-health.ts` (Unavailable is failing; a slow engine is
  // degraded), so each needs its own words, not the generic "needs you".
  [ACP_SLOW_LABEL]: (name) => `${name} is slow to answer`,
  Unavailable: (name) => `${name} failed its last check`,
  'Found, not connected': null,
  'Saved — not verified': null,
  'Reachable — no model catalog': null,
  'Unreachable — retrying': null,
  Disabled: null,
};

/**
 * The fix's label and whether it runs on the card. An engine's repair is
 * "Check again" or "Connect again", as on its own page; a
 * provider's "Reconnect" runs its connection test. Anything else (a key, a
 * sign-in, an install) needs the person, so it opens the connection's page
 * under the label that page uses.
 */
function problemFix(
  health: ConnectionHealth,
  subject: { kind: SubjectKind; id: string; route: string },
): ConnectionProblem['fix'] {
  const label = health.action?.label ?? 'Open';
  const repair = engineRepair(health.action);
  if (subject.kind === 'engine' && repair)
    return {
      label,
      route: subject.route,
      check: { kind: 'engine', id: subject.id, repair },
    };
  if (subject.kind === 'provider' && label === 'Reconnect')
    return {
      label,
      route: subject.route,
      check: { kind: 'provider', id: subject.id },
    };
  return { label, route: subject.route };
}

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
    fix: problemFix(health, subject),
    ...(subject.kind === 'engine'
      ? { turnOff: { kind: 'engine' as const, id: subject.id } }
      : {}),
  };
}
