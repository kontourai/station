import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import type { Logger } from '../../utils/logger.js';
import {
  AutopilotAuditWriteError,
  AutopilotGrantStore,
  autopilotAuditLogPath,
  autopilotGrantKeyPath,
  autopilotGrantsFilePath,
} from '../autopilot-grants.js';
import {
  installManagedApprovalCeiling,
  ManagedApprovalCeilingRefusedError,
} from '../managed-approval-ceiling.js';

function setCeiling(maxApprovalMode: 'ask' | 'auto' | null): void {
  if (!maxApprovalMode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

const makeTempDir = trackTempDirs();

function makeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    trace: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

describe('AutopilotGrantStore', () => {
  afterEach(() => {
    setCeiling(null);
  });

  it('creates, signs, verifies, audits, and revokes duration grants', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const wallNow = 1_700_000_000_000;
    const monoNow = 10_000_000_000n;
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
      now: () => wallNow,
      monotonicNowNs: () => monoNow,
    });

    const created = await store.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
        expiry: { kind: 'duration', seconds: 3600 },
        reason: 'Overnight build',
      },
      () => {},
    );

    expect(created.scope).toEqual({
      kind: 'conversation-tree',
      rootConversationId: 'conv-root',
    });
    expect(created.expiresAt).toBe(wallNow + 3_600_000);
    expect(
      store.activeGrantFor({
        conversationId: 'conv-child',
        ancestorConversationIds: ['conv-root'],
      })?.id,
    ).toBe(created.id);
    expect(
      store.activeGrantFor({ conversationId: 'conv-unrelated' }),
    ).toBeUndefined();

    const auditLines = readFileSync(autopilotAuditLogPath(home), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(auditLines).toHaveLength(1);
    expect(auditLines[0]).toMatchObject({
      action: 'activate',
      grantId: created.id,
      createdBy: 'operator',
    });

    expect(await store.revoke(created.id, () => {})).toBe(true);
    expect(store.readActive()).toEqual([]);
    const afterRevoke = readFileSync(autopilotAuditLogPath(home), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(afterRevoke[1]).toMatchObject({
      action: 'revoke',
      grantId: created.id,
    });
  });

  it('enforces dual wall and monotonic deadlines against backward clock jumps', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    let wallNow = 1_700_000_000_000;
    let monoNow = 1_000_000_000n;
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
      now: () => wallNow,
      monotonicNowNs: () => monoNow,
    });

    await store.create(
      {
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 60 },
      },
      () => {},
    );

    wallNow -= 3_600_000;
    monoNow += 61_000_000_000n;
    expect(store.readActive()).toEqual([]);
  });

  it('invalidates until-restart grants on a new boot while preserving duration grants', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const wallNow = 1_700_000_000_000;
    const store1 = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
      now: () => wallNow,
    });

    const untilRestart = await store1.create(
      { scope: { kind: 'user' }, expiry: { kind: 'until-restart' } },
      () => {},
    );
    const timed = await store1.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
        expiry: { kind: 'duration', seconds: 3600 },
      },
      () => {},
    );
    expect(store1.readActive()?.map((g) => g.id)).toEqual([
      untilRestart.id,
      timed.id,
    ]);

    const store2 = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-2',
      now: () => wallNow + 10_000,
    });
    expect(store2.readActive()?.map((g) => g.id)).toEqual([timed.id]);
  });

  it('ignores tampered or unsigned grants on disk', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
    });
    await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 600 } },
      () => {},
    );

    const filePath = autopilotGrantsFilePath(home);
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    raw.push({
      grant: {
        id: '11111111-1111-4111-8111-111111111111',
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 3600 },
        createdAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
        createdBy: 'operator',
      },
      mac: '0'.repeat(64),
    });
    writeFileSync(filePath, JSON.stringify(raw), 'utf8');

    const active = store.readActive();
    expect(active).toHaveLength(1);
    expect(store.ignoredEntries()).toBe(1);
  });

  it('fails closed when the audit log cannot be written', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
      appendAudit: () => {
        throw new Error('ENOSPC');
      },
    });

    await expect(
      store.create(
        { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 300 } },
        () => {},
      ),
    ).rejects.toBeInstanceOf(AutopilotAuditWriteError);
    expect(store.readActive()).toEqual([]);
  });

  it('refuses creation and neutralizes active grants under a managed approval ceiling below never', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
    });

    await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 3600 } },
      () => {},
    );
    expect(store.readActive()).toHaveLength(1);

    setCeiling('auto');
    expect(store.readActive()).toEqual([]);
    expect(store.activeGrantFor({ conversationId: 'conv-1' })).toBeUndefined();
    await expect(
      store.create(
        { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 300 } },
        () => {},
      ),
    ).rejects.toBeInstanceOf(ManagedApprovalCeilingRefusedError);
  });

  it('disables standing grants if the signing key has unsafe permissions', () => {
    if (process.platform === 'win32') return;
    const home = makeTempDir('station-autopilot-grants-');
    const keyPath = autopilotGrantKeyPath(home);
    new AutopilotGrantStore(home, makeLogger());
    chmodSync(keyPath, 0o644);

    const store = new AutopilotGrantStore(home, makeLogger());
    expect(store.readActive()).toBeUndefined();
  });

  it('revokes all active grants via revokeAll', async () => {
    const home = makeTempDir('station-autopilot-grants-');
    const store = new AutopilotGrantStore(home, makeLogger(), {
      bootId: 'boot-1',
    });
    await store.create(
      { scope: { kind: 'user' }, expiry: { kind: 'duration', seconds: 300 } },
      () => {},
    );
    await store.create(
      {
        scope: { kind: 'conversation-tree', rootConversationId: 'c1' },
        expiry: { kind: 'duration', seconds: 300 },
      },
      () => {},
    );
    expect(store.readActive()).toHaveLength(2);
    expect(await store.revokeAll(() => {})).toBe(2);
    expect(store.readActive()).toEqual([]);
  });
});
