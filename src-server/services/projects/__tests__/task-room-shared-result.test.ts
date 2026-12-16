import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type {
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
} from '@kontourai/station-contracts/project-task-room';
import {
  type SharedResultRef,
  TASK_ROOM_SHARED_RESULT_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { expect, onTestFinished, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskMemberAdmission } from '../../../runtime/routes/task-member-admission.js';
import { EventStore } from '../../orchestration/event-store.js';
import { sharedRoomAnswerIdentity } from '../../orchestration/shared-room-answer-identity.js';
import { ProjectMembershipStore } from '../project-membership-store.js';
import { ProjectSharedTaskStore } from '../project-shared-task-store.js';
import {
  resolveSharedTaskRoomResult,
  type SharedResultBinding,
  type SharedResultReadAuthority,
} from '../task-room-shared-result.js';

const temp = trackTempDirs({ lifetime: 'file' });
const owner = humanPrincipal('deployment', 'owner', 'Owner');
const reader = humanPrincipal('deployment', 'reader', 'Reader');
const scope = {
  stationId: 'station',
  localProjectId: '7188ca57-2ddc-4b70-9792-bb7f9a5f76a1',
  localProjectSlug: 'example',
  portableProjectId: 'portable-1',
};
const room = {
  projectId: scope.localProjectId,
  projectSlug: scope.localProjectSlug,
  taskId: 'task-1',
};
const taskCreatedAt = '2026-09-12T12:00:00.000Z';
const sessionId = 'task:session';
const agent = {
  kind: 'agent' as const,
  agentId: 'editor',
  ownerOperatorId: owner.id,
  deviceId: sharedRoomAnswerIdentity({ sessionId, turnId: 'turn-1' }).deviceId,
  authorizationReceiptId: 'agent-receipt',
};
const markdown = '## Résumé 🪶\n\n_Answer shortened for the room._';
const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');

function grant<K extends ProjectTaskRoomGrantKind>(
  capability: K,
  token: string,
) {
  return Object.freeze({
    schemaVersion: 'station.project-task-room-grant/v1',
    capability,
    opaqueToken: token,
  }) as ProjectTaskRoomGrant<K>;
}

async function fixture() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const clock = () => Date.parse(taskCreatedAt);
  const members = new ProjectMembershipStore(db, scope.stationId, clock);
  members.enable(scope, owner);
  members.accept(
    members.invite(scope, owner, {
      email: null,
      role: 'viewer',
      expiresAt: '2026-09-12T13:00:00.000Z',
    }).token,
    reader,
    [],
  );
  const shares = new ProjectSharedTaskStore(db, clock);
  const publish = () =>
    shares.share({
      scope,
      taskId: room.taskId,
      taskCreatedAt,
      sharedBy: owner.id,
    });
  const publication = publish();
  const path = join(temp('published-result-'), 'events.sqlite');
  const ownerRequest = new Request('https://station.example.test/');
  const viewerRequest = new Request('https://station.example.test/');
  const authority = createTaskMemberAdmission({
    task: () => ({ projectId: room.projectId, createdAt: taskCreatedAt }),
    share: (id) => shares.admission(id),
    projects: () => [{ id: room.projectId, slug: room.projectSlug }],
    portableId: () => scope.portableProjectId,
    admissions: (id) => members.readableProjectAdmissionsForPrincipalId(id),
    principalId: (request) =>
      request === viewerRequest
        ? reader.id
        : request === ownerRequest
          ? owner.id
          : undefined,
  });
  const admit = (id: string) =>
    authority.admit(
      id === owner.id ? ownerRequest : viewerRequest,
      room.taskId,
      'view',
    );
  const start = () => {
    const store = new EventStore(path);
    const history = store.createProjectTaskRoomHistory({
      capabilities: {
        async resolve({ grant: presented, required }) {
          if (presented.capability !== required) return { kind: 'denied' };
          const writing = required === 'agent-publish';
          const admitted = admit(presented.opaqueToken);
          if (
            writing
              ? presented.opaqueToken !== agent.agentId
              : !admitted ||
                admitted.member.principal.id !== presented.opaqueToken
          )
            return { kind: 'denied' };
          return {
            kind: 'granted',
            receipt: {
              receiptId: `grant-${required}`,
              capability: required,
              scope: room,
              principal: writing
                ? agent
                : {
                    kind: 'member',
                    principalId: presented.opaqueToken,
                    deviceId: `browser-${presented.opaqueToken}`,
                  },
              policyRevision: 'v1',
            },
          };
        },
      },
      agents: {
        revalidate: async () => ({ kind: 'authorized', principal: agent }),
      },
    });
    return {
      history,
      async close() {
        await history.close();
        store.close();
      },
    };
  };
  let source = start();
  onTestFinished(() => source.close());
  expect(
    (await source.history.open({ grant: grant('discover', reader.id) })).kind,
  ).toBe('opened');
  const append = async (turnId: string, text: string) => {
    const result = await source.history.append({
      grant: grant('agent-publish', agent.agentId),
      intent: {
        proposalId: sharedRoomAnswerIdentity({ sessionId, turnId }).proposalId,
        correlationId: sharedRoomAnswerIdentity({ sessionId, turnId })
          .correlationId,
        causationId: turnId,
        occurredAt: taskCreatedAt,
        body: { kind: 'human-message', text },
      },
    });
    if (result.kind !== 'committed') throw Error(`Answer was ${result.kind}`);
    const published = await source.history.findByProposal({
      grant: grant('history-read', owner.id),
      proposalId: result.receipt.proposalId,
    });
    if (!published) throw Error('Missing retained answer');
    expect(published.envelope.proposalDigest).not.toBe(
      result.receipt.proposalDigest,
    );
    const reference: SharedResultRef = {
      version: TASK_ROOM_SHARED_RESULT_VERSION,
      projectId: room.projectId,
      taskId: room.taskId,
      taskCreatedAt,
      conversationId: 'shared-conversation',
      originSessionId: 'task:origin',
      sessionId,
      turnId,
      sequence: result.receipt.coordinate.seq,
      proposalDigest: published.envelope.proposalDigest,
      contentDigest: digest(text),
    };
    return { reference, intentDigest: result.receipt.proposalDigest };
  };
  const { reference, intentDigest } = await append('turn-1', markdown);
  // The shared turn binding is a fixture. Publication, membership and
  // retained history are read through their stores.
  const binding: SharedResultBinding = {
    reference,
    room,
    scope,
    shareId: publication.shareId,
    agentId: agent.agentId,
  };
  const access = (principalId: string): SharedResultReadAuthority => ({
    current: () =>
      admit(principalId)?.shareId === binding.shareId ? binding : undefined,
    findByProposal: (proposalId) =>
      source.history.findByProposal({
        grant: grant('history-read', principalId),
        proposalId,
      }),
  });
  return {
    reference,
    binding,
    access: access(reader.id),
    ownerAccess: access(owner.id),
    intentDigest,
    append,
    async restart() {
      await source.close();
      source = start();
    },
    revoke() {
      members.changeMember(scope, owner, reader.id, 1, {
        role: 'viewer',
        status: 'revoked',
      });
    },
    replace() {
      shares.unshare(room.taskId, publication.shareId);
      publish();
    },
  };
}

test('an Owner and Viewer read the same retained Markdown after a newer answer and restart', async () => {
  const f = await fixture();
  await expect(
    resolveSharedTaskRoomResult(f.reference, f.ownerAccess),
  ).resolves.toEqual({ reference: f.reference, markdown });
  const { reference: next } = await f.append('turn-2', 'Different answer');
  await f.restart();
  const selection = { ...f.reference };
  const result = resolveSharedTaskRoomResult(selection, f.access);
  Object.assign(selection, next);
  await expect(result).resolves.toEqual({ reference: f.reference, markdown });
  const findByProposal = vi.fn(f.access.findByProposal);
  for (const changed of [
    next,
    { ...f.reference, conversationId: 'other' },
    { ...f.reference, originSessionId: 'other' },
    { ...f.reference, taskCreatedAt: '2026-10-10T00:00:00.000Z' },
  ]) {
    await expect(
      resolveSharedTaskRoomResult(changed, { ...f.access, findByProposal }),
    ).resolves.toBeUndefined();
  }
  await expect(
    resolveSharedTaskRoomResult(f.reference, {
      current: () => undefined,
      findByProposal,
    }),
  ).resolves.toBeUndefined();
  for (const scopePatch of [
    { localProjectId: 'other' },
    { localProjectSlug: 'other' },
  ]) {
    await expect(
      resolveSharedTaskRoomResult(f.reference, {
        current: () => ({ ...f.binding, scope: { ...scope, ...scopePatch } }),
        findByProposal,
      }),
    ).resolves.toBeUndefined();
  }
  expect(findByProposal).not.toHaveBeenCalled();
});

test('a witness cannot substitute different bytes, coordinates, session, or author for a retained answer', async () => {
  const f = await fixture();
  const record = await f.access.findByProposal(
    sharedRoomAnswerIdentity(f.reference).proposalId,
  );
  if (!record) throw Error('Expected published record');
  for (const changed of [
    {
      ...record,
      principal: {
        kind: 'member' as const,
        principalId: reader.id,
        deviceId: agent.deviceId,
      },
    },
    { ...record, principal: { ...agent, deviceId: 'agent-session:other' } },
    { ...record, correlationId: 'room-answer:other' },
    { ...record, causationId: 'other' },
    { ...record, scope: { ...room, projectSlug: 'other' } },
  ]) {
    await expect(
      resolveSharedTaskRoomResult(f.reference, {
        ...f.access,
        findByProposal: async () => changed,
      }),
    ).resolves.toBeUndefined();
  }
  for (const patch of [
    { contentDigest: digest(`${markdown} private tail`) },
    { sequence: f.reference.sequence + 1 },
    { proposalDigest: f.intentDigest },
    { sessionId: 'other' },
    { turnId: 'other' },
  ]) {
    const reference = { ...f.reference, ...patch };
    await expect(
      resolveSharedTaskRoomResult(reference, {
        current: () => ({ ...f.binding, reference }),
        findByProposal: async () => record,
      }),
    ).resolves.toBeUndefined();
  }
  await expect(
    resolveSharedTaskRoomResult(f.reference, {
      ...f.access,
      current: () => ({ ...f.binding, agentId: 'other' }),
    }),
  ).resolves.toBeUndefined();
  await expect(
    resolveSharedTaskRoomResult(f.reference, {
      ...f.access,
      findByProposal: async () => undefined,
    }),
  ).resolves.toBeUndefined();
});

test('rechecks the original binding even when an in-flight caller replaces its authority method', async () => {
  const f = await fixture();
  const binding = structuredClone(f.binding);
  const access: SharedResultReadAuthority = {
    current: () => binding,
    async findByProposal(id) {
      const read = f.access.findByProposal(id);
      binding.reference.conversationId = 'another-thread';
      access.current = () => f.binding;
      return read;
    },
  };
  await expect(
    resolveSharedTaskRoomResult(f.reference, access),
  ).resolves.toBeUndefined();
  expect(binding.reference.conversationId).toBe('another-thread');
});

test.each(['revoke', 'replace'] as const)(
  'access loss after the verified lookup withholds the answer (%s)',
  async (action) => {
    const f = await fixture();
    let located = false;
    const result = await resolveSharedTaskRoomResult(f.reference, {
      ...f.access,
      async findByProposal(proposalId) {
        const record = await f.access.findByProposal(proposalId);
        located = !!record;
        f[action]();
        return record;
      },
    });
    expect(located).toBe(true);
    expect(f.access.current()).toBeUndefined();
    expect(result).toBeUndefined();
    if (action === 'revoke') {
      await expect(
        resolveSharedTaskRoomResult(f.reference, f.ownerAccess),
      ).resolves.toEqual({ reference: f.reference, markdown });
    }
    await expect(
      resolveSharedTaskRoomResult(f.reference, f.access),
    ).resolves.toBeUndefined();
  },
);
