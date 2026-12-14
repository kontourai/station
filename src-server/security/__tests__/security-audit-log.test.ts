import { createHmac, randomBytes } from 'node:crypto';
import fs, {
  chmodSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import {
  SECURITY_AUDIT_GENESIS_HMAC,
  type SecurityAuditVerificationResult,
} from '@kontourai/station-contracts/security-audit';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  SecurityAuditLog,
  SecurityAuditWriteError,
  securityAuditHeadPath,
  securityAuditKeyPath,
  securityAuditLogPath,
} from '../security-audit-log.js';

const makeTempDir = trackTempDirs();

describe('SecurityAuditLog', () => {
  test('chains entries with HMAC-SHA256 and verifies clean chain from genesis', async () => {
    const home = makeTempDir('station-audit-');
    let tick = 0;
    const log = new SecurityAuditLog(home, {
      now: () => new Date(Date.UTC(2026, 11, 7, 12, 0, tick++)),
    });

    expect(log.verifyChain()).toEqual({
      valid: true,
      eventCount: 0,
      headSeq: 0,
      headHmac: SECURITY_AUDIT_GENESIS_HMAC,
    });

    const first = await log.recordPrivilegeTransition({
      category: 'unattended-grant',
      action: 'grant',
      severity: 'warn',
      actor: 'operator',
      subject: 'job-1:read_file',
      detail: 'Standing grant issued',
    });
    const second = await log.recordBestEffort({
      category: 'unattended-grant',
      action: 'revoke',
      severity: 'info',
      actor: 'operator',
      subject: 'job-1:read_file',
    });

    expect(first.seq).toBe(1);
    expect(first.prevHmac).toBe(SECURITY_AUDIT_GENESIS_HMAC);
    expect(second?.seq).toBe(2);
    expect(second?.prevHmac).toBe(first.hmac);

    expect(log.verifyChain()).toEqual({
      valid: true,
      eventCount: 2,
      headSeq: 2,
      headHmac: second!.hmac,
    });
    expect(log.readRecentEvents(10)).toEqual([first, second]);
  });

  test('detects tampering and refuses further privilege transitions (audit-or-deny)', async () => {
    const home = makeTempDir('station-audit-tamper-');
    const log = new SecurityAuditLog(home);

    await log.recordPrivilegeTransition({
      category: 'autopilot',
      action: 'activate',
      severity: 'critical',
      actor: 'operator',
      detail: '30m grant',
    });

    const logPath = securityAuditLogPath(home);
    const original = readFileSync(logPath, 'utf8');
    writeFileSync(logPath, original.replace('30m grant', '24h grant'), 'utf8');

    const verified = log.verifyChain();
    expect(verified.valid).toBe(false);
    expect(verified.problem).toBe('hmac-mismatch');
    expect(verified.failedLine).toBe(1);

    await expect(
      log.recordPrivilegeTransition({
        category: 'autopilot',
        action: 'activate',
        actor: 'operator',
      }),
    ).rejects.toThrow(SecurityAuditWriteError);

    // Best-effort never throws even when the chain is broken.
    const bestEffort = await log.recordBestEffort({
      category: 'autopilot',
      action: 'revoke',
      actor: 'operator',
    });
    expect(bestEffort).toBeNull();
  });

  test('reports missing-key when entries exist without the HMAC key', async () => {
    const home = makeTempDir('station-audit-missing-key-');
    const log = new SecurityAuditLog(home);

    await log.recordPrivilegeTransition({
      category: 'policy',
      action: 'ceiling-loaded',
      actor: 'system',
    });
    unlinkSync(securityAuditKeyPath(home));

    const verified = log.verifyChain();
    expect(verified.valid).toBe(false);
    expect(verified.problem).toBe('missing-key');
  });

  test('rejects group/world-readable key files and symlinked logs on POSIX', async () => {
    if (process.platform === 'win32') return;

    const home = makeTempDir('station-audit-perms-');
    const log = new SecurityAuditLog(home);
    await log.recordPrivilegeTransition({
      category: 'policy',
      action: 'init',
      actor: 'operator',
    });

    chmodSync(securityAuditKeyPath(home), 0o644);
    const badPerms = log.verifyChain();
    expect(badPerms.valid).toBe(false);
    expect(badPerms.problem).toBe('missing-key');

    chmodSync(securityAuditKeyPath(home), 0o600);
    expect(log.verifyChain().valid).toBe(true);

    const decoy = join(home, 'decoy.jsonl');
    writeFileSync(decoy, '', 'utf8');
    unlinkSync(securityAuditLogPath(home));
    symlinkSync(decoy, securityAuditLogPath(home));

    await expect(
      log.recordPrivilegeTransition({
        category: 'policy',
        action: 'symlink-test',
        actor: 'operator',
      }),
    ).rejects.toThrow(SecurityAuditWriteError);
  });

  test('serializes concurrent writes with contiguous sequence numbers', async () => {
    const home = makeTempDir('station-audit-concurrent-');
    const log = new SecurityAuditLog(home);

    const results = await Promise.all([
      log.recordPrivilegeTransition({
        category: 'approval',
        action: 'allow-1',
        actor: 'operator',
      }),
      log.recordPrivilegeTransition({
        category: 'approval',
        action: 'allow-2',
        actor: 'operator',
      }),
      log.recordPrivilegeTransition({
        category: 'approval',
        action: 'allow-3',
        actor: 'operator',
      }),
    ]);

    expect(results.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(log.verifyChain().valid).toBe(true);
    expect(log.verifyChain().eventCount).toBe(3);
  });

  test('detects log deletion, tail truncation, and unterminated trailing lines', async () => {
    const home = makeTempDir('station-audit-truncate-');
    const log = new SecurityAuditLog(home);
    const e1 = await log.recordPrivilegeTransition({
      category: 'unattended-grant',
      action: 'grant-1',
      actor: 'operator',
    });
    await log.recordPrivilegeTransition({
      category: 'unattended-grant',
      action: 'grant-2',
      actor: 'operator',
    });

    const logPath = securityAuditLogPath(home);
    const full = readFileSync(logPath, 'utf8');

    // Tail truncation back to entry 1 is caught by the signed head checkpoint.
    writeFileSync(logPath, `${JSON.stringify(e1)}\n`, 'utf8');
    expect(log.verifyChain()).toMatchObject({
      valid: false,
      problem: 'chain-break',
    });
    expect(() => log.readRecentEvents(10)).toThrow(SecurityAuditWriteError);

    // Full deletion of the log is caught by the signed head checkpoint.
    unlinkSync(logPath);
    expect(log.verifyChain()).toMatchObject({
      valid: false,
      problem: 'chain-break',
    });

    // Missing trailing newline is rejected before append.
    writeFileSync(logPath, full.trimEnd(), { encoding: 'utf8', mode: 0o600 });
    expect(log.verifyChain()).toMatchObject({
      valid: false,
      problem: 'corrupt-json',
    });

    // Restore full log, then delete the signed head checkpoint while key/log exist.
    writeFileSync(logPath, full, { encoding: 'utf8', mode: 0o600 });
    unlinkSync(securityAuditHeadPath(home));
    expect(log.verifyChain()).toMatchObject({
      valid: false,
      problem: 'chain-break',
    });

    // Deleting both log and checkpoint while the signing key remains is also detected.
    unlinkSync(logPath);
    expect(log.verifyChain()).toMatchObject({
      valid: false,
      problem: 'chain-break',
    });
  });

  test('readers see a valid chain throughout first publication', async () => {
    const home = makeTempDir('station-audit-publication-');
    const reader = new SecurityAuditLog(home);
    const observations: SecurityAuditVerificationResult[] = [];
    const open = fs.openSync;
    const spy = vi
      .spyOn(fs, 'openSync')
      .mockImplementation((path, flags, mode) => {
        const fd = open(path, flags, mode);
        if (typeof flags === 'number' && flags & fs.constants.O_CREAT) {
          observations.push(reader.verifyChain());
        }
        return fd;
      });
    syncBuiltinESMExports();
    try {
      await new SecurityAuditLog(home).recordPrivilegeTransition({
        category: 'policy',
        action: 'initialize',
        actor: 'operator',
      });
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
    expect(observations.length).toBeGreaterThan(0);
    for (const result of observations)
      expect(result).toMatchObject({ valid: true });
    expect(reader.verifyChain()).toMatchObject({ valid: true, eventCount: 1 });
  });

  test('verification spanning the first append does not report a deleted checkpoint', async () => {
    const home = makeTempDir('station-audit-interleaved-');
    const log = new SecurityAuditLog(home);
    await log.recordPrivilegeTransition({
      category: 'policy',
      action: 'initialize',
      actor: 'operator',
    });
    const security = join(home, 'security');
    const pending = join(home, 'pending');
    fs.renameSync(security, pending);
    // Make the completed write visible immediately after the first missing
    // checkpoint observation, before the verifier reads the log and key.
    const open = fs.openSync;
    const spy = vi
      .spyOn(fs, 'openSync')
      .mockImplementation((path, flags, mode) => {
        try {
          return open(path, flags, mode);
        } catch (error) {
          if (path === securityAuditHeadPath(home))
            fs.renameSync(pending, security);
          throw error;
        }
      });
    syncBuiltinESMExports();
    try {
      expect(log.verifyChain()).toMatchObject({ valid: true, eventCount: 1 });
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  test('remains recoverable if first append fails after key + genesis checkpoint creation', async () => {
    const home = makeTempDir('station-audit-genesis-init-');
    const trustDir = join(home, 'security', 'trust');
    mkdirSync(trustDir, { recursive: true, mode: 0o700 });
    chmodSync(join(home, 'security'), 0o700);
    chmodSync(trustDir, 0o700);

    // Simulate process exit right after loadOrCreateKey published the key and
    // signed seq:0 genesis checkpoint, before security-events.jsonl existed.
    const key = randomBytes(32);
    writeFileSync(securityAuditKeyPath(home), key, { mode: 0o600 });
    const sig = createHmac('sha256', key)
      .update(`audit-head:v1:0:${SECURITY_AUDIT_GENESIS_HMAC}`, 'utf8')
      .digest('hex');
    writeFileSync(
      securityAuditHeadPath(home),
      `${JSON.stringify({ seq: 0, headHmac: SECURITY_AUDIT_GENESIS_HMAC, sig })}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );

    const log = new SecurityAuditLog(home);
    expect(log.verifyChain()).toMatchObject({
      valid: true,
      eventCount: 0,
      headSeq: 0,
      headHmac: SECURITY_AUDIT_GENESIS_HMAC,
    });

    const first = await log.recordPrivilegeTransition({
      category: 'policy',
      action: 'after-init-crash',
      actor: 'operator',
    });
    expect(first.seq).toBe(1);
    expect(log.verifyChain()).toMatchObject({
      valid: true,
      eventCount: 1,
      headSeq: 1,
      headHmac: first.hmac,
    });
  });

  test('serializes concurrent writes across separate SecurityAuditLog instances via file lock', async () => {
    const home = makeTempDir('station-audit-multi-instance-');
    const a = new SecurityAuditLog(home);
    const b = new SecurityAuditLog(home);

    const results = await Promise.all([
      a.recordPrivilegeTransition({
        category: 'approval',
        action: 'instance-a-1',
        actor: 'operator',
      }),
      b.recordPrivilegeTransition({
        category: 'approval',
        action: 'instance-b-1',
        actor: 'operator',
      }),
      a.recordPrivilegeTransition({
        category: 'approval',
        action: 'instance-a-2',
        actor: 'operator',
      }),
    ]);

    expect(results.map((r) => r.seq).sort((x, y) => x - y)).toEqual([1, 2, 3]);
    expect(a.verifyChain()).toMatchObject({ valid: true, eventCount: 3 });
  });
});
