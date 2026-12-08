/**
 * `station security` — operator-only reads of Station's live security posture
 * and tamper-evident HMAC-chained security audit log.
 */

import {
  clampSecurityAuditLimit,
  type SecurityAuditEvent,
  type SecurityAuditVerificationResult,
  type SecurityPostureSummary,
} from '@kontourai/station-contracts/security-audit';
import {
  optionalValueFlag,
  type ParsedCoreArgs,
  printJsonMode,
  requestJson,
  requirePositional,
} from './core-api.js';

function unwrapEnvelope<T>(payload: unknown, endpoint: string): T {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if ('success' in record && 'data' in record) {
      return record.data as T;
    }
    return payload as T;
  }
  if (Array.isArray(payload)) {
    return payload as T;
  }
  throw new Error(`Unexpected response from ${endpoint}`);
}

function formatPostureHuman(posture: SecurityPostureSummary): string {
  const lines = [
    `Security posture (observed ${posture.observedAt}):`,
    `  Managed approval ceiling: ${posture.managedApprovalCeiling ?? 'none'}`,
    `  Approval guardian: ${posture.approvalGuardian.enabled ? `enabled (${posture.approvalGuardian.mode})` : 'disabled'}`,
    posture.unattendedGrants.available
      ? `  Unattended grants: ${posture.unattendedGrants.activeCount ?? 0} active, ${posture.unattendedGrants.revokedCount ?? 0} revoked`
      : `  Unattended grants: unavailable (${posture.unattendedGrants.error ?? 'unknown error'})`,
    `  Security audit chain: ${posture.auditLog.valid ? `valid (${posture.auditLog.eventCount} events, head seq ${posture.auditLog.headSeq})` : `INVALID (${posture.auditLog.problem ?? 'unknown'}${posture.auditLog.failedLine ? ` at line ${posture.auditLog.failedLine}` : ''})`}`,
  ];
  if (posture.confinement) {
    lines.push(
      `  Confinement engines (${posture.confinement.engines.length}):`,
    );
    for (const engine of posture.confinement.engines) {
      lines.push(
        `    - ${engine.engine}: ${engine.mechanism} (${engine.mechanismState}), network=${engine.restrictedNetwork?.state ?? 'unknown'}`,
      );
    }
  } else {
    lines.push('  Confinement preflight: not reported by this Station');
  }
  return lines.join('\n');
}

function formatVerifyHuman(result: SecurityAuditVerificationResult): string {
  if (result.valid) {
    return `Security audit log verified: ${result.eventCount} event(s), head seq ${result.headSeq}, head HMAC ${result.headHmac}`;
  }
  return [
    `Security audit log verification FAILED: ${result.problem ?? 'unknown'}`,
    ...(result.failedLine !== undefined
      ? [`  Failed line: ${result.failedLine}`]
      : []),
    ...(result.detail ? [`  Detail: ${result.detail}`] : []),
  ].join('\n');
}

function formatAuditEventsHuman(events: readonly SecurityAuditEvent[]): string {
  if (events.length === 0) {
    return 'No security audit events recorded.';
  }
  return events
    .map(
      (event) =>
        `#${event.seq} [${event.timestamp}] (${event.severity}) ${event.category}:${event.action} actor=${event.actor}${event.subject ? ` subject=${event.subject}` : ''}${event.detail ? ` — ${event.detail}` : ''}`,
    )
    .join('\n');
}

export async function runSecurityCommand(
  apiBase: string,
  parsed: ParsedCoreArgs,
): Promise<void> {
  const action = requirePositional(parsed, 0, 'security action');
  const jsonMode = parsed.flags.json === true;

  if (action === 'posture') {
    const raw = await requestJson(apiBase, '/api/security/posture');
    const posture = unwrapEnvelope<SecurityPostureSummary>(
      raw,
      '/api/security/posture',
    );
    if (jsonMode) {
      printJsonMode(posture, true);
      return;
    }
    console.log(formatPostureHuman(posture));
    return;
  }

  if (action === 'verify') {
    const raw = await requestJson(apiBase, '/api/security/audit/verify');
    const verification = unwrapEnvelope<SecurityAuditVerificationResult>(
      raw,
      '/api/security/audit/verify',
    );
    if (jsonMode) {
      printJsonMode(verification, true);
    } else {
      console.log(formatVerifyHuman(verification));
    }
    if (!verification.valid) {
      throw new Error(
        `Security audit chain verification failed (${verification.problem ?? 'unknown'}).`,
      );
    }
    return;
  }

  if (action === 'audit') {
    const limitFlag = optionalValueFlag(parsed, 'limit');
    const limit = clampSecurityAuditLimit(limitFlag);
    const raw = await requestJson(
      apiBase,
      `/api/security/audit/events?limit=${limit}`,
    );
    const events = unwrapEnvelope<SecurityAuditEvent[]>(
      raw,
      '/api/security/audit/events',
    );
    if (jsonMode) {
      printJsonMode(events, true);
      return;
    }
    console.log(formatAuditEventsHuman(events));
    return;
  }

  throw new Error(
    `Unknown security action: ${action}. Use 'posture', 'verify', or 'audit'.`,
  );
}
