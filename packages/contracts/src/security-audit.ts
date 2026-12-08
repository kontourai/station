/**
 * Pure domain contracts for Station's tamper-evident security audit log and
 * live security posture summary.
 */

import type { ConfinementPreflight } from './execution-confinement.js';
import type { ConcreteApprovalMode } from './provider.js';

export const SECURITY_AUDIT_GENESIS_HMAC = '0'.repeat(64);
export const SECURITY_AUDIT_MAX_LIST_LIMIT = 200;
export const SECURITY_AUDIT_DEFAULT_LIST_LIMIT = 50;

export const SECURITY_AUDIT_CATEGORIES = [
  'autopilot',
  'unattended-grant',
  'approval',
  'policy',
  'plugin',
  'secret',
  'confinement',
] as const;

export type SecurityAuditCategory = (typeof SECURITY_AUDIT_CATEGORIES)[number];

export const SECURITY_AUDIT_SEVERITIES = ['info', 'warn', 'critical'] as const;

export type SecurityAuditSeverity = (typeof SECURITY_AUDIT_SEVERITIES)[number];

export interface SecurityAuditEventPayload {
  seq: number;
  timestamp: string;
  category: SecurityAuditCategory;
  action: string;
  severity: SecurityAuditSeverity;
  actor: string;
  subject?: string;
  detail?: string;
  prevHmac: string;
}

export interface SecurityAuditEvent extends SecurityAuditEventPayload {
  hmac: string;
}

export type SecurityAuditVerifyProblem =
  | 'missing-key'
  | 'corrupt-json'
  | 'invalid-entry'
  | 'seq-gap'
  | 'chain-break'
  | 'hmac-mismatch';

export interface SecurityAuditVerificationResult {
  valid: boolean;
  eventCount: number;
  headSeq: number;
  headHmac: string;
  problem?: SecurityAuditVerifyProblem;
  failedLine?: number;
  detail?: string;
}

export interface SecurityPostureUnattendedGrants {
  available: boolean;
  activeCount?: number;
  revokedCount?: number;
  error?: string;
}

export interface SecurityPostureApprovalGuardian {
  enabled: boolean;
  mode: 'review' | 'enforce';
}

export interface SecurityPostureSummary {
  observedAt: string;
  managedApprovalCeiling: ConcreteApprovalMode | null;
  approvalGuardian: SecurityPostureApprovalGuardian;
  unattendedGrants: SecurityPostureUnattendedGrants;
  confinement: ConfinementPreflight | null;
  auditLog: SecurityAuditVerificationResult;
}

export function isSecurityAuditCategory(
  value: unknown,
): value is SecurityAuditCategory {
  return (
    typeof value === 'string' &&
    (SECURITY_AUDIT_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isSecurityAuditSeverity(
  value: unknown,
): value is SecurityAuditSeverity {
  return (
    typeof value === 'string' &&
    (SECURITY_AUDIT_SEVERITIES as readonly string[]).includes(value)
  );
}

/**
 * Deterministic canonical payload for HMAC-SHA256 chaining. Optional fields
 * are included only when defined so writer and verifier produce identical
 * bytes regardless of property insertion order.
 */
export function canonicalSecurityAuditPayload(
  entry: SecurityAuditEventPayload,
): string {
  const ordered: Record<string, unknown> = {
    seq: entry.seq,
    timestamp: entry.timestamp,
    category: entry.category,
    action: entry.action,
    severity: entry.severity,
    actor: entry.actor,
  };
  if (entry.subject !== undefined) {
    ordered.subject = entry.subject;
  }
  if (entry.detail !== undefined) {
    ordered.detail = entry.detail;
  }
  ordered.prevHmac = entry.prevHmac;
  return JSON.stringify(ordered);
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const ALLOWED_AUDIT_EVENT_KEYS: ReadonlySet<string> = new Set([
  'seq',
  'timestamp',
  'category',
  'action',
  'severity',
  'actor',
  'subject',
  'detail',
  'prevHmac',
  'hmac',
]);

export function isSecurityAuditEvent(
  value: unknown,
): value is SecurityAuditEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_AUDIT_EVENT_KEYS.has(key)) {
      return false;
    }
  }
  if (
    typeof record.seq !== 'number' ||
    !Number.isInteger(record.seq) ||
    record.seq < 1
  ) {
    return false;
  }
  if (
    typeof record.timestamp !== 'string' ||
    record.timestamp.trim().length === 0
  ) {
    return false;
  }
  if (!isSecurityAuditCategory(record.category)) {
    return false;
  }
  if (typeof record.action !== 'string' || record.action.trim().length === 0) {
    return false;
  }
  if (!isSecurityAuditSeverity(record.severity)) {
    return false;
  }
  if (typeof record.actor !== 'string' || record.actor.trim().length === 0) {
    return false;
  }
  if (record.subject !== undefined && typeof record.subject !== 'string') {
    return false;
  }
  if (record.detail !== undefined && typeof record.detail !== 'string') {
    return false;
  }
  if (
    typeof record.prevHmac !== 'string' ||
    !SHA256_HEX_RE.test(record.prevHmac)
  ) {
    return false;
  }
  if (typeof record.hmac !== 'string' || !SHA256_HEX_RE.test(record.hmac)) {
    return false;
  }
  return true;
}

export function clampSecurityAuditLimit(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.min(
      SECURITY_AUDIT_MAX_LIST_LIMIT,
      Math.max(1, Math.floor(raw)),
    );
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.min(
        SECURITY_AUDIT_MAX_LIST_LIMIT,
        Math.max(1, Math.floor(parsed)),
      );
    }
  }
  return SECURITY_AUDIT_DEFAULT_LIST_LIMIT;
}
