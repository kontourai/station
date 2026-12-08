/**
 * Tamper-evident, append-only HMAC-SHA256-chained Security Audit Log.
 *
 * Design invariants:
 * - Key lives in `<STATION_HOME>/security/trust/audit-hmac.key` (`0600`,
 *   owner-only, never following symlinks).
 * - Events live in `<STATION_HOME>/security/audit/security-events.jsonl`
 *   (`0600`, append-only JSONL, fsynced on write).
 * - Asymmetric durability:
 *   - `recordPrivilegeTransition`: audit-or-deny (fail-closed). Refuses to
 *     succeed if the audit entry cannot be durably appended or if the existing
 *     chain is already corrupt.
 *   - `recordBestEffort`: best-effort for denials and revocations so an audit
 *     I/O fault never turns a security refusal or revocation into permission.
 * - Redact/sanitize free text before hashing so secrets and control characters
 *   never enter the chained record.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  canonicalSecurityAuditPayload,
  clampSecurityAuditLimit,
  isSecurityAuditEvent,
  SECURITY_AUDIT_GENESIS_HMAC,
  type SecurityAuditCategory,
  type SecurityAuditEvent,
  type SecurityAuditEventPayload,
  type SecurityAuditSeverity,
  type SecurityAuditVerificationResult,
} from '@kontourai/station-contracts/security-audit';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import { errorMessage } from '../utils/error-message.js';
import { createLogger } from '../utils/logger.js';
import { resolveHomeDir } from '../utils/paths.js';

const KEY_BYTES = 32;
const MAX_ACTOR_LENGTH = 160;
const MAX_SUBJECT_LENGTH = 256;
const MAX_DETAIL_LENGTH = 512;

const NOFOLLOW_FLAG =
  typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;

const defaultLogger = createLogger({ name: 'security-audit-log' });

export interface SecurityAuditRecordInput {
  category: SecurityAuditCategory;
  action: string;
  severity?: SecurityAuditSeverity;
  actor: string;
  subject?: string;
  detail?: string;
}

export class SecurityAuditWriteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SecurityAuditWriteError';
  }
}

export function securityAuditTrustDir(
  homeDir: string = resolveHomeDir(),
): string {
  return join(homeDir, 'security', 'trust');
}

export function securityAuditKeyPath(
  homeDir: string = resolveHomeDir(),
): string {
  return join(securityAuditTrustDir(homeDir), 'audit-hmac.key');
}

export function securityAuditLogPath(
  homeDir: string = resolveHomeDir(),
): string {
  return join(homeDir, 'security', 'audit', 'security-events.jsonl');
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dirPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new SecurityAuditWriteError(
      `Security audit directory is not a regular directory: ${dirPath}`,
    );
  }
}

function assertOwnerPrivateFile(
  fd: number,
  filePath: string,
  requireStrictMode: boolean,
): void {
  const stat = fstatSync(fd);
  if (!stat.isFile()) {
    throw new SecurityAuditWriteError(
      `Security audit path is not a regular file: ${filePath}`,
    );
  }
  if (process.platform !== 'win32') {
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new SecurityAuditWriteError(
        `Security audit file is not owned by the current user: ${filePath}`,
      );
    }
    if (requireStrictMode && (stat.mode & 0o077) !== 0) {
      throw new SecurityAuditWriteError(
        `Security audit key file permissions are too broad: ${filePath}`,
      );
    }
  }
}

function readExistingKey(keyPath: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(keyPath, fsConstants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new SecurityAuditWriteError(
      `Cannot open security audit key: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  try {
    assertOwnerPrivateFile(fd, keyPath, true);
    const bytes = readFileSync(fd);
    if (bytes.length !== KEY_BYTES) {
      throw new SecurityAuditWriteError(
        `Security audit key has invalid length (${bytes.length} bytes).`,
      );
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function loadOrCreateKey(keyPath: string): Buffer {
  const existing = readExistingKey(keyPath);
  if (existing) return existing;

  const dir = dirname(keyPath);
  ensurePrivateDir(dir);
  const generated = randomBytes(KEY_BYTES);
  let fd: number;
  try {
    fd = openSync(
      keyPath,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        NOFOLLOW_FLAG,
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const raced = readExistingKey(keyPath);
      if (raced) return raced;
    }
    throw new SecurityAuditWriteError(
      `Cannot create security audit key: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  try {
    assertOwnerPrivateFile(fd, keyPath, true);
    writeSync(fd, generated);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDirectorySync(dir);
  return generated;
}

function computeEntryHmac(
  key: Buffer,
  payload: SecurityAuditEventPayload,
): string {
  return createHmac('sha256', key)
    .update(canonicalSecurityAuditPayload(payload), 'utf8')
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'hex');
  const bBuf = Buffer.from(b, 'hex');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function readLogLines(logPath: string): string[] | null {
  let fd: number;
  try {
    fd = openSync(logPath, fsConstants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  try {
    assertOwnerPrivateFile(fd, logPath, false);
    const content = readFileSync(fd, 'utf8');
    if (content.length === 0) return [];
    const rawLines = content.split('\n');
    if (rawLines.at(-1) === '') rawLines.pop();
    return rawLines;
  } finally {
    closeSync(fd);
  }
}

function sanitizeField(value: string, maxLength: number): string {
  const cleaned = sanitizeFreeText(value, maxLength).trim();
  return cleaned.length > 0 ? cleaned : '(empty)';
}

export class SecurityAuditLog {
  private readonly keyPath: string;
  private readonly logPath: string;
  private readonly now: () => Date;
  private readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    homeDir: string = resolveHomeDir(),
    options?: {
      now?: () => Date;
      logger?: {
        warn(message: string, meta?: Record<string, unknown>): void;
      };
    },
  ) {
    this.keyPath = securityAuditKeyPath(homeDir);
    this.logPath = securityAuditLogPath(homeDir);
    this.now = options?.now ?? (() => new Date());
    this.logger = options?.logger ?? defaultLogger;
  }

  /**
   * Verify the entire HMAC-SHA256 hash chain from genesis.
   */
  verifyChain(): SecurityAuditVerificationResult {
    let lines: string[] | null;
    try {
      lines = readLogLines(this.logPath);
    } catch (error) {
      return {
        valid: false,
        eventCount: 0,
        headSeq: 0,
        headHmac: SECURITY_AUDIT_GENESIS_HMAC,
        problem: 'corrupt-json',
        detail: `Could not read security audit log: ${errorMessage(error)}`,
      };
    }

    if (lines === null || lines.length === 0) {
      return {
        valid: true,
        eventCount: 0,
        headSeq: 0,
        headHmac: SECURITY_AUDIT_GENESIS_HMAC,
      };
    }

    let key: Buffer | null;
    try {
      key = readExistingKey(this.keyPath);
    } catch (error) {
      return {
        valid: false,
        eventCount: lines.length,
        headSeq: 0,
        headHmac: SECURITY_AUDIT_GENESIS_HMAC,
        problem: 'missing-key',
        detail: errorMessage(error),
      };
    }
    if (!key) {
      return {
        valid: false,
        eventCount: lines.length,
        headSeq: 0,
        headHmac: SECURITY_AUDIT_GENESIS_HMAC,
        problem: 'missing-key',
        detail:
          'Security audit log has entries, but the HMAC signing key is missing.',
      };
    }

    let expectedSeq = 1;
    let expectedPrevHmac = SECURITY_AUDIT_GENESIS_HMAC;

    for (let index = 0; index < lines.length; index += 1) {
      const lineNumber = index + 1;
      const raw = lines[index]!;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          valid: false,
          eventCount: index,
          headSeq: expectedSeq - 1,
          headHmac: expectedPrevHmac,
          problem: 'corrupt-json',
          failedLine: lineNumber,
          detail: `Line ${lineNumber} is not valid JSON.`,
        };
      }
      if (!isSecurityAuditEvent(parsed)) {
        return {
          valid: false,
          eventCount: index,
          headSeq: expectedSeq - 1,
          headHmac: expectedPrevHmac,
          problem: 'invalid-entry',
          failedLine: lineNumber,
          detail: `Line ${lineNumber} does not match the SecurityAuditEvent schema.`,
        };
      }
      if (parsed.seq !== expectedSeq) {
        return {
          valid: false,
          eventCount: index,
          headSeq: expectedSeq - 1,
          headHmac: expectedPrevHmac,
          problem: 'seq-gap',
          failedLine: lineNumber,
          detail: `Line ${lineNumber} has seq=${parsed.seq}; expected ${expectedSeq}.`,
        };
      }
      if (parsed.prevHmac !== expectedPrevHmac) {
        return {
          valid: false,
          eventCount: index,
          headSeq: expectedSeq - 1,
          headHmac: expectedPrevHmac,
          problem: 'chain-break',
          failedLine: lineNumber,
          detail: `Line ${lineNumber} prevHmac does not match previous entry.`,
        };
      }
      const { hmac, ...payload } = parsed;
      const expectedHmac = computeEntryHmac(key, payload);
      if (!timingSafeHexEqual(expectedHmac, hmac)) {
        return {
          valid: false,
          eventCount: index,
          headSeq: expectedSeq - 1,
          headHmac: expectedPrevHmac,
          problem: 'hmac-mismatch',
          failedLine: lineNumber,
          detail: `Line ${lineNumber} HMAC verification failed.`,
        };
      }
      expectedSeq += 1;
      expectedPrevHmac = hmac;
    }

    return {
      valid: true,
      eventCount: lines.length,
      headSeq: expectedSeq - 1,
      headHmac: expectedPrevHmac,
    };
  }

  /**
   * Read up to `limit` most recent events (newest last, matching append order).
   * Throws if the log file cannot be read or contains corrupt entries.
   */
  readRecentEvents(limit?: number): SecurityAuditEvent[] {
    const bounded = clampSecurityAuditLimit(limit);
    const lines = readLogLines(this.logPath);
    if (!lines || lines.length === 0) return [];
    const slice = lines.slice(-bounded);
    const events: SecurityAuditEvent[] = [];
    for (const line of slice) {
      const parsed = JSON.parse(line) as unknown;
      if (!isSecurityAuditEvent(parsed)) {
        throw new SecurityAuditWriteError(
          'Security audit log contains an invalid entry.',
        );
      }
      events.push(parsed);
    }
    return events;
  }

  /**
   * Audit-or-deny (fail-closed) append for privilege-creating transitions.
   * Refuses to append if the existing chain is invalid or if durable write
   * fails.
   */
  recordPrivilegeTransition(
    input: SecurityAuditRecordInput,
  ): Promise<SecurityAuditEvent> {
    const run = async (): Promise<SecurityAuditEvent> => {
      return this.appendEntry(input);
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Best-effort append for security denials and revocations. Never throws so
   * an audit I/O fault cannot turn a refusal or revocation into permission.
   */
  async recordBestEffort(
    input: SecurityAuditRecordInput,
  ): Promise<SecurityAuditEvent | null> {
    try {
      return await this.recordPrivilegeTransition(input);
    } catch (error) {
      try {
        this.logger.warn('Best-effort security audit record failed', {
          category: input.category,
          action: input.action,
          error: errorMessage(error),
        });
      } catch {
        // Best-effort logging must never throw past a denial/revocation.
      }
      return null;
    }
  }

  private appendEntry(input: SecurityAuditRecordInput): SecurityAuditEvent {
    const verification = this.verifyChain();
    if (!verification.valid) {
      throw new SecurityAuditWriteError(
        `Refusing to append to tampered or unreadable security audit log (${verification.problem ?? 'unknown'}): ${verification.detail ?? 'verification failed'}`,
      );
    }

    const key = loadOrCreateKey(this.keyPath);
    const auditDir = dirname(this.logPath);
    ensurePrivateDir(auditDir);

    const payload: SecurityAuditEventPayload = {
      seq: verification.headSeq + 1,
      timestamp: this.now().toISOString(),
      category: input.category,
      action: sanitizeField(input.action, 96),
      severity: input.severity ?? 'info',
      actor: sanitizeField(input.actor, MAX_ACTOR_LENGTH),
      ...(input.subject !== undefined
        ? { subject: sanitizeField(input.subject, MAX_SUBJECT_LENGTH) }
        : {}),
      ...(input.detail !== undefined
        ? { detail: sanitizeField(input.detail, MAX_DETAIL_LENGTH) }
        : {}),
      prevHmac: verification.headHmac,
    };
    const hmac = computeEntryHmac(key, payload);
    const entry: SecurityAuditEvent = { ...payload, hmac };
    const line = `${JSON.stringify(entry)}\n`;

    const existedBefore = verification.eventCount > 0;
    let fd: number;
    try {
      fd = openSync(
        this.logPath,
        fsConstants.O_WRONLY |
          fsConstants.O_CREAT |
          fsConstants.O_APPEND |
          NOFOLLOW_FLAG,
        0o600,
      );
    } catch (error) {
      throw new SecurityAuditWriteError(
        `Cannot open security audit log for append: ${errorMessage(error)}`,
        { cause: error },
      );
    }
    try {
      assertOwnerPrivateFile(fd, this.logPath, false);
      writeSync(fd, line, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!existedBefore) {
      fsyncDirectorySync(auditDir);
    }
    return entry;
  }
}
