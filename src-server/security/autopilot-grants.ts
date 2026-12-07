import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_MIN_DURATION_SECONDS,
  type AutopilotGrant,
  type AutopilotGrantExpiry,
  type AutopilotGrantScope,
  effectiveAutopilotExpiresAt,
  isAutopilotGrantActive,
  selectActiveAutopilotGrant,
} from '@kontourai/station-contracts/autopilot';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { z } from 'zod';
import type { Logger } from '../utils/logger.js';
import {
  ManagedApprovalCeilingRefusedError,
  managedCeilingRefuses,
} from './managed-approval-ceiling.js';

const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());

const scopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user') }),
  z.strictObject({
    kind: z.literal('conversation-tree'),
    rootConversationId: identity,
  }),
]);

const expirySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('duration'),
    seconds: z
      .number()
      .int()
      .min(AUTOPILOT_MIN_DURATION_SECONDS)
      .max(AUTOPILOT_MAX_DURATION_SECONDS),
  }),
  z.strictObject({ kind: z.literal('until-restart') }),
]);

export const autopilotGrantSettingsSchema = z.strictObject({
  scope: scopeSchema,
  expiry: expirySchema.default({
    kind: 'duration',
    seconds: AUTOPILOT_DEFAULT_DURATION_SECONDS,
  }),
  reason: z.string().trim().min(1).max(240).optional(),
});

export type AutopilotGrantSettings = z.output<
  typeof autopilotGrantSettingsSchema
>;

const storedGrantSchema = z.strictObject({
  id: z.string().uuid(),
  scope: scopeSchema,
  expiry: expirySchema,
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().nullable(),
  createdBy: z.literal('operator'),
  bootId: z.string().min(1).max(128).optional(),
  reason: z.string().min(1).max(240).optional(),
});

const storedGrantsSchema = z.array(z.unknown()).max(128);
const signedGrantSchema = z.strictObject({
  grant: storedGrantSchema,
  mac: z.string().regex(/^[a-f0-9]{64}$/),
});

export class AutopilotAuditWriteError extends Error {
  constructor(message = 'Autopilot audit log could not be written.') {
    super(message);
    this.name = 'AutopilotAuditWriteError';
  }
}

export function autopilotGrantKeyPath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-grant.key');
}

export function autopilotGrantsFilePath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-grants.json');
}

export function autopilotAuditLogPath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-audit.jsonl');
}

function loadAutopilotGrantKey(path: string): Buffer {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const entry = lstatSync(path);
  if (
    !entry.isFile() ||
    entry.size !== 32 ||
    (process.platform !== 'win32' && (entry.mode & 0o077) !== 0)
  ) {
    throw new Error('Invalid autopilot grant signing key.');
  }
  return readFileSync(path);
}

interface AutopilotAuditRecord {
  at: string;
  action: 'activate' | 'revoke' | 'revoke-all' | 'expired';
  grantId?: string;
  scope?: AutopilotGrantScope;
  expiry?: AutopilotGrantExpiry;
  expiresAt?: number | null;
  revokedCount?: number;
  createdBy: 'operator' | 'system';
}

export interface AutopilotGrantStoreOptions {
  bootId?: string;
  now?: () => number;
  monotonicNowNs?: () => bigint;
  /** Optional custom audit writer (used by tests to simulate audit failure). */
  appendAudit?: (record: AutopilotAuditRecord) => void;
}

export class AutopilotGrantStore {
  readonly bootId: string;
  private readonly path: string;
  private readonly auditPath: string;
  private readonly nowFn: () => number;
  private readonly monotonicNowNsFn: () => bigint;
  private readonly appendAuditFn?: (record: AutopilotAuditRecord) => void;
  private parsed?: {
    identity: string;
    grants: AutopilotGrant[];
    ignored: number;
  };
  private readonly key?: Buffer;
  private ignored = 0;
  private readonly monotonicDeadlines = new Map<string, bigint>();
  private readonly auditedExpirations = new Set<string>();
  private readonly io = { maxBytes: 256 * 1024, label: 'Autopilot grants' };

  constructor(
    stationHome: string,
    private readonly logger: Logger,
    options?: AutopilotGrantStoreOptions,
  ) {
    this.bootId = options?.bootId ?? randomUUID();
    this.path = autopilotGrantsFilePath(stationHome);
    this.auditPath = autopilotAuditLogPath(stationHome);
    this.nowFn = options?.now ?? (() => Date.now());
    this.monotonicNowNsFn =
      options?.monotonicNowNs ?? (() => process.hrtime.bigint());
    this.appendAuditFn = options?.appendAudit;
    try {
      this.key = loadAutopilotGrantKey(autopilotGrantKeyPath(stationHome));
    } catch {
      this.logger.error(
        'Autopilot grant signing key unavailable. Autopilot grants are disabled.',
      );
    }
  }

  ignoredEntries(): number {
    return this.ignored;
  }

  private writeAuditFailClosed(record: AutopilotAuditRecord): void {
    try {
      if (this.appendAuditFn) {
        this.appendAuditFn(record);
        return;
      }
      mkdirSync(dirname(this.auditPath), { mode: 0o700, recursive: true });
      const fd = openSync(this.auditPath, 'a', 0o600);
      try {
        writeSync(fd, `${JSON.stringify(record)}\n`, null, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      this.logger.error('Autopilot audit write failed; refusing mutation', {
        action: record.action,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new AutopilotAuditWriteError();
    }
  }

  private writeAuditBestEffort(record: AutopilotAuditRecord): void {
    try {
      this.writeAuditFailClosed(record);
    } catch {
      // Expiration audit is best-effort so a failing disk never revives an
      // expired grant.
    }
  }

  private sign(grant: AutopilotGrant): string {
    if (!this.key) throw new Error('Autopilot grant signing key unavailable.');
    return createHmac('sha256', this.key)
      .update(JSON.stringify(grant))
      .digest('hex');
  }

  private authenticated(input: unknown) {
    if (!this.key) throw new Error('Autopilot grant signing key unavailable.');
    const entries = storedGrantsSchema.parse(input);
    const verified: Array<z.output<typeof signedGrantSchema>> = [];
    for (const entry of entries) {
      const parsed = signedGrantSchema.safeParse(entry);
      if (!parsed.success) continue;
      const { grant, mac } = parsed.data;
      if (
        timingSafeEqual(
          Buffer.from(mac, 'hex'),
          Buffer.from(this.sign(grant), 'hex'),
        )
      ) {
        verified.push(parsed.data);
      }
    }
    return { verified, ignored: entries.length - verified.length };
  }

  private ensureMonotonicDeadline(
    grant: AutopilotGrant,
    now: number,
    monoNow: bigint,
  ): bigint | undefined {
    if (grant.expiry.kind !== 'duration') return undefined;
    const existing = this.monotonicDeadlines.get(grant.id);
    if (existing !== undefined) return existing;
    const expiresAt = effectiveAutopilotExpiresAt(grant);
    if (expiresAt === null) return undefined;
    const remainingMs = Math.max(0, expiresAt - now);
    const deadline = monoNow + BigInt(remainingMs) * 1_000_000n;
    this.monotonicDeadlines.set(grant.id, deadline);
    return deadline;
  }

  list(): readonly AutopilotGrant[] {
    return this.readActive() ?? [];
  }

  readActive(): readonly AutopilotGrant[] | undefined {
    if (managedCeilingRefuses('never')) return [];
    if (!this.key) return undefined;
    let grants: AutopilotGrant[];
    try {
      const stat = statSync(this.path, { bigint: true, throwIfNoEntry: false });
      if (!stat) {
        this.parsed = undefined;
        this.ignored = 0;
        return [];
      }
      const identity = [
        stat.dev,
        stat.ino,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
      ].join(':');
      if (this.parsed?.identity === identity) {
        grants = this.parsed.grants;
        this.ignored = this.parsed.ignored;
      } else {
        const { verified, ignored } = this.authenticated(
          readJsonFile<unknown>(this.path, [], this.io),
        );
        grants = verified.map(({ grant }) => grant);
        this.ignored = ignored;
        this.parsed = { identity, grants, ignored };
        if (ignored > 0) {
          this.logger.warn('Ignored unauthenticated autopilot grants', {
            count: ignored,
          });
        }
      }
    } catch {
      this.parsed = undefined;
      this.logger.error(
        'Autopilot grants could not be read. Autopilot grants are disabled.',
      );
      return undefined;
    }

    const now = this.nowFn();
    const monoNow = this.monotonicNowNsFn();
    const active: AutopilotGrant[] = [];
    for (const grant of grants) {
      const wallActive = isAutopilotGrantActive(grant, {
        now,
        currentBootId: this.bootId,
      });
      const monoDeadline = this.ensureMonotonicDeadline(grant, now, monoNow);
      const monoActive =
        monoDeadline === undefined ? true : monoNow < monoDeadline;
      if (wallActive && monoActive) {
        active.push(grant);
        continue;
      }
      this.monotonicDeadlines.delete(grant.id);
      if (!this.auditedExpirations.has(grant.id)) {
        this.auditedExpirations.add(grant.id);
        this.writeAuditBestEffort({
          at: new Date(now).toISOString(),
          action: 'expired',
          grantId: grant.id,
          scope: grant.scope,
          expiry: grant.expiry,
          expiresAt: grant.expiresAt,
          createdBy: 'system',
        });
      }
    }
    return active;
  }

  activeGrantFor(target: {
    conversationId?: string;
    ancestorConversationIds?: readonly string[];
  }): AutopilotGrant | undefined {
    const active = this.readActive();
    if (!active || active.length === 0) return undefined;
    return selectActiveAutopilotGrant(active, {
      ...target,
      now: this.nowFn(),
      currentBootId: this.bootId,
    });
  }

  async create(
    settings: AutopilotGrantSettings,
    assertCurrent: () => void,
  ): Promise<AutopilotGrant> {
    if (managedCeilingRefuses('never')) {
      throw new ManagedApprovalCeilingRefusedError();
    }
    if (!this.key) {
      throw new Error('Autopilot grant signing key unavailable.');
    }
    assertCurrent();
    const now = this.nowFn();
    const monoNow = this.monotonicNowNsFn();
    const expiresAt =
      settings.expiry.kind === 'duration'
        ? now + settings.expiry.seconds * 1000
        : null;
    const grant = storedGrantSchema.parse({
      id: randomUUID(),
      scope: settings.scope,
      expiry: settings.expiry,
      createdAt: now,
      expiresAt,
      createdBy: 'operator',
      ...(settings.expiry.kind === 'until-restart'
        ? { bootId: this.bootId }
        : {}),
      ...(settings.reason ? { reason: settings.reason } : {}),
    });

    await mutateJsonFile<unknown>(
      this.path,
      [],
      (current) => {
        const verified = this.authenticated(current).verified.filter(
          ({ grant: existing }) =>
            isAutopilotGrantActive(existing, {
              now,
              currentBootId: this.bootId,
            }),
        );
        const next = storedGrantsSchema.parse([
          ...verified,
          { grant, mac: this.sign(grant) },
        ]);
        // Fail-closed audit: never commit an autopilot grant without an audit line.
        this.writeAuditFailClosed({
          at: new Date(now).toISOString(),
          action: 'activate',
          grantId: grant.id,
          scope: grant.scope,
          expiry: grant.expiry,
          expiresAt: grant.expiresAt,
          createdBy: 'operator',
        });
        return next;
      },
      { ...this.io, assertCurrent },
    );

    if (grant.expiry.kind === 'duration') {
      this.monotonicDeadlines.set(
        grant.id,
        monoNow + BigInt(grant.expiry.seconds) * 1_000_000_000n,
      );
    }
    this.parsed = undefined;
    this.logger.info('Autopilot grant activated', {
      grantId: grant.id,
      scope: grant.scope.kind,
      expiry: grant.expiry.kind,
    });
    return grant;
  }

  async revoke(id: string, assertCurrent: () => void): Promise<boolean> {
    assertCurrent();
    let revokedGrant: AutopilotGrant | undefined;
    await mutateJsonFile<unknown>(
      this.path,
      [],
      (current) => {
        const verified = this.authenticated(current).verified;
        const next = verified.filter(({ grant }) => {
          if (grant.id !== id) return true;
          revokedGrant = grant;
          return false;
        });
        if (revokedGrant) {
          this.writeAuditFailClosed({
            at: new Date(this.nowFn()).toISOString(),
            action: 'revoke',
            grantId: revokedGrant.id,
            scope: revokedGrant.scope,
            expiry: revokedGrant.expiry,
            expiresAt: revokedGrant.expiresAt,
            createdBy: 'operator',
          });
        }
        return next;
      },
      { ...this.io, assertCurrent },
    );
    this.monotonicDeadlines.delete(id);
    this.parsed = undefined;
    if (revokedGrant) {
      this.logger.info('Autopilot grant revoked', { grantId: id });
      return true;
    }
    return false;
  }

  async revokeAll(assertCurrent: () => void): Promise<number> {
    assertCurrent();
    let revokedCount = 0;
    await mutateJsonFile<unknown>(
      this.path,
      [],
      (current) => {
        const verified = this.authenticated(current).verified;
        revokedCount = verified.length;
        if (revokedCount > 0) {
          this.writeAuditFailClosed({
            at: new Date(this.nowFn()).toISOString(),
            action: 'revoke-all',
            revokedCount,
            createdBy: 'operator',
          });
        }
        return [];
      },
      { ...this.io, assertCurrent },
    );
    this.monotonicDeadlines.clear();
    this.parsed = undefined;
    if (revokedCount > 0) {
      this.logger.info('All autopilot grants revoked', { count: revokedCount });
    }
    return revokedCount;
  }
}
