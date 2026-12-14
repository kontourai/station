import { randomUUID } from 'node:crypto';
import type { HomeTransferClosingSeal } from '@kontourai/station-contracts/cloud-move';
import { isProjectTaskRoomCheckpoint } from '@kontourai/station-contracts/project-task-room';
import type { RuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { plainDataObject } from './bounded-json.js';
import {
  createHomeTransferRoomBindingService,
  type HomeTransferBoundOwner,
  type HomeTransferRoomBindingServiceOptions,
  homeTransferPeerFingerprint,
} from './home-transfer-room-binding.js';
import {
  probeHomeTransferRoom,
  readHomeTransferRoomSeal,
  replicaOriginAllowed,
  transferHomeRoomReplica,
} from './home-transfer-room-probe.js';
import {
  createPlannedHomeTransferCoordinator,
  type PlannedHomeTransferCoordinatorResult,
} from './planned-home-transfer-coordinator.js';
import {
  createAuthorizedSqlitePlannedHomeTransferStore,
  type PlannedHomeTransferIntent,
  plannedHomeTransferClosureDigest,
  readPlannedHomeOwner,
} from './planned-home-transfer-store.js';
import {
  REPLICA_BYTES,
  type ReplicaAction,
  type ReplicaOutcome,
  replicaDigest,
} from './project-task-room-replica.js';

const flags = {
  executionAuthorityTransferred: false,
  executionResumeAvailable: false,
} as const;
type SealResult =
  | { kind: 'sealed'; seal: HomeTransferClosingSeal }
  | { kind: 'unsealed' | 'conflict' | 'denied' | 'unavailable' };
const intentKeys = [
  'tenantId',
  'channelId',
  'operationId',
  'sourceHomeRef',
  'targetHomeRef',
  'policyRevision',
  'expectedRevision',
] as const;
function exact(
  value: unknown,
  fields: string[],
): value is Record<string, unknown> {
  return (
    plainDataObject(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}
function validateObservation(
  raw: unknown,
  owner: HomeTransferBoundOwner,
  intent: PlannedHomeTransferIntent,
  nonce: string,
): SealResult {
  const fields = [
    'schemaVersion',
    'environmentId',
    'pairedDeviceId',
    'taskId',
    'channelId',
    'nonce',
    'executionAuthorityTransferred',
    'executionResumeAvailable',
    'kind',
  ];
  if (plainDataObject(raw) && raw.kind === 'sealed') fields.push('seal');
  if (
    !exact(raw, fields) ||
    raw.schemaVersion !== 'station.home-transfer-room-seal/v1' ||
    raw.environmentId !== owner.binding.remoteEnvironmentId ||
    raw.pairedDeviceId !== owner.binding.remotePairedDeviceId ||
    raw.taskId !== owner.binding.remoteTaskId ||
    raw.channelId !== intent.channelId ||
    raw.nonce !== nonce ||
    raw.executionAuthorityTransferred !== false ||
    raw.executionResumeAvailable !== false
  )
    return { kind: 'conflict' };
  if (raw.kind === 'unsealed') return { kind: 'unsealed' };
  if (
    raw.kind !== 'sealed' ||
    !exact(raw.seal, [
      'operationId',
      'sourceHomeRef',
      'targetHomeRef',
      'checkpoint',
      'workingStateDigest',
    ])
  )
    return { kind: 'conflict' };
  const seal = raw.seal;
  if (
    seal.operationId !== intent.operationId ||
    seal.sourceHomeRef !== intent.sourceHomeRef ||
    seal.targetHomeRef !== intent.targetHomeRef ||
    !exact(seal.checkpoint, [
      'channelId',
      'epoch',
      'throughSeq',
      'checkpointDigest',
      'retainedAnchorSeq',
      'retainedAnchorDigest',
    ]) ||
    !isProjectTaskRoomCheckpoint(seal.checkpoint) ||
    seal.checkpoint.channelId !== intent.channelId ||
    typeof seal.workingStateDigest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(seal.workingStateDigest)
  )
    return { kind: 'conflict' };
  return {
    kind: 'sealed',
    seal: {
      operationId: intent.operationId,
      sourceHomeRef: intent.sourceHomeRef,
      targetHomeRef: intent.targetHomeRef,
      checkpoint: structuredClone(seal.checkpoint),
      workingStateDigest: seal.workingStateDigest,
    },
  };
}

/** Ordinary advance observes. Replication requires a separate, explicit driver call. */
export function createRemoteHomeTransferCoordinator(
  options: Omit<HomeTransferRoomBindingServiceOptions, 'probe'> & {
    probe?: HomeTransferRoomBindingServiceOptions['probe'];
    readSeal?: typeof readHomeTransferRoomSeal;
    transferReplica?: typeof transferHomeRoomReplica;
  },
) {
  const probe = options.probe ?? probeHomeTransferRoom;
  const { database, peers } = options;
  const readSeal = options.readSeal ?? readHomeTransferRoomSeal;
  return {
    async advance(
      principal: RuntimeAuthenticatedRequestPrincipal,
      operationId: string,
      replicationEnabled?: () => boolean,
      purpose?: 'activation',
    ): Promise<PlannedHomeTransferCoordinatorResult> {
      try {
        const bindingService = createHomeTransferRoomBindingService({
          ...options,
          probe: (peer, input) => {
            if (
              replicationEnabled &&
              (!replicationEnabled() || !replicaOriginAllowed(peer.apiBase))
            )
              throw new Error('Room replication unavailable');
            return probe(peer, input);
          },
        });
        const resolved = await bindingService.resolveTransferOwners(
          principal,
          operationId,
          purpose,
        );
        if (resolved.kind === 'committed-operation')
          return resolved.isCurrent()
            ? {
                kind: 'decision-committed',
                decision: resolved.transfer,
                ...flags,
              }
            : { kind: 'denied', ...flags };
        if (resolved.kind !== 'bound-owners')
          return { kind: resolved.kind, ...flags };
        const current = () => {
          if (
            !resolved.isCurrent() ||
            (replicationEnabled && !replicationEnabled())
          )
            return false;
          if (!purpose) return true;
          const { intent, committedRevision } = resolved.transfer;
          const owner = readPlannedHomeOwner(
            database,
            intent.tenantId,
            intent.channelId,
          );
          return (
            !!replicationEnabled &&
            owner?.homeRef === intent.targetHomeRef &&
            owner.revision === committedRevision &&
            owner.policyRevision === intent.policyRevision
          );
        };
        if (!current()) return { kind: 'denied', ...flags };
        const expected = Object.freeze(
          structuredClone(resolved.transfer.intent),
        );
        const read = async (
          owner: HomeTransferBoundOwner,
          intent: Readonly<PlannedHomeTransferIntent>,
        ): Promise<SealResult> => {
          if (!intentKeys.every((key) => intent[key] === expected[key]))
            return { kind: 'conflict' };
          if (!current()) return { kind: 'denied' };
          const peer = peers.get(owner.binding.remoteEnvironmentId);
          if (
            !peer ||
            homeTransferPeerFingerprint(peer) !== owner.peerFingerprint
          )
            return { kind: 'denied' };
          const snapshot = Object.freeze(structuredClone(peer));
          const nonce = randomUUID();
          const raw = await readSeal(snapshot, {
            taskId: owner.binding.remoteTaskId,
            channelId: expected.channelId,
            operationId: expected.operationId,
            sourceHomeRef: expected.sourceHomeRef,
            targetHomeRef: expected.targetHomeRef,
            nonce,
          });
          if (!current()) return { kind: 'denied' };
          return validateObservation(raw, owner, expected, nonce);
        };
        let exported: string | undefined;
        async function exchange(
          owner: HomeTransferBoundOwner,
          replica: ReplicaAction,
        ): Promise<ReplicaOutcome> {
          if (!replicationEnabled || !current()) return { kind: 'denied' };
          const peer = peers.get(owner.binding.remoteEnvironmentId);
          if (
            !peer ||
            homeTransferPeerFingerprint(peer) !== owner.peerFingerprint
          )
            return { kind: 'denied' };
          const nonce = randomUUID();
          const input = {
            taskId: owner.binding.remoteTaskId,
            channelId: expected.channelId,
            nonce,
            operationId: expected.operationId,
            sourceHomeRef: expected.sourceHomeRef,
            targetHomeRef: expected.targetHomeRef,
          };
          const raw = await (
            options.transferReplica ?? transferHomeRoomReplica
          )(Object.freeze(structuredClone(peer)), { ...input, replica });
          if (!current()) return { kind: 'denied' };
          const fields = Object.keys(input).concat([
            'schemaVersion',
            'kind',
            'environmentId',
            'pairedDeviceId',
          ]);
          if (plainDataObject(raw) && raw.kind === 'exported')
            fields.push('digest', 'packet');
          if (
            plainDataObject(raw) &&
            (raw.kind === 'imported' || raw.kind === 'activated')
          )
            fields.push('digest');
          if (plainDataObject(raw) && raw.kind === 'ready')
            fields.push('scopeDigest');
          if (
            !exact(raw, fields) ||
            raw.schemaVersion !== 'station.task-room-replica-result/v1' ||
            raw.environmentId !== owner.binding.remoteEnvironmentId ||
            raw.pairedDeviceId !== owner.binding.remotePairedDeviceId ||
            !Object.entries(input).every(([key, value]) => raw[key] === value)
          )
            return { kind: 'conflict' };
          if (
            replica.action === 'activate' &&
            raw.kind === 'activated' &&
            raw.digest === replica.packetDigest
          )
            return { kind: 'activated' };
          if (replica.action === 'export' || replica.action === 'inspect') {
            if (
              raw.kind === 'execution-pending' ||
              raw.kind === 'publication-pending'
            )
              return { kind: raw.kind };
            if (
              raw.kind === 'exported' &&
              typeof raw.packet === 'string' &&
              Buffer.byteLength(raw.packet) <= REPLICA_BYTES &&
              replicaDigest(raw.packet) === raw.digest
            )
              return { kind: 'exported', packet: raw.packet };
          }
          if (
            replica.action === 'import' &&
            raw.kind === 'imported' &&
            raw.digest === replicaDigest(replica.packet)
          )
            return { kind: 'imported' };
          if (
            (replica.action === 'check' ||
              replica.action === 'inspect' ||
              replica.action === 'reserve') &&
            raw.kind === 'ready' &&
            typeof raw.scopeDigest === 'string' &&
            /^[a-f0-9]{64}$/.test(raw.scopeDigest)
          )
            return { kind: 'ready', scopeDigest: raw.scopeDigest };
          return { kind: 'conflict' };
        }
        if (purpose === 'activation') {
          const decision = resolved.transfer;
          if (decision.phase !== 'committed' || !decision.closure)
            return { kind: 'conflict', ...flags };
          const closed = await read(resolved.source, expected);
          if (
            closed.kind !== 'sealed' ||
            plannedHomeTransferClosureDigest(closed.seal) !==
              decision.closureDigest
          )
            return { kind: 'conflict', ...flags };
          const activated = await exchange(resolved.target, {
            action: 'activate',
            packetDigest: closed.seal.workingStateDigest,
          });
          if (activated.kind !== 'activated')
            return {
              kind: activated.kind === 'denied' ? 'denied' : 'conflict',
              ...flags,
            };
          return { kind: 'decision-committed', decision, ...flags };
        }
        const prepareCopy = async (): Promise<
          Exclude<ReplicaOutcome['kind'], 'imported' | 'exported' | 'activated'>
        > => {
          const ready = await exchange(resolved.target, { action: 'check' });
          if (ready.kind !== 'ready')
            return ready.kind === 'denied' ? 'denied' : 'conflict';
          const { scopeDigest } = ready;
          const inspected = await exchange(resolved.source, {
            action: 'inspect',
            scopeDigest,
          });
          if (
            inspected.kind === 'execution-pending' ||
            inspected.kind === 'publication-pending' ||
            inspected.kind === 'denied'
          )
            return inspected.kind;
          if (
            inspected.kind !== 'ready' ||
            inspected.scopeDigest !== scopeDigest
          )
            return 'conflict';
          const reserved = await exchange(resolved.target, {
            action: 'reserve',
            scopeDigest,
          });
          if (reserved.kind !== 'ready' || reserved.scopeDigest !== scopeDigest)
            return 'conflict';
          const result = await exchange(resolved.source, {
            action: 'export',
            scopeDigest: ready.scopeDigest,
          });
          if (result.kind === 'exported') {
            exported = result.packet;
            return 'ready';
          }
          return result.kind === 'ready' ||
            result.kind === 'imported' ||
            result.kind === 'activated'
            ? 'conflict'
            : result.kind;
        };
        const coordinator = createPlannedHomeTransferCoordinator({
          tenantId: expected.tenantId,
          store: createAuthorizedSqlitePlannedHomeTransferStore(
            database,
            current,
          ),
          source: {
            ownerIdentity: resolved.source.binding,
            ensureClosed: async (intent) => {
              if (replicationEnabled) {
                const state = await prepareCopy();
                if (state !== 'ready') return { kind: state };
              }
              return read(resolved.source, intent);
            },
          },
          target: {
            ownerIdentity: resolved.target.binding,
            readSeal: async (intent) => {
              if (
                replicationEnabled &&
                resolved.transfer.phase !== 'target-ready'
              ) {
                if (!exported) {
                  const state = await prepareCopy();
                  if (state === 'denied' || state === 'conflict')
                    return { kind: state };
                  if (!exported) return { kind: 'unavailable' };
                }
                const result = await exchange(resolved.target, {
                  action: 'import',
                  packet: exported,
                });
                if (result.kind !== 'imported')
                  return {
                    kind: result.kind === 'denied' ? 'denied' : 'conflict',
                  };
              }
              return read(resolved.target, intent);
            },
          },
        });
        const result = await coordinator.advance(operationId);
        return current() ? result : { kind: 'denied', ...flags };
      } catch {
        return { kind: 'unavailable', ...flags };
      }
    },
  };
}
