/**
 * One answer to "can I use this connection now?"
 * (docs/design/connections-overhaul.md, "One readiness derivation"). The
 * Customize list's dots, the Engines and Models list rows and the engine
 * detail read this function, so they cannot disagree about the
 * same connection.
 *
 * Labels, reasons and fixes are `resolveProviderPresentation`'s recorded,
 * finite readiness words; this only ranks its answer against evidence the
 * resolver does not read (managed policy, an added engine's observed status)
 * and puts it on a verdict scale. It never reads Ready where the server
 * would refuse to dispatch: an engine runs only when it is enabled and its
 * status is `ready` (`isHonestlyAvailableConnectedAgent` in
 * `src-server/routes/agents/enriched-agents.ts`), so a degraded engine the
 * resolver labels "Limited" is not ready here.
 *
 * Provider-reported allowance is deliberately not an input: it needs
 * credential-management access and a live provider call, so feeding it to
 * the rail or rows would poll every engine and give each viewer a different
 * verdict.
 */

import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { ACP_SLOW_LABEL } from '../../components/acp-connections/utils';
import {
  type ConnectionVerdict,
  connectionVerdictTone,
} from '../../components/kontour/station-tones';
import type { ResourceStatus } from '../../components/resource-hub/resource-status';
import {
  blockingPrerequisite,
  modelCatalogInput,
  type ProviderCatalogInput,
  type ProviderReadiness,
  resolveProviderPresentation,
} from '../provider-settings/providerCatalog';

export type { ConnectionVerdict };

export interface ConnectionHealth extends ResourceStatus {
  verdict: ConnectionVerdict;
  /**
   * Whether this connection raises its Customize item's dot: only a failure
   * Station recorded or setup the person still needs to complete. Resting
   * states include Not installed and unmet setup for an engine Station added.
   */
  needsAttention: boolean;
}

/**
 * Every resolver label on the verdict scale. Keyed by the resolver's own
 * label type, so a new label is a typecheck failure here, not a silent Ready.
 */
const READINESS_VERDICT: Record<ProviderReadiness, ConnectionVerdict> = {
  Ready: 'ready',
  'Checking…': 'waiting',
  'No answer yet': 'waiting',
  [ACP_SLOW_LABEL]: 'degraded',
  Unavailable: 'failing',
  'Sign in required': 'setup',
  'API key required': 'setup',
  'Credentials required': 'setup',
  'Found, not connected': 'setup',
  'Not installed': 'setup',
  'Program not found': 'setup',
  'Setup required': 'setup',
  // Saved settings nobody has tested: the fix is a test, done here.
  'Saved — not verified': 'setup',
  'Reachable — no model catalog': 'degraded',
  'Unreachable — retrying': 'degraded',
  Limited: 'degraded',
  'Check failed': 'failing',
  // It may still work, so it stops nobody; `health` keeps its own words.
  'Unclear answer': 'ready',
  'Cannot reach provider': 'failing',
  Unreachable: 'failing',
  Disabled: 'off',
};

/** An engine that can be used and still has something to look at. */
export const UNCLEAR_ANSWER = 'Unclear answer';

export interface ConnectionHealthEvidence {
  /**
   * The managed policy does not allow this engine. Kept distinct from
   * Disabled: there is nothing the reader can turn on.
   */
  policyDisallowed?: boolean;
}

export function engineHealthInput(
  connection: AgentConnectionView,
): ProviderCatalogInput {
  const { acpProbeStatus, readinessReason } = connection.config;
  return {
    id: connection.id,
    kind: 'agent',
    type: connection.type,
    name: connection.name,
    enabled: connection.enabled,
    status: connection.status,
    ...(connection.readiness ? { readiness: connection.readiness } : {}),
    prerequisites: connection.prerequisites,
    addedBy: connection.addedBy,
    ...(acpProbeStatus === 'slow' || acpProbeStatus === 'unavailable'
      ? {
          acpProbeStatus: {
            status: acpProbeStatus,
            ...(typeof readinessReason === 'string'
              ? { reason: readinessReason }
              : {}),
          },
        }
      : {}),
    ...(connection.readinessEvidence
      ? { readinessEvidence: connection.readinessEvidence }
      : {}),
    setup: connection.setup,
    href: '',
  };
}

export const modelHealthInput = modelCatalogInput;

export function programMissing(input: ProviderCatalogInput): boolean {
  const blocker = blockingPrerequisite(input.prerequisites ?? []);
  return blocker?.status === 'missing' && blocker.id.endsWith('-cli');
}

function programOverrideMissing(input: ProviderCatalogInput) {
  return input.prerequisites?.find(
    (item) =>
      item.source === 'connection-override' && item.status !== 'installed',
  );
}

/** Engine statuses that are observations, not placement. */
// `ConnectionStatus` has no `disconnected`; engines report `error`.
const OBSERVED_ENGINE_STATUSES = new Set(['error', 'degraded']);

type Presentation = ReturnType<typeof resolveProviderPresentation>;

/**
 * The resolver places an added engine that is not ready under "Setup
 * required" before it reads the engine's observed status, so an engine the
 * server reports as failing or degraded read as needing setup. Here the
 * observation outranks the placement: the same resolver, asked about the
 * status alone, names it ("Unreachable", "Limited") in its own words.
 */
function observedPresentation(
  input: ProviderCatalogInput,
  presentation: Presentation,
): Presentation {
  if (
    input.setup?.state !== 'configured' ||
    presentation.readiness !== 'Setup required' ||
    !OBSERVED_ENGINE_STATUSES.has(input.status)
  )
    return presentation;
  return statusPresentation(input);
}

/** "Set up" → "set-up": the fix's id is its label, so the two cannot drift. */
function actionId(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function health(
  input: ProviderCatalogInput,
  verdict: ConnectionVerdict,
  presentation: Presentation,
  blocked: boolean,
): ConnectionHealth {
  return {
    verdict,
    label: presentation.readiness,
    tone:
      presentation.readiness === UNCLEAR_ANSWER
        ? 'caution'
        : connectionVerdictTone(verdict),
    // An engine's limited status is an observation the server recorded; a
    // model connection's degraded verdicts are all resting or transient.
    needsAttention:
      blocked ||
      verdict === 'failing' ||
      (input.kind === 'agent' && verdict === 'degraded'),
    // Ready needs no reason and offers no fix; "Details" is not a fix.
    ...(verdict === 'ready' && presentation.readiness !== UNCLEAR_ANSWER
      ? {}
      : {
          reason: presentation.detail,
          action: {
            label: presentation.actionLabel,
            id: actionId(presentation.actionLabel),
          },
        }),
  };
}

/** The resolver's answer about an engine's status alone. */
function statusPresentation(input: ProviderCatalogInput): Presentation {
  return resolveProviderPresentation({
    id: input.id,
    kind: input.kind,
    type: input.type,
    name: input.name,
    enabled: input.enabled,
    status: input.status,
    href: input.href,
    ...(input.readOnly ? { readOnly: input.readOnly } : {}),
    setup: null,
  });
}

/**
 * The verdict, in this order: not allowed by policy, or turned off (off); not
 * answered yet (waiting); a
 * blocking prerequisite (setup, with its fix); a failed check or an
 * unreachable endpoint (failing); otherwise the resolver's label — except
 * that an engine the server would not dispatch is never ready.
 */
export function deriveConnectionHealth(
  input: ProviderCatalogInput,
  evidence: ConnectionHealthEvidence = {},
): ConnectionHealth {
  if (evidence.policyDisallowed)
    return {
      verdict: 'off',
      label: 'Not allowed',
      tone: connectionVerdictTone('off'),
      // Not dispatchable, but nothing the reader can fix: a refused engine
      // marking the rail forever would only send them to a dead end.
      needsAttention: false,
      reason: 'Your organization does not allow this engine.',
    };
  const presentation = resolveProviderPresentation(input);
  const resting = READINESS_VERDICT[presentation.readiness];
  // Turned off, or not answered yet: what else is known of it was said by an
  // earlier answer, or by none.
  if (resting === 'off' || resting === 'waiting')
    return health(input, resting, presentation, false);
  const brokenOverride = programOverrideMissing(input);
  if (brokenOverride)
    return {
      verdict: 'setup',
      label: 'Program not found',
      tone: connectionVerdictTone('setup'),
      needsAttention: true,
      reason: brokenOverride.description,
      action: { label: 'Change program path', id: 'change-program-path' },
    };
  const missingProgram = programMissing(input);
  const runtimeRejectedSignIn = input.prerequisites?.some(
    (item) =>
      item.id === 'runtime-authentication' && item.status !== 'installed',
  );
  if (
    !missingProgram &&
    !runtimeRejectedSignIn &&
    input.addedBy === 'station'
  ) {
    const answeredCheck =
      input.acpProbeStatus ||
      (input.readinessEvidence?.smoke.status === 'failed' &&
        input.readinessEvidence.smoke.freshness === 'fresh');
    if (answeredCheck || OBSERVED_ENGINE_STATUSES.has(input.status)) {
      const observation = answeredCheck
        ? resolveProviderPresentation({ ...input, prerequisites: [] })
        : statusPresentation(input);
      return health(
        input,
        READINESS_VERDICT[observation.readiness],
        observation,
        false,
      );
    }
  }
  if (presentation.readiness === 'Check failed')
    return health(input, 'failing', presentation, false);
  const blocker = blockingPrerequisite(input.prerequisites ?? []);
  if (blocker)
    return health(
      input,
      'setup',
      presentation,
      !missingProgram &&
        (input.addedBy !== 'station' || runtimeRejectedSignIn === true),
    );
  const observed = observedPresentation(input, presentation);
  const verdict = READINESS_VERDICT[observed.readiness];
  if (
    verdict === 'ready' &&
    input.kind === 'agent' &&
    input.status !== 'ready'
  ) {
    // The resolver can read Ready from setup placement alone; dispatch
    // reads status. Report the status in the resolver's own words, and
    // never as ready.
    const byStatus = statusPresentation(input);
    const statusVerdict = READINESS_VERDICT[byStatus.readiness];
    return health(
      input,
      statusVerdict === 'ready' ? 'degraded' : statusVerdict,
      byStatus,
      false,
    );
  }
  return health(input, verdict, observed, false);
}
