import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import type { NewChatDefault } from '@kontourai/station-contracts/config';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useEngineConnectionsQuery,
  useNewChatDefaultCapability,
  useRecordNewChatDefaultMutation,
} from '@kontourai/station-sdk';
import { useEffect, useSyncExternalStore } from 'react';
import { selectGlobalContextAgents } from '../components/agent-selection-policy';
import { engineSignInVerified } from '../components/home/found-engines';
import {
  firstSignedInEngine,
  onlyReadyAgent,
} from '../components/modals/new-chat-modal-utils';
import type { AgentData } from '../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { stationIdentityKey } from '../lib/newChatIntent';
import { canAgentStartChat } from '../utils/execution';
import { log } from '../utils/logger';

/**
 * One attempt per page load: every mounted composer runs this hook, and a
 * first-signed-in record is the server's to keep once written.
 */
let attempted = false;

/** Test seam: a fresh page load. */
export function resetRecordNewChatDefaultForTests() {
  attempted = false;
  reservation = undefined;
  declined.length = 0;
}

/**
 * What a person asked for with "Sign in and start": the engine they are signing
 * in to, held while that sign-in and the start that waits on it are under way.
 * The hint under Start promised that engine becomes the default for new chats,
 * and only if the message really goes to it. So while a reservation stands
 * nothing is recorded here at all (not that engine, and not whichever verified
 * engine is first in the fixed order): the reservation's owner records the
 * default itself, once the start has been checked against its target at the
 * seam that owns it, or releases it and the fixed order applies again.
 *
 * The owner commits it once the start has been checked at the seam that owns it
 * (the dock, against what the person signed in to). Only then does the record
 * below write the default, and only for that engine, on that connection.
 *
 * A start that was held and then did not go (the dock refused it, the wait ran
 * out, the page was left, the message was kept) is `decline`d: that engine, on
 * that connection and Station, is not recorded as the default by the ordinary
 * rule either, since the person was told it would be the default only if the
 * message went to it. The decline lasts only until a chat is next started on
 * that engine there (`clearDeclinedNewChatDefault`), after which the ordinary
 * rule applies to it again, so a plain start by hand still sets the default.
 *
 * It belongs to its owner: only that owner releases it, so a late release from
 * a sign-in that has already been replaced cannot clear a newer one, and the
 * owner releases it when it goes away.
 */
interface NewChatDefaultReservation {
  agentSlug: string;
  connectionId: string;
  /** `stationIdentityKey` of the Station the sign-in was for. */
  stationKey: string;
}
interface Reserved {
  owner: object;
  target: NewChatDefaultReservation;
  committed: boolean;
}
let reservation: Reserved | undefined;
const reservationListeners = new Set<() => void>();
function emitReservation() {
  for (const listener of reservationListeners) listener();
}
export function reserveNewChatDefault(
  owner: object,
  target: NewChatDefaultReservation,
) {
  reservation = { owner, target, committed: false };
  emitReservation();
}
/**
 * The start was checked and taken: the reserved engine may now be recorded. It
 * is committed for the complete target that was reserved (engine, connection and
 * Station) and for nothing else; anything different releases it.
 */
export function commitNewChatDefault(
  owner: object,
  target: NewChatDefaultReservation,
) {
  if (reservation?.owner !== owner || reservation.committed) return;
  const held = reservation.target;
  if (
    held.agentSlug !== target.agentSlug ||
    held.connectionId !== target.connectionId ||
    held.stationKey !== target.stationKey
  ) {
    // Not the start that was reserved: it did not go to this engine.
    declineNewChatDefault(owner);
    return;
  }
  reservation = { ...reservation, committed: true };
  emitReservation();
}
/** Engines whose held start did not go, until a chat is next started on them. */
const declined: NewChatDefaultReservation[] = [];
/**
 * Release `owner`'s reservation because its start did not go to the engine. A
 * reservation already committed (its start was accepted) is left to finish.
 */
export function declineNewChatDefault(owner: object) {
  if (reservation?.owner !== owner || reservation.committed) return;
  declined.push(reservation.target);
  reservation = undefined;
  emitReservation();
}
/** A chat was started on this engine (by hand or from a held start): the ordinary rule applies to it again. */
export function clearDeclinedNewChatDefault(target: NewChatDefaultReservation) {
  const before = declined.length;
  for (let index = declined.length - 1; index >= 0; index -= 1) {
    const entry = declined[index];
    if (
      entry.agentSlug === target.agentSlug &&
      entry.connectionId === target.connectionId &&
      entry.stationKey === target.stationKey
    )
      declined.splice(index, 1);
  }
  if (declined.length !== before) emitReservation();
}
function releaseCommittedNewChatDefault() {
  if (!reservation?.committed) return;
  reservation = undefined;
  emitReservation();
}
/** Test seam: whether a reservation is standing. */
export function newChatDefaultReservedForTests(): boolean {
  return reservation !== undefined;
}
/** Release `owner`'s reservation; one held by another owner is left alone. */
export function releaseNewChatDefault(owner: object) {
  if (reservation?.owner !== owner) return;
  reservation = undefined;
  emitReservation();
}
function useNewChatDefaultReservation(): Reserved | undefined {
  return useSyncExternalStore(
    (listener) => {
      reservationListeners.add(listener);
      return () => {
        reservationListeners.delete(listener);
      };
    },
    () => reservation,
    () => reservation,
  );
}

/**
 * Records the Station's default for new chats when exactly one engine is ready
 * (`onlyReadyAgent`), from the No project list, and Station has verified its
 * sign-in. With several ready the person is asked, and their answer is what is
 * recorded. Station's own engine and engines whose sign-in Station cannot check
 * are never recorded by themselves.
 *
 * It waits while anything it reads is settling, and while the chosen engine is
 * not yet selectable. The server refuses a second first-signed-in record, so
 * a stale read here costs one refused request, never a changed default.
 *
 * Returns the write for the other case: the answer of a person Station asked.
 */
export function useRecordNewChatDefault({
  stored,
  agents,
  agentConnections,
  settled,
}: {
  /** `AppConfig.newChatDefault`; `null` while config has not been read. */
  stored: NewChatDefault | undefined | null;
  agents: AgentData[];
  agentConnections: ConnectionConfig[];
  /** The Agent and connection reads have both answered and are not refetching. */
  settled: boolean;
}) {
  const capability = useNewChatDefaultCapability(stored === undefined);
  // The picker's catalog drops prerequisites, which is where the sign-in
  // check lives, so read the engine connections themselves, and only while
  // no default is recorded.
  const engines = useEngineConnectionsQuery({
    enabled: stored === undefined && capability.data === true,
  });
  const record = useRecordNewChatDefaultMutation({
    onError: (error) =>
      log.api('Failed to record the default for new chats:', error),
  });
  const reserved = useNewChatDefaultReservation();
  const scope = useHostRequestAuthorityScope();
  const here = scope ? stationIdentityKey(scope) : undefined;
  const verified = (agent: AgentData) =>
    engineSignInVerified(
      engines.data?.find(
        (connection) => connection.id === agent.execution?.agentConnectionId,
      ),
    );
  /** The one engine ready, unless Station can't vouch for it or it was declined. */
  const recordable = (agent: AgentData | undefined) =>
    agent &&
    !isStationAgentIdentity(agent.slug) &&
    verified(agent) &&
    !declined.some(
      (entry) =>
        entry.stationKey === here &&
        entry.agentSlug === agent.slug &&
        entry.connectionId === agent.execution?.agentConnectionId,
    )
      ? agent
      : undefined;
  const pick =
    stored === undefined &&
    settled &&
    capability.data === true &&
    engines.data &&
    !engines.isFetching
      ? reserved
        ? // A held "Sign in and start": nothing until its start has been
          // checked, then only the engine it was for, on its own connection.
          reserved.committed && reserved.target.stationKey === here
          ? firstSignedInEngine(
              selectGlobalContextAgents(agents).filter(
                (agent) =>
                  agent.slug === reserved.target.agentSlug &&
                  agent.execution?.agentConnectionId ===
                    reserved.target.connectionId,
              ),
              verified,
            )
          : undefined
        : recordable(onlyReadyAgent(selectGlobalContextAgents(agents)))
      : undefined;
  const ready = pick ? canAgentStartChat(pick, agentConnections) : false;
  const { mutate } = record;
  useEffect(() => {
    if (!pick || !ready || attempted) return;
    attempted = true;
    const value = { agent: pick.slug, reason: 'first-signed-in' } as const;
    // A committed reservation has done its work once the record is written (or
    // refused); an ordinary first-signed-in record holds nothing.
    if (reserved?.committed)
      mutate(value, { onSettled: () => releaseCommittedNewChatDefault() });
    else mutate(value);
  }, [pick, ready, mutate, reserved?.committed]);
  return (agent: AgentData) => mutate({ agent: agent.slug, reason: 'chosen' });
}
