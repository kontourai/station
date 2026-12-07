import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../utils/logger.js';
import {
  AutopilotAuditWriteError,
  AutopilotGrantStore,
  autopilotGrantKeyPath,
} from '../autopilot-grants.js';
import {
  installManagedApprovalCeiling,
  ManagedApprovalCeilingRefusedError,
} from '../managed-approval-ceiling.js';

const makeTempDir = trackTempDirs();
const logger = createLogger({ name: 'autopilot-grant-test', level: 'silent' });
const OWNER = 'local-operator';

function grantsPath(home: string): string {
  return join(home, 'security', 'autopilot-grants.json');
}

function auditPath(home: string): string {
  return join(home, 'security', 'autopilot-audit.jsonl');
}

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

afterEach(() => {
  setManagedMaxApprovalMode(null);
});

describe('AutopilotGrantStore', () => {
  it('signs grants, binds ownerPrincipalId, writes audit lines, and revokes cleanly', async () => {
    const home = makeTempDir('station-autopilot-');
    let now = 1_700_000_000_000;
    const store = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => now,
      monotonicNowNs: () => 1_000_000_000n,
    });

    const created = await store.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
        expiry: { kind: 'duration', seconds: 3600 },
        reason: 'implementing slice 1',
      },
      OWNER,
      () => {},
    );
    expect(created.ownerPrincipalId).toBe(OWNER);
    expect(created.expiresAt).toBe(now + 3_600_000);
    expect(
      store.activeGrantFor({
        ownerPrincipalId: OWNER,
        conversationId: 'conv-child',
        ancestorConversationIds: ['conv-root'],
      })?.id,
    ).toBe(created.id);
    // Different owner or missing owner fails closed.
    expect(
      store.activeGrantFor({
        ownerPrincipalId: 'mallory',
        conversationId: 'conv-root',
      }),
    ).toBeUndefined();
    expect(
      store.activeGrantFor({ conversationId: 'conv-root' }),
    ).toBeUndefined();

    const auditLines = readFileSync(auditPath(home), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(auditLines).toHaveLength(1);
    expect(auditLines[0]).toMatchObject({
      action: 'activate',
      grantId: created.id,
      ownerPrincipalId: OWNER,
      createdBy: 'operator',
    });

    now += 1000;
    expect(await store.revoke(created.id, () => {})).toBe(true);
    expect(store.readActive()).toEqual([]);
    expect(await store.revoke('not-a-uuid', () => {})).toBe(false);
    expect(await store.revoke(created.id, () => {})).toBe(false);
  });

  it('rejects replaying an older signed snapshot or revoked grant entry', async () => {
    const home = makeTempDir('station-autopilot-replay-');
    const now = 1_700_000_000_000;
    const store = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => now,
      monotonicNowNs: () => 1_000_000_000n,
    });

    const created = await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 3600 } },
      OWNER,
      () => {},
    );
    const snapshotBeforeRevoke = readFileSync(grantsPath(home), 'utf8');

    expect(await store.revoke(created.id, () => {})).toBe(true);
    expect(store.readActive()).toEqual([]);

    // Attempt to restore the previously valid signed file from before revoke.
    writeFileSync(grantsPath(home), snapshotBeforeRevoke);
    expect(store.readActive()).toEqual([]);
    expect(store.ignoredEntries()).toBe(1);
  });

  it('makes expiration irreversible across second reads and restarts under rolled-back clocks', async () => {
    const home = makeTempDir('station-autopilot-mono-');
    let now = 1_700_000_000_000;
    let monoNs = 0n;
    const store = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => now,
      monotonicNowNs: () => monoNs,
    });

    const grant = await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 60 } },
      OWNER,
      () => {},
    );
    expect(store.readActive()).toHaveLength(1);

    // Advance monotonic clock past 60s while rolling wall clock backward.
    now -= 120_000;
    monoNs += 61_000_000_000n;
    expect(store.readActive()).toEqual([]);
    // Second read under the same rolled-back wall clock must NOT reactivate.
    expect(store.readActive()).toEqual([]);
    await store.flushPendingPersistence();

    // Restarting Station under the same rolled-back wall clock must NOT reactivate.
    const restarted = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-2',
      now: () => now,
      monotonicNowNs: () => 0n,
    });
    expect(restarted.readActive()).toEqual([]);
    expect(
      restarted.activeGrantFor({
        ownerPrincipalId: OWNER,
        conversationId: 'conv-1',
      }),
    ).toBeUndefined();
    // A slight backward NTP correction before creating a new grant must not
    // cause the brand-new grant to self-expire on its first read.
    const ntpHome = makeTempDir('station-autopilot-ntp-');
    let ntpNow = 1_700_000_010_000;
    const ntpStore = new AutopilotGrantStore(ntpHome, logger, {
      bootId: 'boot-1',
      now: () => ntpNow,
      monotonicNowNs: () => 0n,
    });
    await ntpStore.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
      OWNER,
      () => {},
    );
    expect(ntpStore.readActive()).toHaveLength(1);
    ntpNow -= 5_000; // 5-second backward NTP adjustment
    const fresh = await ntpStore.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
      OWNER,
      () => {},
    );
    expect(ntpStore.readActive()?.some((g) => g.id === fresh.id)).toBe(true);
    expect(grant.id).toBeTruthy();
  });

  it('invalidates until-restart grants on a new bootId while keeping active duration grants', async () => {
    const home = makeTempDir('station-autopilot-boot-');
    const now = 1_700_000_000_000;
    const storeA = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-a',
      now: () => now,
      monotonicNowNs: () => 0n,
    });
    await storeA.create(
      { scope: { kind: 'user' }, expiry: { kind: 'until-restart' } },
      OWNER,
      () => {},
    );
    const durationGrant = await storeA.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
        expiry: { kind: 'duration', seconds: 3600 },
      },
      OWNER,
      () => {},
    );
    expect(storeA.readActive()).toHaveLength(2);

    const storeB = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-b',
      now: () => now + 1000,
      monotonicNowNs: () => 0n,
    });
    const surviving = storeB.readActive();
    expect(surviving?.map((g) => g.id)).toEqual([durationGrant.id]);
  });

  it('reflects replacement from a second store after a warm read', async () => {
    const home = makeTempDir('station-autopilot-two-stores-');
    const now = 1_700_000_000_000;
    const storeA = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => now,
      monotonicNowNs: () => 0n,
    });
    const storeB = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => now,
      monotonicNowNs: () => 0n,
    });

    const g1 = await storeA.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 3600 } },
      OWNER,
      () => {},
    );
    expect(storeB.readActive()?.map((g) => g.id)).toEqual([g1.id]);

    expect(await storeA.revoke(g1.id, () => {})).toBe(true);
    // Warm-read storeB sees the replacement immediately.
    expect(storeB.readActive()).toEqual([]);
  });

  it('ignores tampered files and refuses activation when audit fails, while failed revoke still suppresses authority', async () => {
    const home = makeTempDir('station-autopilot-audit-');
    let failAudit = true;
    const store = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-1',
      now: () => 1_700_000_000_000,
      monotonicNowNs: () => 0n,
      appendAudit: () => {
        if (failAudit) throw new Error('ENOSPC');
      },
    });

    await expect(
      store.create(
        { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
        OWNER,
        () => {},
      ),
    ).rejects.toBeInstanceOf(AutopilotAuditWriteError);
    expect(store.readActive()).toEqual([]);

    failAudit = false;
    const created = await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
      OWNER,
      () => {},
    );
    expect(store.readActive()).toHaveLength(1);

    // If audit fails during revoke, revoke throws 503-mapped error AND still
    // persists the revocation to disk so even a fresh restarted store never
    // resurrects the revoked grant.
    failAudit = true;
    await expect(store.revoke(created.id, () => {})).rejects.toBeInstanceOf(
      AutopilotAuditWriteError,
    );
    expect(store.readActive()).toEqual([]);
    const restartedAfterFailedAudit = new AutopilotGrantStore(home, logger, {
      bootId: 'boot-2',
      now: () => 1_700_000_000_000,
      monotonicNowNs: () => 0n,
    });
    expect(restartedAfterFailedAudit.readActive()).toEqual([]);

    // Tampered file on disk is ignored fail-closed.
    writeFileSync(
      grantsPath(home),
      JSON.stringify({ envelope: {}, mac: '0'.repeat(64) }),
    );
    expect(store.readActive()).toEqual([]);
    expect(store.ignoredEntries()).toBe(1);
  });

  it('fails closed on corrupt JSON or overly permissive key file', async () => {
    const home = makeTempDir('station-autopilot-key-');
    const store = new AutopilotGrantStore(home, logger, { bootId: 'boot-1' });
    writeFileSync(grantsPath(home), '{not-valid-json');
    expect(store.readActive()).toBeUndefined();

    if (process.platform !== 'win32') {
      chmodSync(autopilotGrantKeyPath(home), 0o644);
      const badKeyStore = new AutopilotGrantStore(home, logger, {
        bootId: 'boot-2',
      });
      expect(badKeyStore.readActive()).toBeUndefined();
    }
  });

  it('respects managed approval ceiling on create and readActive', async () => {
    const home = makeTempDir('station-autopilot-ceiling-');
    const store = new AutopilotGrantStore(home, logger, { bootId: 'boot-1' });
    await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
      OWNER,
      () => {},
    );
    expect(store.readActive()).toHaveLength(1);

    setManagedMaxApprovalMode('auto');
    expect(store.readActive()).toEqual([]);
    await expect(
      store.create(
        { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
        OWNER,
        () => {},
      ),
    ).rejects.toBeInstanceOf(ManagedApprovalCeilingRefusedError);
  });
});
