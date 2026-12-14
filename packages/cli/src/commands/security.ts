/**
 * `station security` — operator-only reads of Station's live security posture
 * and tamper-evident HMAC-chained security audit log.
 */

import { parseConfinementPreflight } from '@kontourai/station-contracts/execution-confinement';
import { isConcreteApprovalMode } from '@kontourai/station-contracts/provider';
import {
  clampSecurityAuditLimit,
  isSecurityAuditEvent,
  isSecurityAuditHmac,
  type SecurityAuditEvent,
  type SecurityAuditVerificationResult,
  type SecurityAuditVerifyProblem,
  type SecurityPostureSummary,
} from '@kontourai/station-contracts/security-audit';
import {
  optionalValueFlag,
  type ParsedCoreArgs,
  printJsonMode,
  requestJson,
  requirePositional,
} from './core-api.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const VALID_VERIFY_PROBLEMS: readonly SecurityAuditVerifyProblem[] = [
  'missing-key',
  'corrupt-json',
  'invalid-entry',
  'seq-gap',
  'chain-break',
  'hmac-mismatch',
];

/** Strip C0/DEL/C1 control characters before printing untrusted fields to a terminal. */
function sanitizeTerminalText(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional terminal control-character neutralization
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

function parseVerificationResult(
  record: unknown,
  endpoint: string,
): SecurityAuditVerificationResult {
  if (!isRecord(record)) {
    throw new Error(
      `Invalid security verification response from ${endpoint} (expected object).`,
    );
  }
  const problem = VALID_VERIFY_PROBLEMS.find(
    (value) => value === record.problem,
  );
  if (
    typeof record.valid !== 'boolean' ||
    typeof record.eventCount !== 'number' ||
    !Number.isInteger(record.eventCount) ||
    record.eventCount < 0 ||
    typeof record.headSeq !== 'number' ||
    !Number.isInteger(record.headSeq) ||
    record.headSeq < 0 ||
    !isSecurityAuditHmac(record.headHmac) ||
    (record.problem !== undefined && problem === undefined) ||
    (record.failedLine !== undefined &&
      (typeof record.failedLine !== 'number' ||
        !Number.isInteger(record.failedLine) ||
        record.failedLine < 1)) ||
    (record.detail !== undefined && typeof record.detail !== 'string')
  ) {
    throw new Error(
      `Invalid security verification response from ${endpoint}: missing or invalid verification fields.`,
    );
  }
  return {
    valid: record.valid,
    eventCount: record.eventCount,
    headSeq: record.headSeq,
    headHmac: record.headHmac,
    problem,
    failedLine: record.failedLine,
    detail: record.detail,
  };
}

function parsePostureResponse(
  record: unknown,
  endpoint: string,
): SecurityPostureSummary {
  if (!isRecord(record)) {
    throw new Error(
      `Invalid security posture response from ${endpoint} (expected object).`,
    );
  }
  const guardian = record.approvalGuardian;
  const unattended = record.unattendedGrants;
  const ceiling = record.managedApprovalCeiling;
  const confinement =
    record.confinement === null
      ? null
      : parseConfinementPreflight(record.confinement);
  if (
    typeof record.observedAt !== 'string' ||
    (ceiling !== null && !isConcreteApprovalMode(ceiling)) ||
    confinement === undefined ||
    !isRecord(guardian) ||
    typeof guardian.enabled !== 'boolean' ||
    (guardian.mode !== 'review' && guardian.mode !== 'enforce') ||
    !isRecord(unattended) ||
    typeof unattended.available !== 'boolean' ||
    (unattended.activeCount !== undefined &&
      (typeof unattended.activeCount !== 'number' ||
        !Number.isInteger(unattended.activeCount) ||
        unattended.activeCount < 0)) ||
    (unattended.revokedCount !== undefined &&
      (typeof unattended.revokedCount !== 'number' ||
        !Number.isInteger(unattended.revokedCount) ||
        unattended.revokedCount < 0)) ||
    (unattended.error !== undefined && typeof unattended.error !== 'string')
  ) {
    throw new Error(
      `Invalid security posture response from ${endpoint} (the target Station may be too old).`,
    );
  }
  return {
    observedAt: record.observedAt,
    managedApprovalCeiling: ceiling,
    approvalGuardian: { enabled: guardian.enabled, mode: guardian.mode },
    unattendedGrants: {
      available: unattended.available,
      activeCount: unattended.activeCount,
      revokedCount: unattended.revokedCount,
      error: unattended.error,
    },
    confinement,
    auditLog: parseVerificationResult(record.auditLog, `${endpoint}#auditLog`),
  };
}

function parseAuditEventsResponse(
  data: unknown,
  endpoint: string,
): SecurityAuditEvent[] {
  if (!Array.isArray(data) || !data.every(isSecurityAuditEvent)) {
    throw new Error(
      `Invalid security audit events response from ${endpoint} (expected array of SecurityAuditEvent).`,
    );
  }
  return data;
}

function formatPostureHuman(posture: SecurityPostureSummary): string {
  const lines = [
    `Security posture (observed ${sanitizeTerminalText(posture.observedAt)}):`,
    `  Managed approval ceiling: ${posture.managedApprovalCeiling ?? 'none'}`,
    `  Approval guardian: ${posture.approvalGuardian.enabled ? `enabled (${posture.approvalGuardian.mode})` : 'disabled'}`,
    posture.unattendedGrants.available
      ? `  Unattended grants: ${posture.unattendedGrants.activeCount ?? 'unknown'} active, ${posture.unattendedGrants.revokedCount ?? 'unknown'} revoked`
      : `  Unattended grants: unavailable (${sanitizeTerminalText(posture.unattendedGrants.error ?? 'unknown error')})`,
    `  Security audit chain: ${posture.auditLog.valid === true ? `valid (${posture.auditLog.eventCount} events, head seq ${posture.auditLog.headSeq})` : `INVALID (${sanitizeTerminalText(posture.auditLog.problem ?? 'unknown')}${posture.auditLog.failedLine ? ` at line ${posture.auditLog.failedLine}` : ''})`}`,
  ];
  if (posture.confinement) {
    lines.push(
      `  Confinement engines (${posture.confinement.engines.length}):`,
    );
    for (const engine of posture.confinement.engines) {
      lines.push(
        `    - ${sanitizeTerminalText(engine.engine)}: ${sanitizeTerminalText(engine.mechanism)} (${sanitizeTerminalText(engine.mechanismState)}), network=${sanitizeTerminalText(engine.restrictedNetwork?.state ?? 'unknown')}`,
      );
    }
  } else {
    lines.push('  Confinement preflight: not reported by this Station');
  }
  return lines.join('\n');
}

function formatVerifyHuman(result: SecurityAuditVerificationResult): string {
  if (result.valid === true) {
    return `Security audit log verified: ${result.eventCount} event(s), head seq ${result.headSeq}, head HMAC ${sanitizeTerminalText(result.headHmac)}`;
  }
  return [
    `Security audit log verification FAILED: ${sanitizeTerminalText(result.problem ?? 'unknown')}`,
    ...(result.failedLine !== undefined
      ? [`  Failed line: ${result.failedLine}`]
      : []),
    ...(result.detail
      ? [`  Detail: ${sanitizeTerminalText(result.detail)}`]
      : []),
  ].join('\n');
}

function formatAuditEventsHuman(events: readonly SecurityAuditEvent[]): string {
  if (events.length === 0) {
    return 'No verified security audit events recorded.';
  }
  return events
    .map(
      (event) =>
        `#${event.seq} [${sanitizeTerminalText(event.timestamp)}] (${event.severity}) ${event.category}:${sanitizeTerminalText(event.action)} actor=${sanitizeTerminalText(event.actor)}${event.subject ? ` subject=${sanitizeTerminalText(event.subject)}` : ''}${event.detail ? ` — ${sanitizeTerminalText(event.detail)}` : ''}`,
    )
    .join('\n');
}

async function readSecurity(apiBase: string, path: string): Promise<unknown> {
  try {
    return await requestJson(apiBase, path);
  } catch (error) {
    if (
      error instanceof Error &&
      'status' in error &&
      error.status === 404 &&
      !('code' in error && error.code === 'feature_preview_disabled')
    ) {
      throw new Error(
        'This Station does not support security posture and audit reads. Update the Station host or select a compatible Station.',
        { cause: error },
      );
    }
    throw error;
  }
}

export async function runSecurityCommand(
  apiBase: string,
  parsed: ParsedCoreArgs,
): Promise<void> {
  const action = requirePositional(parsed, 0, 'security action');
  const jsonMode = parsed.flags.json === true;

  if (action === 'posture') {
    const raw = await readSecurity(apiBase, '/api/security/posture');
    const posture = parsePostureResponse(raw, '/api/security/posture');
    if (jsonMode) {
      printJsonMode(posture, true);
      return;
    }
    console.log(formatPostureHuman(posture));
    return;
  }

  if (action === 'verify') {
    const raw = await readSecurity(apiBase, '/api/security/audit/verify');
    const verification = parseVerificationResult(
      raw,
      '/api/security/audit/verify',
    );
    if (jsonMode) {
      printJsonMode(verification, true);
    } else {
      console.log(formatVerifyHuman(verification));
    }
    if (verification.valid !== true) {
      throw new Error(
        `Security audit chain verification failed (${sanitizeTerminalText(verification.problem ?? 'unknown')}).`,
      );
    }
    return;
  }

  if (action === 'audit') {
    const limitFlag = optionalValueFlag(parsed, 'limit');
    const limit = clampSecurityAuditLimit(limitFlag);
    const raw = await readSecurity(
      apiBase,
      `/api/security/audit/events?limit=${limit}`,
    );
    const events = parseAuditEventsResponse(raw, '/api/security/audit/events');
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
