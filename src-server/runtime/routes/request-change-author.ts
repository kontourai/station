import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { agentAttributableRequest } from '../../security/person-authorship.js';
import type { ChangeAuthor } from '../../services/projects/task-change-author.js';
import type { StationControlCaller } from '../../tools/station-control-shared.js';

/** Sign-ins whose display is a name the person chose, not their login. */
const CHOSEN_NAME = /^human:deployment:/;

/**
 * Who a request's change is recorded for. Everything comes from what Station
 * verified about the request: its sign-in, or the credential of the agent's
 * tool call and that Session's own records. Nothing comes from its body.
 */
export function createRequestChangeAuthor(deps: {
  /** The signed-in principal Station resolved for this request. */
  principalOf(request: Request): PrincipalRef;
  /** The Session whose tool call this is. */
  resolveCaller(request: Request): StationControlCaller | null | undefined;
  /**
   * The paired device a request came from: the person Station has tied it to,
   * and who asked for its pairing. An account or a login merely seen on it is
   * no tie; anybody can sign in on somebody else's device.
   */
  deviceOf(request: Request):
    | {
        readonly id: string;
        readonly tiedTo?: string;
        readonly askedForBy?: string;
      }
    | undefined;
  startedMetadata(sessionId: string): Record<string, unknown> | undefined;
  recordedOwner(sessionId: string): string | undefined;
}): (request: Request, principal?: PrincipalRef) => ChangeAuthor {
  return (request, principal) => {
    const caller = deps.resolveCaller(request);
    if (caller) {
      const agent = deps.startedMetadata(caller.sessionId)?.agentSlug;
      const owner = deps.recordedOwner(caller.sessionId);
      return {
        kind: 'agent',
        sessionId: caller.sessionId,
        ...(typeof agent === 'string' && agent ? { agent } : {}),
        ...(owner ? { owner: { id: owner } } : {}),
        // A credential another process can read may have been copied. It
        // names its Session, never a person.
        ...(caller.assurance === 'bound' && caller.principal
          ? { actingFor: { id: caller.principal.id } }
          : {}),
        ...(caller.assurance === 'bound' ? {} : { unverified: true as const }),
      };
    }
    if (agentAttributableRequest(request))
      return { kind: 'not_recorded', reason: 'unidentified_agent' };
    const device = deps.deviceOf(request);
    const { id, display } = principal ?? deps.principalOf(request);
    return {
      kind: 'person',
      person: {
        id,
        ...(CHOSEN_NAME.test(id) ? { name: display } : {}),
        ...(device?.tiedTo === id ? { device: device.id } : {}),
        ...(device?.id === id && device.askedForBy
          ? { askedForBy: device.askedForBy }
          : {}),
      },
    };
  };
}
