import { describe, expect, test } from 'vitest';
import {
  canonicalSecurityAuditPayload,
  clampSecurityAuditLimit,
  isSecurityAuditEvent,
  SECURITY_AUDIT_DEFAULT_LIST_LIMIT,
  SECURITY_AUDIT_GENESIS_HMAC,
  SECURITY_AUDIT_MAX_LIST_LIMIT,
} from '../security-audit.js';

describe('security-audit contracts', () => {
  test('canonicalSecurityAuditPayload is deterministic regardless of key order', () => {
    const a = canonicalSecurityAuditPayload({
      seq: 1,
      timestamp: '2026-12-07T00:00:00.000Z',
      category: 'unattended-grant',
      action: 'grant',
      severity: 'warn',
      actor: 'operator',
      subject: 'tool:read_file',
      detail: 'granted',
      prevHmac: SECURITY_AUDIT_GENESIS_HMAC,
    });
    const b = canonicalSecurityAuditPayload({
      prevHmac: SECURITY_AUDIT_GENESIS_HMAC,
      detail: 'granted',
      subject: 'tool:read_file',
      actor: 'operator',
      severity: 'warn',
      action: 'grant',
      category: 'unattended-grant',
      timestamp: '2026-12-07T00:00:00.000Z',
      seq: 1,
    });
    expect(a).toBe(b);
  });

  test('isSecurityAuditEvent accepts valid events and rejects malformed entries', () => {
    const valid = {
      seq: 1,
      timestamp: '2026-12-07T00:00:00.000Z',
      category: 'policy',
      action: 'checked',
      severity: 'info',
      actor: 'operator',
      prevHmac: SECURITY_AUDIT_GENESIS_HMAC,
      hmac: 'a'.repeat(64),
    };
    expect(isSecurityAuditEvent(valid)).toBe(true);
    expect(isSecurityAuditEvent({ ...valid, seq: 0 })).toBe(false);
    expect(isSecurityAuditEvent({ ...valid, category: 'bogus' })).toBe(false);
    expect(isSecurityAuditEvent({ ...valid, hmac: 'not-hex' })).toBe(false);
    expect(isSecurityAuditEvent({ ...valid, extra: 'forged' })).toBe(false);
    expect(isSecurityAuditEvent(null)).toBe(false);
  });

  test('clampSecurityAuditLimit enforces bounds and defaults', () => {
    expect(clampSecurityAuditLimit(undefined)).toBe(
      SECURITY_AUDIT_DEFAULT_LIST_LIMIT,
    );
    expect(clampSecurityAuditLimit('0')).toBe(1);
    expect(clampSecurityAuditLimit(9999)).toBe(SECURITY_AUDIT_MAX_LIST_LIMIT);
    expect(clampSecurityAuditLimit('25')).toBe(25);
  });
});
