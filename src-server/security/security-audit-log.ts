/**
 * Tamper-evident, append-only HMAC-SHA256-chained Security Audit Log.
 *
 * Design invariants:
 * - Key lives in `<STATION_HOME>/security/trust/audit-hmac.key` (`0600`,
 *   owner-only, never following symlinks).
 * - Signed head checkpoint lives in `<STATION_HOME>/security/trust/audit-head.json`
 *   (`0600`, atomic rename + fsync) so deleting or tail-truncating the log is
 *   detected by `verifyChain()`.
 * - Events live in `<STATION_HOME>/security/audit/security-events.jsonl`
 *   (`0600`, append-only JSONL, full-write checked and fsynced).
 * - Cross-process mutation lock (`acquireFileMutationLockAsync`) serializes
 *   key init, chain verification, append, and checkpoint updates across all
 *   instances sharing a Station home.
 * - Asymmetric durability:
 *   - `recordPrivilegeTransition`: audit-or-deny (fail-closed). Refuses to
 *     succeed if the audit entry cannot be durably appended or if the existing
 *     chain is already corrupt.
 *   - `recordBestEffort`: best-effort for denials and revocations so an audit
 *     I/O fault never turns a security refusal or revocation into permission.
 * - Trust boundary note: under unconfined same-UID execution, a process with
 *   the operator's UID can reach `<STATION_HOME>/security/trust/`; OS
 *   confinement is the boundary that masks Station's trust directory from
 *   agents.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  canonicalSecurityAuditPayload,
  clampSecurityAuditLimit,
  isSecurityAuditEvent,
  isSecurityAuditHmac,
  SECURITY_AUDIT_GENESIS_HMAC,
  type SecurityAuditCategory,
  type SecurityAuditEvent,
  type SecurityAuditEventPayload,
  type SecurityAuditSeverity,
  type SecurityAuditVerificationResult,
} from '@kontourai/station-contracts/security-audit';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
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

interface SignedHeadCheckpoint {
  seq: number;
  headHmac: string;
  sig: string;
}

interface LogSnapshot {
  existed: boolean;
  dev?: number;
  ino?: number;
  lines: string[];
  unterminatedTrailingLine: boolean;
}

function securityAuditTrustDir(homeDir: string = resolveHomeDir()): string {
  return join(homeDir, 'security', 'trust');
}

export function securityAuditKeyPath(
  homeDir: string = resolveHomeDir(),
): string {
  return join(securityAuditTrustDir(homeDir), 'audit-hmac.key');
}

export function securityAuditHeadPath(
  homeDir: string = resolveHomeDir(),
): string {
  return join(securityAuditTrustDir(homeDir), 'audit-head.json');
}

export function securityAuditLogPath(
  homeDir: string = resolveHomeDir(),
): string {
  return join(homeDir, 'security', 'audit', 'security-events.jsonl');
}

function validatePrivateDir(dirPath: string): void {
  const stat = lstatSync(dirPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new SecurityAuditWriteError(
      `Security audit directory is not a regular directory: ${dirPath}`,
    );
  }
  if (process.platform !== 'win32') {
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new SecurityAuditWriteError(
        `Security audit directory is not owned by the current user: ${dirPath}`,
      );
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new SecurityAuditWriteError(
        `Security audit directory permissions are too broad: ${dirPath}`,
      );
    }
  }
}

function ensurePrivateDirHierarchy(
  homeDir: string,
  segments: readonly string[],
): string {
  let current = homeDir;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw new SecurityAuditWriteError(
          `Cannot create security audit directory: ${errorMessage(error)}`,
          { cause: error },
        );
      }
    }
    validatePrivateDir(current);
  }
  return current;
}

function assertOwnerPrivateFile(
  fd: number,
  filePath: string,
  requireStrictMode: boolean,
): { dev: number; ino: number } {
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
        `Security audit file permissions are too broad: ${filePath}`,
      );
    }
  }
  return { dev: stat.dev, ino: stat.ino };
}

function writeAllSync(fd: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) {
      throw new SecurityAuditWriteError(
        `Short write to security audit file (${offset}/${buffer.length} bytes written).`,
      );
    }
    offset += written;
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

function loadOrCreateKey(
  homeDir: string,
  keyPath: string,
  headPath: string,
): Buffer {
  const existing = readExistingKey(keyPath);
  if (existing) return existing;

  const dir = ensurePrivateDirHierarchy(homeDir, ['security', 'trust']);
  const generated = randomBytes(KEY_BYTES);
  // Publish the signed genesis checkpoint (seq 0) BEFORE creating the key file
  // so no concurrent verifier or crash after key creation can observe a key
  // without a valid checkpoint.
  writeHeadCheckpoint(
    homeDir,
    headPath,
    generated,
    0,
    SECURITY_AUDIT_GENESIS_HMAC,
  );
  // An exclusive link publishes all key bytes together and cannot replace
  // another writer's key. Never expose an empty key at the trusted path.
  publishTrustFile(dir, keyPath, generated, 'create');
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

function computeHeadSignature(
  key: Buffer,
  seq: number,
  headHmac: string,
): string {
  return createHmac('sha256', key)
    .update(`audit-head:v1:${seq}:${headHmac}`, 'utf8')
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'hex');
  const bBuf = Buffer.from(b, 'hex');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function readHeadCheckpoint(
  headPath: string,
): { present: false } | { present: true; checkpoint: SignedHeadCheckpoint } {
  let fd: number;
  try {
    fd = openSync(headPath, fsConstants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { present: false };
    }
    throw new SecurityAuditWriteError(
      `Cannot open security audit head checkpoint: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  let raw: string;
  try {
    assertOwnerPrivateFile(fd, headPath, true);
    raw = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SecurityAuditWriteError(
      'Security audit head checkpoint is not valid JSON.',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SecurityAuditWriteError(
      'Security audit head checkpoint has invalid shape.',
    );
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.seq !== 'number' ||
    !Number.isInteger(record.seq) ||
    record.seq < 0 ||
    !isSecurityAuditHmac(record.headHmac) ||
    !isSecurityAuditHmac(record.sig)
  ) {
    throw new SecurityAuditWriteError(
      'Security audit head checkpoint fields are invalid.',
    );
  }
  return {
    present: true,
    checkpoint: {
      seq: record.seq,
      headHmac: record.headHmac,
      sig: record.sig,
    },
  };
}

function writeHeadCheckpoint(
  homeDir: string,
  headPath: string,
  key: Buffer,
  seq: number,
  headHmac: string,
): void {
  const dir = ensurePrivateDirHierarchy(homeDir, ['security', 'trust']);
  const checkpoint: SignedHeadCheckpoint = {
    seq,
    headHmac,
    sig: computeHeadSignature(key, seq, headHmac),
  };
  const payload = Buffer.from(`${JSON.stringify(checkpoint)}\n`, 'utf8');
  publishTrustFile(dir, headPath, payload, 'replace');
}

function publishTrustFile(
  dir: string,
  path: string,
  payload: Buffer,
  mode: 'create' | 'replace',
): void {
  const tmpPath = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let temporaryCreated = false;
  try {
    const fd = openSync(
      tmpPath,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        NOFOLLOW_FLAG,
      0o600,
    );
    temporaryCreated = true;
    try {
      assertOwnerPrivateFile(fd, tmpPath, true);
      writeAllSync(fd, payload);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (mode === 'create') {
      linkSync(tmpPath, path);
      unlinkSync(tmpPath);
    } else {
      renameSync(tmpPath, path);
    }
    temporaryCreated = false;
    fsyncDirectorySync(dir);
  } catch (error) {
    if (temporaryCreated) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Preserve the original write or publication failure.
      }
    }
    throw new SecurityAuditWriteError(
      `Cannot publish security audit trust file: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

function readLogSnapshot(logPath: string): LogSnapshot {
  let fd: number;
  try {
    fd = openSync(logPath, fsConstants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return {
        existed: false,
        lines: [],
        unterminatedTrailingLine: false,
      };
    }
    throw error;
  }
  try {
    const identity = assertOwnerPrivateFile(fd, logPath, true);
    const content = readFileSync(fd, 'utf8');
    if (content.length === 0) {
      return {
        existed: true,
        dev: identity.dev,
        ino: identity.ino,
        lines: [],
        unterminatedTrailingLine: false,
      };
    }
    const unterminatedTrailingLine = !content.endsWith('\n');
    const rawLines = content.split('\n');
    if (!unterminatedTrailingLine) rawLines.pop();
    return {
      existed: true,
      dev: identity.dev,
      ino: identity.ino,
      lines: rawLines,
      unterminatedTrailingLine,
    };
  } finally {
    closeSync(fd);
  }
}

function sanitizeField(value: string, maxLength: number): string {
  const cleaned = sanitizeFreeText(value, maxLength).trim();
  return cleaned.length > 0 ? cleaned : '(empty)';
}

export class SecurityAuditLog {
  private readonly homeDir: string;
  private readonly keyPath: string;
  private readonly headPath: string;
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
    this.homeDir = homeDir;
    this.keyPath = securityAuditKeyPath(homeDir);
    this.headPath = securityAuditHeadPath(homeDir);
    this.logPath = securityAuditLogPath(homeDir);
    this.now = options?.now ?? (() => new Date());
    this.logger = options?.logger ?? defaultLogger;
  }

  /**
   * Verify the entire HMAC-SHA256 hash chain from genesis and cross-check it
   * against the signed head checkpoint to detect deletion or truncation.
   */
  verifyChain(): SecurityAuditVerificationResult {
    return this.verifyInternal().result;
  }

  /**
   * Read up to `limit` most recent verified events (oldest first in window).
   * Throws if the log is unreadable or fails cryptographic verification so
   * callers never receive unauthenticated or tampered records.
   */
  readRecentEvents(limit?: number): SecurityAuditEvent[] {
    const bounded = clampSecurityAuditLimit(limit);
    const verified = this.verifyInternal();
    if (!verified.result.valid) {
      throw new SecurityAuditWriteError(
        `Security audit log failed verification (${verified.result.problem ?? 'unknown'}): ${verified.result.detail ?? 'verification failed'}`,
      );
    }
    return verified.events.slice(-bounded);
  }

  /**
   * Audit-or-deny (fail-closed) append for privilege-creating transitions.
   * Serialized both in-process and cross-process via file mutation lock.
   * Refuses to append if the existing chain is invalid or if durable write
   * fails.
   */
  recordPrivilegeTransition(
    input: SecurityAuditRecordInput,
  ): Promise<SecurityAuditEvent> {
    const run = async (): Promise<SecurityAuditEvent> => {
      try {
        ensurePrivateDirHierarchy(this.homeDir, ['security', 'audit']);
        const release = await acquireFileMutationLockAsync(
          `${this.logPath}.mutation`,
        );
        try {
          return this.appendEntryLocked(input);
        } finally {
          await release();
        }
      } catch (cause) {
        if (cause instanceof SecurityAuditWriteError) throw cause;
        throw new SecurityAuditWriteError(
          'Cannot persist security audit entry.',
          { cause },
        );
      }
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

  private verifyInternal(retryInitialization = true): {
    result: SecurityAuditVerificationResult;
    events: SecurityAuditEvent[];
    snapshot?: LogSnapshot;
  } {
    // Read the signed head checkpoint BEFORE the log file so a concurrent
    // writer (which appends the log before advancing the checkpoint) can never
    // produce a false truncation reading (`log.headSeq < checkpoint.seq`).
    let checkpointState:
      | { present: false }
      | { present: true; checkpoint: SignedHeadCheckpoint };
    try {
      checkpointState = readHeadCheckpoint(this.headPath);
    } catch (error) {
      return {
        events: [],
        result: {
          valid: false,
          eventCount: 0,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'hmac-mismatch',
          detail: errorMessage(error),
        },
      };
    }

    let snapshot: LogSnapshot;
    try {
      snapshot = readLogSnapshot(this.logPath);
    } catch (error) {
      return {
        events: [],
        result: {
          valid: false,
          eventCount: 0,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'corrupt-json',
          detail: `Could not read security audit log: ${errorMessage(error)}`,
        },
      };
    }

    let key: Buffer | null;
    try {
      key = readExistingKey(this.keyPath);
    } catch (error) {
      return {
        events: [],
        snapshot,
        result: {
          valid: false,
          eventCount: snapshot.lines.length,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'missing-key',
          detail: errorMessage(error),
        },
      };
    }

    // The first writer may have published both files since we checked for
    // the head. Read a fresh, ordered snapshot once. A deleted checkpoint
    // still fails verification on the second read.
    if (retryInitialization && !checkpointState.present && key) {
      return this.verifyInternal(false);
    }

    if (snapshot.lines.length === 0) {
      if (checkpointState.present && checkpointState.checkpoint.seq > 0) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: 0,
            headSeq: 0,
            headHmac: SECURITY_AUDIT_GENESIS_HMAC,
            problem: 'chain-break',
            detail: `Security audit log is missing or empty, but signed head checkpoint expects seq ${checkpointState.checkpoint.seq}.`,
          },
        };
      }
      if (key && !checkpointState.present) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: 0,
            headSeq: 0,
            headHmac: SECURITY_AUDIT_GENESIS_HMAC,
            problem: 'chain-break',
            detail:
              'Security audit signing key exists without its signed head checkpoint (possible checkpoint or log deletion).',
          },
        };
      }
      if (key && checkpointState.present) {
        const expectedSig = computeHeadSignature(
          key,
          checkpointState.checkpoint.seq,
          checkpointState.checkpoint.headHmac,
        );
        if (
          checkpointState.checkpoint.headHmac !== SECURITY_AUDIT_GENESIS_HMAC ||
          !timingSafeHexEqual(expectedSig, checkpointState.checkpoint.sig)
        ) {
          return {
            events: [],
            snapshot,
            result: {
              valid: false,
              eventCount: 0,
              headSeq: 0,
              headHmac: SECURITY_AUDIT_GENESIS_HMAC,
              problem: 'hmac-mismatch',
              detail:
                'Security audit genesis head checkpoint signature is invalid.',
            },
          };
        }
      }
      return {
        events: [],
        snapshot,
        result: {
          valid: true,
          eventCount: 0,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
        },
      };
    }

    if (snapshot.unterminatedTrailingLine) {
      return {
        events: [],
        snapshot,
        result: {
          valid: false,
          eventCount: snapshot.lines.length - 1,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'corrupt-json',
          failedLine: snapshot.lines.length,
          detail: `Line ${snapshot.lines.length} is missing a trailing newline (possible partial write).`,
        },
      };
    }

    if (!key) {
      return {
        events: [],
        snapshot,
        result: {
          valid: false,
          eventCount: snapshot.lines.length,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'missing-key',
          detail:
            'Security audit log has entries, but the HMAC signing key is missing.',
        },
      };
    }

    if (!checkpointState.present) {
      return {
        events: [],
        snapshot,
        result: {
          valid: false,
          eventCount: snapshot.lines.length,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'chain-break',
          detail:
            'Security audit log has entries, but the signed head checkpoint is missing.',
        },
      };
    }

    const expectedSig = computeHeadSignature(
      key,
      checkpointState.checkpoint.seq,
      checkpointState.checkpoint.headHmac,
    );
    if (!timingSafeHexEqual(expectedSig, checkpointState.checkpoint.sig)) {
      return {
        events: [],
        snapshot,
        result: {
          valid: false,
          eventCount: 0,
          headSeq: 0,
          headHmac: SECURITY_AUDIT_GENESIS_HMAC,
          problem: 'hmac-mismatch',
          detail: 'Security audit head checkpoint signature is invalid.',
        },
      };
    }

    let expectedSeq = 1;
    let expectedPrevHmac = SECURITY_AUDIT_GENESIS_HMAC;
    const events: SecurityAuditEvent[] = [];

    for (let index = 0; index < snapshot.lines.length; index += 1) {
      const lineNumber = index + 1;
      const raw = snapshot.lines[index]!;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: index,
            headSeq: expectedSeq - 1,
            headHmac: expectedPrevHmac,
            problem: 'corrupt-json',
            failedLine: lineNumber,
            detail: `Line ${lineNumber} is not valid JSON.`,
          },
        };
      }
      if (!isSecurityAuditEvent(parsed)) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: index,
            headSeq: expectedSeq - 1,
            headHmac: expectedPrevHmac,
            problem: 'invalid-entry',
            failedLine: lineNumber,
            detail: `Line ${lineNumber} does not match the SecurityAuditEvent schema.`,
          },
        };
      }
      if (parsed.seq !== expectedSeq) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: index,
            headSeq: expectedSeq - 1,
            headHmac: expectedPrevHmac,
            problem: 'seq-gap',
            failedLine: lineNumber,
            detail: `Line ${lineNumber} has seq=${parsed.seq}; expected ${expectedSeq}.`,
          },
        };
      }
      if (parsed.prevHmac !== expectedPrevHmac) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: index,
            headSeq: expectedSeq - 1,
            headHmac: expectedPrevHmac,
            problem: 'chain-break',
            failedLine: lineNumber,
            detail: `Line ${lineNumber} prevHmac does not match previous entry.`,
          },
        };
      }
      const { hmac, ...payload } = parsed;
      const expectedHmac = computeEntryHmac(key, payload);
      if (!timingSafeHexEqual(expectedHmac, hmac)) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: index,
            headSeq: expectedSeq - 1,
            headHmac: expectedPrevHmac,
            problem: 'hmac-mismatch',
            failedLine: lineNumber,
            detail: `Line ${lineNumber} HMAC verification failed.`,
          },
        };
      }
      events.push(parsed);
      expectedSeq += 1;
      expectedPrevHmac = hmac;
    }

    const headSeq = expectedSeq - 1;
    if (checkpointState.present) {
      const cp = checkpointState.checkpoint;
      if (headSeq < cp.seq) {
        return {
          events: [],
          snapshot,
          result: {
            valid: false,
            eventCount: events.length,
            headSeq,
            headHmac: expectedPrevHmac,
            problem: 'chain-break',
            detail: `Security audit log ends at seq ${headSeq}, behind signed head checkpoint seq ${cp.seq} (possible truncation).`,
          },
        };
      }
      if (cp.seq > 0) {
        const atCheckpoint = events[cp.seq - 1];
        if (
          !atCheckpoint ||
          !timingSafeHexEqual(atCheckpoint.hmac, cp.headHmac)
        ) {
          return {
            events: [],
            snapshot,
            result: {
              valid: false,
              eventCount: events.length,
              headSeq,
              headHmac: expectedPrevHmac,
              problem: 'chain-break',
              detail: `Security audit log at seq ${cp.seq} does not match signed head checkpoint.`,
            },
          };
        }
      }
    }

    return {
      events,
      snapshot,
      result: {
        valid: true,
        eventCount: events.length,
        headSeq,
        headHmac: expectedPrevHmac,
      },
    };
  }

  private appendEntryLocked(
    input: SecurityAuditRecordInput,
  ): SecurityAuditEvent {
    const auditDir = ensurePrivateDirHierarchy(this.homeDir, [
      'security',
      'audit',
    ]);
    const verified = this.verifyInternal();
    if (!verified.result.valid) {
      throw new SecurityAuditWriteError(
        `Refusing to append to tampered or unreadable security audit log (${verified.result.problem ?? 'unknown'}): ${verified.result.detail ?? 'verification failed'}`,
      );
    }

    const key = loadOrCreateKey(this.homeDir, this.keyPath, this.headPath);

    const payload: SecurityAuditEventPayload = {
      seq: verified.result.headSeq + 1,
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
      prevHmac: verified.result.headHmac,
    };
    const hmac = computeEntryHmac(key, payload);
    const entry: SecurityAuditEvent = { ...payload, hmac };
    const lineBuffer = Buffer.from(`${JSON.stringify(entry)}\n`, 'utf8');

    const existedBefore = verified.snapshot?.existed === true;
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
      const identity = assertOwnerPrivateFile(fd, this.logPath, true);
      if (
        existedBefore &&
        (verified.snapshot?.dev !== identity.dev ||
          verified.snapshot?.ino !== identity.ino)
      ) {
        throw new SecurityAuditWriteError(
          'Security audit log file identity changed between verification and append.',
        );
      }
      writeAllSync(fd, lineBuffer);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!existedBefore) {
      fsyncDirectorySync(auditDir);
    }

    writeHeadCheckpoint(
      this.homeDir,
      this.headPath,
      key,
      entry.seq,
      entry.hmac,
    );
    return entry;
  }
}
