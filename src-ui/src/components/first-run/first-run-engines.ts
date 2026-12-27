/**
 * first-run-engines — which engines the automatic engine preparation may
 * connect when a first chat starts with no Agent to offer.
 *
 * The listing is derived from the system status `externalEngines[]`
 * projection, never the sibling `clis` map: `clis` is a bare PATH probe,
 * while each `externalEngines` row is the producer's "CLI resolvable AND
 * authenticated" derivation and carries the `engineConnectionId` an authored
 * Agent would bind to.
 *
 * A detected registry entry with `reason: 'not_connected'` is a separate
 * actionable state: the explicit connect route persists its Engine connection
 * and materializes its Agent. `cannot_verify` counts as worth showing even
 * with `detected: false`: an adapter Station could not probe is an unknown,
 * not an absence.
 */

import type { ACPEngineInstallRecipe } from '@kontourai/station-contracts/acp';
import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type {
  DevicePresentation,
  ExternalEngineReadinessProjection,
} from '@kontourai/station-contracts/system-status';
import type { AgentData } from '../../contexts/AgentsContext';
import { selectGlobalContextAgents } from '../agent-selection-policy';
import { hostActionCopy } from '../host-action/host-action-copy';
import { findAuthoredAgentForEngineConnection } from '../modals/new-chat-modal-utils';

/**
 * - `available` — ready, addressable, and not enabled yet. The only state the
 *   chapter can act on.
 * - `enabled` — an authored Agent is already bound to this engine's
 *   connection. Rendered checked and locked so idempotency is *visible*, and
 *   excluded from every batch so a second device creates nothing.
 * - `blocked` — Station saw the engine (or could not verify it) but cannot
 *   enable it yet. Shown with its reason, never offered: the server withholds
 *   the alias row's `enable` signal for exactly these, so a click could not
 *   succeed.
 * - `undetected` — not found on this machine. Secondary, never checked.
 */
type FirstRunEngineState =
  | 'available'
  | 'detected_connect'
  | 'enabled'
  | 'blocked'
  | 'undetected';

export interface FirstRunEngineOption {
  engineId: string;
  name: string;
  engineConnectionId?: EngineConnectionId;
  registryEntryId?: string;
  state: FirstRunEngineState;
  /** Checked when the checklist opens. */
  defaultChecked: boolean;
  /** The user may change this row's checkbox. */
  selectable: boolean;
  /** Why this row reads the way it does. Absent only for a plain `available`. */
  note?: string;
  /** How to install it on the host. Only an `undetected` catalogue row carries one. */
  install?: ACPEngineInstallRecipe;
}

const STATE_ORDER: Record<FirstRunEngineState, number> = {
  available: 0,
  detected_connect: 1,
  enabled: 2,
  blocked: 3,
  undetected: 4,
};

/**
 * Why an engine is not ready, in the chapter's voice. Deliberately does not
 * claim installation: `reason` is orthogonal to `detected`, so wording like
 * "installed, but…" would be a fabricated observation for a row that only
 * reported `disabled`.
 */
function notReadyNote(engine: ExternalEngineReadinessProjection): string {
  switch (engine.reason) {
    case 'sign_in_required':
      return `Sign in to ${engine.name} to use it here.`;
    case 'disabled':
      return `${engine.name} is turned off in Customize.`;
    case 'cannot_verify':
      return `Station could not verify ${engine.name} is ready.`;
    case 'missing_prerequisites':
      return `${engine.name} needs its setup finished first.`;
    case 'not_connected':
      return `${engine.name} is available to connect on this Station.`;
    default:
      return `${engine.name} is not ready yet.`;
  }
}

function toOption(
  engine: ExternalEngineReadinessProjection,
  agents: AgentData[],
  devicePresentation: DevicePresentation | undefined,
): FirstRunEngineOption {
  const base = {
    engineId: engine.engineId as string,
    name: engine.name,
    ...(engine.engineConnectionId
      ? { engineConnectionId: engine.engineConnectionId }
      : {}),
    ...(engine.registryEntryId
      ? { registryEntryId: engine.registryEntryId }
      : {}),
  };
  const existing = engine.engineConnectionId
    ? findAuthoredAgentForEngineConnection(agents, engine.engineConnectionId)
    : undefined;
  if (existing) {
    return {
      ...base,
      state: 'enabled',
      defaultChecked: true,
      selectable: false,
      note: engine.ready
        ? `Already set up as “${existing.name}”.`
        : `Already set up as “${existing.name}”. ${notReadyNote(engine)}`,
    };
  }
  if (engine.ready) {
    // Ready but unaddressable: the registry holds no public
    // EngineConnectionId for this adapter, so there is nothing an Agent could
    // bind to. Show it rather than dropping the row — a silently missing
    // engine is indistinguishable from one Station never supported.
    if (!engine.engineConnectionId) {
      return {
        ...base,
        state: 'blocked',
        defaultChecked: false,
        selectable: false,
        note: `Station has no connection for ${engine.name} yet.`,
      };
    }
    return {
      ...base,
      state: 'available',
      defaultChecked: true,
      selectable: true,
    };
  }
  if (
    engine.detected &&
    engine.reason === 'not_connected' &&
    engine.registryEntryId
  ) {
    return {
      ...base,
      state: 'detected_connect',
      defaultChecked: true,
      selectable: true,
      note: notReadyNote(engine),
    };
  }
  if (engine.detected || engine.reason === 'cannot_verify') {
    return {
      ...base,
      state: 'blocked',
      defaultChecked: false,
      selectable: false,
      note: notReadyNote(engine),
    };
  }
  return {
    ...base,
    state: 'undetected',
    defaultChecked: false,
    selectable: false,
    // archive#3843: "this machine" is the HOST's machine. On a paired device that
    // sentence is a claim about the wrong computer, so the note names the
    // host and says where the CLI would have to be installed. It still claims
    // nothing about installation state — see `notReadyNote`'s restraint.
    note: hostActionCopy('engine-missing', devicePresentation),
    ...(engine.install ? { install: engine.install } : {}),
  };
}

/**
 * One option per engine the server reported, ordered actionable-first.
 * `Array.prototype.sort` is stable, so the producer's own order survives
 * inside each group.
 *
 * The FIND runs over the GLOBAL-context scope, never the raw catalog — the
 * same rule `NewChatModal.handleEnable` applies for the same reason
 * (archive#3027), stated once in `selectGlobalContextAgents`. First run has no project
 * context, so a project-OWNED Agent is out of scope here: counting one would
 * render "Already set up as X" for an Agent this context cannot reach, while
 * the global picker still offers Enable for that very engine.
 */
export function buildFirstRunEngineOptions({
  engines,
  agents,
  devicePresentation,
}: {
  engines: readonly ExternalEngineReadinessProjection[];
  agents: AgentData[];
  /**
   * Which machine is reading the checklist. Absent means the server has not
   * said, and the rows then read the way they always have — no device is
   * claimed from nothing.
   */
  devicePresentation?: DevicePresentation | undefined;
}): FirstRunEngineOption[] {
  const scopedAgents = selectGlobalContextAgents(agents);
  return engines
    .map((engine) => toOption(engine, scopedAgents, devicePresentation))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
}

/**
 * The SDK's `EngineStillStartingError`, read by name so a caller does not
 * need the class at runtime (tests mock the SDK module).
 */
export function isEngineStillStarting(error: unknown): boolean {
  return error instanceof Error && error.name === 'EngineStillStartingError';
}
