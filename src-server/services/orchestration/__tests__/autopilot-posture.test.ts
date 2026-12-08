import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { DELEGATION_PROVENANCE_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AutopilotGrantStore } from '../../../security/autopilot-grants.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { createLogger } from '../../../utils/logger.js';
import { ApprovalPosture } from '../approval-posture.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const logger = createLogger({
  name: 'autopilot-posture-test',
  level: 'error',
});
const OWNER = 'local-operator';

function setManagedMaxApprovalMode(mode: 'ask' | 'auto' | 'never' | null) {
  if (!mode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode: mode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

const emptyRegistry: IProviderAdapterRegistry = {
  register() {},
  get: () => undefined,
  list: () => [],
};

afterEach(() => {
  setManagedMaxApprovalMode(null);
});

describe('ApprovalPosture with bounded Autopilot', () => {
  it('keeps workspace confinement, resolves never while active, does not leak into effectiveLevel, and restores pre-grant posture on revoke', async () => {
    let active = false;
    const posture = new ApprovalPosture({
      autopilotActive: () => active,
      resolveStationDefault: async () => 'ask',
    });

    const initial = await posture.resolve({
      threadId: 'thread-1',
      provider: 'codex',
      phase: 'start',
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
    expect(initial?.approvalMode).toBe('auto');

    // Activate Autopilot: confinement MUST stay `workspace` (never `host`).
    active = true;
    expect(posture.startConfinement('thread-1', undefined)).toBe('workspace');
    expect(posture.standingConfinement('thread-1', 'workspace')).toBe(
      'workspace',
    );
    const duringAutopilot = await posture.resolve({
      threadId: 'thread-1',
      provider: 'codex',
      phase: 'turn',
      confinement: 'workspace',
    });
    expect(duringAutopilot?.approvalMode).toBe('never');

    // effectiveLevel MUST NOT report `never` so delegated children do not
    // permanently inherit `never` in DELEGATION_APPROVAL_DEFAULT_METADATA_KEY.
    expect(await posture.effectiveLevel({ threadId: 'thread-1' })).toBe('auto');

    // Revoke Autopilot: next turn snaps back immediately to pre-grant `auto`.
    active = false;
    const afterRevoke = await posture.resolve({
      threadId: 'thread-1',
      provider: 'codex',
      phase: 'turn',
      confinement: 'workspace',
    });
    expect(afterRevoke?.approvalMode).toBe('auto');
  });

  it('captures Project default when started under Autopilot and restores it on revoke', async () => {
    let active = true;
    const posture = new ApprovalPosture({
      autopilotActive: () => active,
      resolveStationDefault: async () => 'ask',
      resolveProjectDefault: async () => 'auto' as const,
    });

    const started = await posture.resolve({
      threadId: 'thread-proj',
      provider: 'codex',
      phase: 'start',
      confinement: 'workspace',
      project: {
        projectSlug: 'station',
        lastUsedApplies: true,
      },
    });
    expect(started?.approvalMode).toBe('never');

    // Explicit autopilotActive: false (e.g. an automation turn queued into an
    // interactive chat) overrides the live callback and restores `auto`.
    const automationTurn = await posture.resolve({
      threadId: 'thread-proj',
      provider: 'codex',
      phase: 'turn',
      confinement: 'workspace',
      autopilotActive: false,
    });
    expect(automationTurn?.approvalMode).toBe('auto');

    // Subsequent interactive turn under active Autopilot returns to `never`,
    // then revoking Autopilot restores the Project default (`auto`).
    const interactiveAgain = await posture.resolve({
      threadId: 'thread-proj',
      provider: 'codex',
      phase: 'turn',
      confinement: 'workspace',
    });
    expect(interactiveAgain?.approvalMode).toBe('never');

    active = false;
    const afterRevoke = await posture.resolve({
      threadId: 'thread-proj',
      provider: 'codex',
      phase: 'turn',
      confinement: 'workspace',
    });
    expect(afterRevoke?.approvalMode).toBe('auto');
  });

  it('never overrides managed approval ceiling', async () => {
    setManagedMaxApprovalMode('auto');
    const posture = new ApprovalPosture({
      autopilotActive: () => true,
      resolveStationDefault: async () => 'ask',
    });

    expect(posture.startConfinement('thread-2', undefined)).toBe('workspace');
    expect(posture.standingConfinement('thread-2', 'workspace')).toBe(
      'workspace',
    );
    const resolved = await posture.resolve({
      threadId: 'thread-2',
      provider: 'codex',
      phase: 'start',
      confinement: 'workspace',
    });
    expect(resolved?.approvalMode).toBe('ask');
  });
});

describe('OrchestrationService real Autopilot lineage, provenance, owner, and steering scope', () => {
  function recordStarted(
    eventStore: EventStore,
    sessionId: string,
    options: {
      conversationId?: string;
      predecessorSessionId?: string;
      ownerUserId?: string;
      provenance?: 'runtime-attested' | 'caller-derived' | 'direct-claim';
      delegation?: Record<string, unknown>;
      dispatchOrigin?: 'interactive' | 'automation' | 'delegation';
    },
  ) {
    const nowIso = new Date().toISOString();
    if (options.predecessorSessionId) {
      eventStore.reserveNextConversationSession({
        conversationId: options.conversationId ?? options.predecessorSessionId,
        predecessorSessionId: options.predecessorSessionId,
        proposedSessionId: sessionId,
        createdAt: nowIso,
      });
    }
    eventStore.upsertSession({
      provider: 'codex',
      threadId: sessionId,
      status: 'ready',
      createdAt: nowIso,
      updatedAt: nowIso,
    } as never);
    eventStore.appendEvent({
      eventId: `${sessionId}:started`,
      provider: 'codex',
      threadId: sessionId,
      sessionId,
      createdAt: new Date().toISOString(),
      method: 'session.started',
      metadata: {
        ...(options.ownerUserId ? { userId: options.ownerUserId } : {}),
        ...(options.provenance
          ? { [DELEGATION_PROVENANCE_METADATA_KEY]: options.provenance }
          : {}),
        ...(options.delegation ? { delegation: options.delegation } : {}),
      },
    } as never);
    if (options.dispatchOrigin) {
      eventStore.appendEvent({
        eventId: `${sessionId}:turn`,
        provider: 'codex',
        threadId: sessionId,
        sessionId,
        createdAt: new Date().toISOString(),
        method: 'turn.started',
        turnId: `${sessionId}:turn-1`,
        prompt: 'test',
        dispatchOrigin: options.dispatchOrigin,
      } as never);
    }
  }

  it('walks only runtime-attested delegation edges, enforces owner & automation boundaries, and handles overlapping grants', async () => {
    const tmp = makeTempDir('station-autopilot-orch-');
    const eventStore = new EventStore(join(tmp, 'events.db'));
    const grantStore = new AutopilotGrantStore(tmp, logger, {
      bootId: 'boot-1',
    });
    const service = new OrchestrationService({
      adapterRegistry: emptyRegistry,
      eventBus: new EventBus(),
      eventStore,
      logger,
    });
    service.setAutopilotGrantResolver((target) =>
      grantStore.activeGrantsFor(target),
    );

    // Operator root -> attested child -> attested nested grandchild.
    recordStarted(eventStore, 'conv-root', {
      ownerUserId: OWNER,
      dispatchOrigin: 'interactive',
    });
    recordStarted(eventStore, 'conv-child', {
      ownerUserId: OWNER,
      provenance: 'runtime-attested',
      delegation: {
        rootConversationId: 'conv-root',
        parentConversationId: 'conv-root',
        parentSessionId: 'conv-root',
      },
      dispatchOrigin: 'delegation',
    });
    recordStarted(eventStore, 'conv-grandchild', {
      ownerUserId: OWNER,
      provenance: 'runtime-attested',
      delegation: {
        rootConversationId: 'conv-root',
        parentConversationId: 'conv-child',
        parentSessionId: 'conv-child',
      },
      dispatchOrigin: 'delegation',
    });

    // Continuation successor of conv-root (NOT a delegation child).
    recordStarted(eventStore, 'sess-successor', {
      conversationId: 'conv-root',
      predecessorSessionId: 'conv-root',
      ownerUserId: OWNER,
      dispatchOrigin: 'interactive',
    });

    // Forged `direct-claim` into conv-root (same owner and different owner).
    recordStarted(eventStore, 'conv-forged', {
      ownerUserId: OWNER,
      provenance: 'direct-claim',
      delegation: {
        rootConversationId: 'conv-root',
        parentConversationId: 'conv-root',
        parentSessionId: 'conv-root',
      },
    });
    recordStarted(eventStore, 'conv-mallory', {
      ownerUserId: 'mallory',
      provenance: 'direct-claim',
      delegation: {
        rootConversationId: 'conv-root',
        parentConversationId: 'conv-root',
        parentSessionId: 'conv-root',
      },
    });

    // Operator's unattended automation session and an attested child spawned by it.
    recordStarted(eventStore, 'conv-auto', {
      ownerUserId: OWNER,
      dispatchOrigin: 'automation',
    });
    recordStarted(eventStore, 'conv-auto-child', {
      ownerUserId: OWNER,
      provenance: 'runtime-attested',
      delegation: {
        rootConversationId: 'conv-auto',
        parentConversationId: 'conv-auto',
        parentSessionId: 'conv-auto',
      },
      dispatchOrigin: 'delegation',
    });

    // Arm a conversation-tree grant on conv-root.
    const rootGrant = await grantStore.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
        expiry: { kind: 'duration', seconds: 3600 },
      },
      OWNER,
      () => {},
    );

    // Root, child, grandchild, and continuation successor inherit conv-root grant.
    expect(service.autopilotGrantFor('conv-root')?.id).toBe(rootGrant.id);
    expect(service.autopilotGrantFor('conv-child')?.id).toBe(rootGrant.id);
    expect(service.autopilotGrantFor('conv-grandchild')?.id).toBe(rootGrant.id);
    expect(service.autopilotGrantFor('sess-successor')?.id).toBe(rootGrant.id);

    // Forged direct-claim and Mallory NEVER inherit the tree grant.
    expect(service.autopilotGrantFor('conv-forged')).toBeUndefined();
    expect(service.autopilotGrantFor('conv-mallory')).toBeUndefined();

    // A scheduled automation turn queued into an interactive chat is excluded.
    expect(
      service.isAutopilotActiveFor('conv-root', {
        dispatchOrigin: 'automation',
      }),
    ).toBe(false);
    expect(
      service.isAutopilotActiveFor('conv-root', {
        dispatchOrigin: 'task-dispatch',
      }),
    ).toBe(false);

    // Arm a user-wide grant for OWNER: still excludes Mallory, automations,
    // AND children delegated from an automation!
    await grantStore.create(
      {
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 3600 },
      },
      OWNER,
      () => {},
    );
    expect(service.autopilotGrantFor('conv-mallory')).toBeUndefined();
    expect(service.autopilotGrantFor('conv-auto')).toBeUndefined();
    expect(service.autopilotGrantFor('conv-auto-child')).toBeUndefined();

    // Revoking all grants immediately closes posture.
    await grantStore.revokeAll(() => {});
    expect(service.isAutopilotActiveFor('conv-root')).toBe(false);
    expect(service.isAutopilotActiveFor('conv-grandchild')).toBe(false);

    eventStore.close();
  });
});
