import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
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
  selectMatchingAutopilotGrants,
} from '@kontourai/station-contracts/autopilot';
import { mutateJsonFile } from '@kontourai/station-shared/json-file-storage';
import { z } from 'zod';
import type { Logger } from '../utils/logger.js';
import {
  ManagedApprovalCeilingRefusedError,
  managedCeilingRefuses,
} from './managed-approval-ceiling.js';

const MAX_STORE_BYTES = 256 * 1024;
const MAX_RETIRED_IDS = 512;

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
  ownerPrincipalId: identity,
  bootId: z.string().min(1).max(128).optional(),
  reason: z.string().min(1).max(240).optional(),
});

const storeEnvelopeSchema = z.strictObject({
  version: z.literal(1),
  generation: z.number().int().nonnegative(),
  highWaterNow: z.number().int().nonnegative(),
  retiredIds: z.array(z.string().uuid()).max(MAX_RETIRED_IDS),
  grants: z.array(storedGrantSchema).max(128),
});

const signedStoreSchema = z.strictObject({
  envelope: storeEnvelopeSchema,
  mac: z.string().regex(/^[a-f0-9]{64}$/),
});

type StoreEnvelope = z.output<typeof storeEnvelopeSchema>;

export class AutopilotAuditWriteError extends Error {
  constructor(message = 'Autopilot audit log could not be written.') {
    super(message);
    this.name = 'AutopilotAuditWriteError';
  }
}

export function autopilotGrantKeyPath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-grant.key');
}

function autopilotGrantsFilePath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-grants.json');
}

function autopilotAuditLogPath(stationHome: string): string {
  return join(stationHome, 'security', 'autopilot-audit.jsonl');
}

function loadAutopilotGrantKey(path: string): Buffer {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const fd = openSync(path, 'r');
  try {
    const entry = fstatSync(fd);
    const posixModeInvalid =
      process.platform !== 'win32' && (entry.mode & 0o077) !== 0;
    const posixOwnerInvalid =
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      entry.uid !== process.getuid();
    if (
      !entry.isFile() ||
      entry.size !== 32 ||
      posixModeInvalid ||
      posixOwnerInvalid
    ) {
      throw new Error('Invalid autopilot grant signing key.');
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function emptyEnvelope(): StoreEnvelope {
  return {
    version: 1,
    generation: 0,
    highWaterNow: 0,
    retiredIds: [],
    grants: [],
  };
}

function trimRetiredIds(ids: Iterable<string>): string[] {
  const unique = Array.from(new Set(ids));
  return unique.length > MAX_RETIRED_IDS
    ? unique.slice(unique.length - MAX_RETIRED_IDS)
    : unique;
}

interface AutopilotAuditRecord {
  at: string;
  action: 'activate' | 'revoke' | 'revoke-all' | 'expired';
  grantId?: string;
  scope?: AutopilotGrantScope;
  expiry?: AutopilotGrantExpiry;
  expiresAt?: number | null;
  revokedCount?: number;
  ownerPrincipalId?: string;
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
  private cached?: {
    digest: string;
    envelope: StoreEnvelope;
  };
  private readonly key?: Buffer;
  private ignored = 0;
  private lastSeenGeneration = 0;
  private inMemoryHighWaterNow = 0;
  private readonly inMemoryRetiredIds = new Set<string>();
  private readonly monotonicDeadlines = new Map<string, bigint>();
  private readonly auditedExpirations = new Set<string>();
  private pendingPrune?: Promise<void>;
  private readonly io = {
    maxBytes: MAX_STORE_BYTES,
    label: 'Autopilot grants',
  };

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

  /** Wait for any background expiry-fence persistence to complete. */
  async flushPendingPersistence(): Promise<void> {
    await this.pendingPrune;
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

  private signEnvelope(envelope: StoreEnvelope): string {
    if (!this.key) throw new Error('Autopilot grant signing key unavailable.');
    return createHmac('sha256', this.key)
      .update(JSON.stringify(envelope))
      .digest('hex');
  }

  private verifyEnvelope(input: unknown): {
    envelope: StoreEnvelope;
    rejected: boolean;
  } {
    if (!this.key) throw new Error('Autopilot grant signing key unavailable.');
    const parsed = signedStoreSchema.safeParse(input);
    if (!parsed.success) {
      return { envelope: emptyEnvelope(), rejected: true };
    }
    const { envelope, mac } = parsed.data;
    const expected = this.signEnvelope(envelope);
    if (
      !timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(expected, 'hex'))
    ) {
      return { envelope: emptyEnvelope(), rejected: true };
    }
    if (envelope.generation < this.lastSeenGeneration) {
      return { envelope: emptyEnvelope(), rejected: true };
    }
    return { envelope, rejected: false };
  }

  private readRawBytesBounded(): Buffer | null {
    let fd: number;
    try {
      fd = openSync(this.path, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_STORE_BYTES) {
        throw new Error('Autopilot grants file exceeds size bound.');
      }
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  private ensureMonotonicDeadline(
    grant: AutopilotGrant,
    effectiveNow: number,
    monoNow: bigint,
  ): bigint | undefined {
    if (grant.expiry.kind !== 'duration') return undefined;
    const existing = this.monotonicDeadlines.get(grant.id);
    if (existing !== undefined) return existing;
    const expiresAt = effectiveAutopilotExpiresAt(grant);
    if (expiresAt === null) return undefined;
    const remainingMs = Math.max(0, expiresAt - effectiveNow);
    const deadline = monoNow + BigInt(remainingMs) * 1_000_000n;
    this.monotonicDeadlines.set(grant.id, deadline);
    return deadline;
  }

  private scheduleExpirationFence(
    expiredIds: readonly string[],
    highWaterNow: number,
  ): void {
    if (!this.key || expiredIds.length === 0) return;
    const prev = this.pendingPrune ?? Promise.resolve();
    this.pendingPrune = prev
      .catch(() => {})
      .then(async () => {
        try {
          await mutateJsonFile<unknown>(
            this.path,
            null,
            (current) => {
              const envelope =
                current === null
                  ? emptyEnvelope()
                  : this.verifyEnvelope(current).envelope;
              const retired = new Set([
                ...envelope.retiredIds,
                ...this.inMemoryRetiredIds,
                ...expiredIds,
              ]);
              const nextEnvelope: StoreEnvelope = storeEnvelopeSchema.parse({
                version: 1,
                generation:
                  Math.max(envelope.generation, this.lastSeenGeneration) + 1,
                highWaterNow: Math.max(
                  envelope.highWaterNow,
                  this.inMemoryHighWaterNow,
                  highWaterNow,
                ),
                retiredIds: trimRetiredIds(retired),
                grants: envelope.grants.filter((g) => !retired.has(g.id)),
              });
              this.lastSeenGeneration = nextEnvelope.generation;
              this.inMemoryHighWaterNow = nextEnvelope.highWaterNow;
              return {
                envelope: nextEnvelope,
                mac: this.signEnvelope(nextEnvelope),
              };
            },
            this.io,
          );
          this.cached = undefined;
        } catch {
          // Best-effort disk fence; in-memory retirement already blocks replay.
        }
      });
  }

  readActive(): readonly AutopilotGrant[] | undefined {
    if (managedCeilingRefuses('never')) return [];
    if (!this.key) return undefined;
    let envelope: StoreEnvelope;
    try {
      const raw = this.readRawBytesBounded();
      if (raw === null) {
        this.cached = undefined;
        this.ignored = 0;
        return [];
      }
      const digest = createHash('sha256').update(raw).digest('hex');
      if (this.cached?.digest === digest) {
        envelope = this.cached.envelope;
      } else {
        const parsed = JSON.parse(raw.toString('utf8')) as unknown;
        const verified = this.verifyEnvelope(parsed);
        if (verified.rejected) {
          this.ignored = 1;
          this.cached = undefined;
          this.logger.warn(
            'Ignored unauthenticated or rolled-back autopilot grants',
          );
          return [];
        }
        envelope = verified.envelope;
        this.ignored = 0;
        this.lastSeenGeneration = Math.max(
          this.lastSeenGeneration,
          envelope.generation,
        );
        this.inMemoryHighWaterNow = Math.max(
          this.inMemoryHighWaterNow,
          envelope.highWaterNow,
        );
        for (const id of envelope.retiredIds) {
          this.inMemoryRetiredIds.add(id);
        }
        this.cached = { digest, envelope };
      }
    } catch {
      this.cached = undefined;
      this.logger.error(
        'Autopilot grants could not be read. Autopilot grants are disabled.',
      );
      return undefined;
    }

    const wallNow = this.nowFn();
    const effectiveNow = Math.max(
      wallNow,
      envelope.highWaterNow,
      this.inMemoryHighWaterNow,
    );
    this.inMemoryHighWaterNow = effectiveNow;
    const monoNow = this.monotonicNowNsFn();
    const active: AutopilotGrant[] = [];
    const newlyExpired: string[] = [];

    for (const grant of envelope.grants) {
      if (this.inMemoryRetiredIds.has(grant.id)) {
        this.monotonicDeadlines.delete(grant.id);
        continue;
      }
      const clockBeforeCreation = wallNow < grant.createdAt;
      const wallActive =
        !clockBeforeCreation &&
        isAutopilotGrantActive(grant, {
          now: effectiveNow,
          currentBootId: this.bootId,
        });
      const monoDeadline = this.ensureMonotonicDeadline(
        grant,
        effectiveNow,
        monoNow,
      );
      const monoActive =
        monoDeadline === undefined ? true : monoNow < monoDeadline;

      if (wallActive && monoActive) {
        active.push(grant);
        continue;
      }

      // Irreversible expiration: retire in memory immediately and persist
      // a signed fence on disk so neither a second read nor a restart under a
      // rolled-back clock can reactivate this grant.
      this.monotonicDeadlines.delete(grant.id);
      this.inMemoryRetiredIds.add(grant.id);
      newlyExpired.push(grant.id);
      if (!this.auditedExpirations.has(grant.id)) {
        this.auditedExpirations.add(grant.id);
        this.writeAuditBestEffort({
          at: new Date(effectiveNow).toISOString(),
          action: 'expired',
          grantId: grant.id,
          scope: grant.scope,
          expiry: grant.expiry,
          expiresAt: grant.expiresAt,
          ownerPrincipalId: grant.ownerPrincipalId,
          createdBy: 'system',
        });
      }
    }

    if (newlyExpired.length > 0) {
      const fenceNow = Math.max(
        effectiveNow,
        ...envelope.grants
          .filter((g) => newlyExpired.includes(g.id))
          .map((g) => effectiveAutopilotExpiresAt(g) ?? effectiveNow),
      );
      this.inMemoryHighWaterNow = Math.max(this.inMemoryHighWaterNow, fenceNow);
      this.scheduleExpirationFence(newlyExpired, fenceNow);
    }

    return active;
  }

  activeGrantsFor(target: {
    ownerPrincipalId?: string;
    conversationId?: string;
    ancestorConversationIds?: readonly string[];
  }): readonly AutopilotGrant[] {
    const active = this.readActive();
    if (!active || active.length === 0) return [];
    const effectiveNow = Math.max(this.nowFn(), this.inMemoryHighWaterNow);
    return selectMatchingAutopilotGrants(active, {
      ...target,
      now: effectiveNow,
      currentBootId: this.bootId,
    });
  }

  activeGrantFor(target: {
    ownerPrincipalId?: string;
    conversationId?: string;
    ancestorConversationIds?: readonly string[];
  }): AutopilotGrant | undefined {
    return this.activeGrantsFor(target)[0];
  }

  async create(
    settings: AutopilotGrantSettings,
    ownerPrincipalId: string,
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
    const effectiveNow = Math.max(now, this.inMemoryHighWaterNow);
    const monoNow = this.monotonicNowNsFn();
    const expiresAt =
      settings.expiry.kind === 'duration'
        ? effectiveNow + settings.expiry.seconds * 1000
        : null;
    const grant = storedGrantSchema.parse({
      id: randomUUID(),
      scope: settings.scope,
      expiry: settings.expiry,
      createdAt: effectiveNow,
      expiresAt,
      createdBy: 'operator',
      ownerPrincipalId,
      ...(settings.expiry.kind === 'until-restart'
        ? { bootId: this.bootId }
        : {}),
      ...(settings.reason ? { reason: settings.reason } : {}),
    });

    let committedGeneration = this.lastSeenGeneration;
    await mutateJsonFile<unknown>(
      this.path,
      null,
      (current) => {
        const existing =
          current === null
            ? emptyEnvelope()
            : this.verifyEnvelope(current).envelope;
        const retired = new Set([
          ...existing.retiredIds,
          ...this.inMemoryRetiredIds,
        ]);
        const kept: AutopilotGrant[] = [];
        for (const item of existing.grants) {
          if (
            !retired.has(item.id) &&
            isAutopilotGrantActive(item, {
              now: effectiveNow,
              currentBootId: this.bootId,
            })
          ) {
            kept.push(item);
          } else {
            retired.add(item.id);
          }
        }
        const nextEnvelope = storeEnvelopeSchema.parse({
          version: 1,
          generation:
            Math.max(existing.generation, this.lastSeenGeneration) + 1,
          highWaterNow: Math.max(
            existing.highWaterNow,
            this.inMemoryHighWaterNow,
            effectiveNow,
          ),
          retiredIds: trimRetiredIds(retired),
          grants: [...kept, grant],
        });
        const signed = {
          envelope: nextEnvelope,
          mac: this.signEnvelope(nextEnvelope),
        };
        // Re-check caller authority right before emitting the audit record so
        // an aborted mutation never leaves a phantom activation line.
        assertCurrent();
        this.writeAuditFailClosed({
          at: new Date(effectiveNow).toISOString(),
          action: 'activate',
          grantId: grant.id,
          scope: grant.scope,
          expiry: grant.expiry,
          expiresAt: grant.expiresAt,
          ownerPrincipalId: grant.ownerPrincipalId,
          createdBy: 'operator',
        });
        committedGeneration = nextEnvelope.generation;
        return signed;
      },
      { ...this.io, assertCurrent },
    );

    this.lastSeenGeneration = Math.max(
      this.lastSeenGeneration,
      committedGeneration,
    );
    this.inMemoryHighWaterNow = Math.max(
      this.inMemoryHighWaterNow,
      effectiveNow,
    );
    if (grant.expiry.kind === 'duration') {
      this.monotonicDeadlines.set(
        grant.id,
        monoNow + BigInt(grant.expiry.seconds) * 1_000_000_000n,
      );
    }
    this.cached = undefined;
    this.logger.info('Autopilot grant activated', {
      grantId: grant.id,
      scope: grant.scope.kind,
      expiry: grant.expiry.kind,
    });
    return grant;
  }

  async revoke(id: string, assertCurrent: () => void): Promise<boolean> {
    assertCurrent();
    if (!this.key) {
      throw new Error('Autopilot grant signing key unavailable.');
    }
    if (!z.string().uuid().safeParse(id).success) {
      return false;
    }
    let revokedGrant: AutopilotGrant | undefined;
    let committedGeneration = this.lastSeenGeneration;
    await mutateJsonFile<unknown>(
      this.path,
      null,
      (current) => {
        const existing =
          current === null
            ? emptyEnvelope()
            : this.verifyEnvelope(current).envelope;
        const nextGrants = existing.grants.filter((grant) => {
          if (grant.id !== id) return true;
          revokedGrant = grant;
          return false;
        });
        if (!revokedGrant) {
          if (current !== null) return current;
          const empty = emptyEnvelope();
          return { envelope: empty, mac: this.signEnvelope(empty) };
        }
        // Fail-safe revocation: suppress the matched grant in memory BEFORE
        // writing audit/disk so an audit write failure never leaves an
        // operator-stopped grant active.
        this.inMemoryRetiredIds.add(id);
        this.monotonicDeadlines.delete(id);
        const now = Math.max(
          this.nowFn(),
          existing.highWaterNow,
          this.inMemoryHighWaterNow,
        );
        const nextEnvelope = storeEnvelopeSchema.parse({
          version: 1,
          generation:
            Math.max(existing.generation, this.lastSeenGeneration) + 1,
          highWaterNow: now,
          retiredIds: trimRetiredIds([
            ...existing.retiredIds,
            ...this.inMemoryRetiredIds,
            id,
          ]),
          grants: nextGrants,
        });
        const signed = {
          envelope: nextEnvelope,
          mac: this.signEnvelope(nextEnvelope),
        };
        assertCurrent();
        this.writeAuditFailClosed({
          at: new Date(now).toISOString(),
          action: 'revoke',
          grantId: revokedGrant.id,
          scope: revokedGrant.scope,
          expiry: revokedGrant.expiry,
          expiresAt: revokedGrant.expiresAt,
          ownerPrincipalId: revokedGrant.ownerPrincipalId,
          createdBy: 'operator',
        });
        committedGeneration = nextEnvelope.generation;
        return signed;
      },
      { ...this.io, assertCurrent },
    );
    this.lastSeenGeneration = Math.max(
      this.lastSeenGeneration,
      committedGeneration,
    );
    this.cached = undefined;
    if (revokedGrant) {
      this.logger.info('Autopilot grant revoked', { grantId: id });
      return true;
    }
    return false;
  }

  async revokeAll(assertCurrent: () => void): Promise<number> {
    assertCurrent();
    if (!this.key) {
      throw new Error('Autopilot grant signing key unavailable.');
    }
    // Fail-safe stop: suppress every currently visible grant in memory before
    // persisting, so an audit failure never leaves an active grant alive.
    for (const grant of this.readActive() ?? []) {
      this.inMemoryRetiredIds.add(grant.id);
      this.monotonicDeadlines.delete(grant.id);
    }
    let revokedCount = 0;
    let committedGeneration = this.lastSeenGeneration;
    await mutateJsonFile<unknown>(
      this.path,
      null,
      (current) => {
        const existing =
          current === null
            ? emptyEnvelope()
            : this.verifyEnvelope(current).envelope;
        revokedCount = existing.grants.length;
        for (const grant of existing.grants) {
          this.inMemoryRetiredIds.add(grant.id);
          this.monotonicDeadlines.delete(grant.id);
        }
        const now = Math.max(
          this.nowFn(),
          existing.highWaterNow,
          this.inMemoryHighWaterNow,
        );
        const nextEnvelope = storeEnvelopeSchema.parse({
          version: 1,
          generation:
            Math.max(existing.generation, this.lastSeenGeneration) + 1,
          highWaterNow: now,
          retiredIds: trimRetiredIds([
            ...existing.retiredIds,
            ...this.inMemoryRetiredIds,
          ]),
          grants: [],
        });
        const signed = {
          envelope: nextEnvelope,
          mac: this.signEnvelope(nextEnvelope),
        };
        if (revokedCount > 0) {
          assertCurrent();
          this.writeAuditFailClosed({
            at: new Date(now).toISOString(),
            action: 'revoke-all',
            revokedCount,
            createdBy: 'operator',
          });
        }
        committedGeneration = nextEnvelope.generation;
        return signed;
      },
      { ...this.io, assertCurrent },
    );
    this.lastSeenGeneration = Math.max(
      this.lastSeenGeneration,
      committedGeneration,
    );
    this.cached = undefined;
    if (revokedCount > 0) {
      this.logger.info('All autopilot grants revoked', { count: revokedCount });
    }
    return revokedCount;
  }
}
