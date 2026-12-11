/**
 * Plugin Permission System
 *
 * Three tiers: passive (auto-grant), active (prompt), trusted (prompt + warning).
 * Grants persisted in plugin-grants.json keyed by plugin name.
 *
 * Storage is FAIL-CLOSED (archive#1835, via {@link GrantsFileStore}): a
 * missing file reads as "no grants yet", but an unreadable, corrupt, or
 * ill-shaped file throws {@link PluginGrantsUnavailableError} instead of
 * silently reading as `{}` — which previously let `revokeAllGrants` persist a
 * total consent wipe and let a string-valued entry substring-match its way
 * into a grant. Enforcement predicates that must not throw use
 * {@link hasGrant} (deny, loudly); consent/write paths and display surfaces
 * use the throwing forms and surface "grants unavailable".
 *
 * A grant is bound to CONTENT, not to a name (archive#4288). See
 * {@link PluginGrantRecord} and {@link readPluginGrantState} for what that
 * means, what an un-bound legacy grant does, and why.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  PermissionTier,
  PluginManifest,
} from '@kontourai/station-contracts/plugin';
import {
  isCanonicalPluginId,
  permissionTier,
} from '@kontourai/station-contracts/plugin';
import { isRecord } from '../../utils/is-record.js';
import { createLogger, type Logger } from '../../utils/logger.js';
import {
  GrantsFileStore,
  GrantsStoreUnavailableError,
} from './grants-file-store.js';
import {
  pluginContentDigest,
  refreshPluginContentDigest,
  withPluginContentLock,
} from './plugin-content-integrity.js';

export type { PermissionTier };

const logger = createLogger({ name: 'plugin-permissions' });

// ── Permission Tiers ───────────────────────────────────

/**
 * Delegates to the contracts-level map (archive#3815) so enforcement and the
 * permission review surface cannot disagree about a permission's tier.
 */
export function getPermissionTier(permission: string): PermissionTier {
  return permissionTier(permission);
}

export function needsConsent(permission: string): boolean {
  return getPermissionTier(permission) !== 'passive';
}

// ── Grants Storage ─────────────────────────────────────

/**
 * On-disk entry for one plugin. Legacy and revisioned shapes are valid and mean
 * different things — nothing is coerced between them:
 *
 * - `string[]` — a grant recorded before grants were bound to content
 *   (archive#4288). The permissions are real; the tree they were granted
 *   against was never recorded, so it is UNKNOWN, not empty.
 * - `{ permissions, contentDigest, installAuthority? }` — a grant bound to
 *   exactly the bytes {@link computePluginContentDigest} saw when consent was
 *   given. The optional Station-authored install authority shares this
 *   existing locked host record so dependency lifecycle does not create a
 *   parallel ledger. It may keep an object with `permissions: []` alive until
 *   uninstall finishes.
 *
 * - `mutationRevision` is a host-generated permission-decision identity.
 *   A revisioned record may omit contentDigest to preserve an unbound legacy
 *   decision or empty tombstone. An empty tombstone grants nothing but prevents
 *   same-value revocation/regrant from being erased by an older rollback.
 *
 * Anything else is corruption and throws (decision 1 of the store's policy).
 */
export interface PluginDependencyOwnershipEntry {
  id: string;
  contentDigest: string;
  /** Managed cleanup custody belongs to this admission, not identical future bytes. */
  generation?: string;
}

/**
 * Station-authored install authority stored beside the existing per-plugin
 * grant record. It deliberately does not live in the mutable plugin tree: a
 * plugin may change its own manifest and bytes, but those inputs cannot mint
 * deletion authority over another installed plugin.
 */
export interface PluginInstallAuthorityRecord {
  version: 1;
  installedDigest: string;
  ownedDependencies: PluginDependencyOwnershipEntry[];
  /** Host-only CAS identity; absent on pre-handoff records. */
  ownershipRevision?: string;
}

type StoredGrantEntry =
  | string[]
  | {
      permissions: string[];
      contentDigest?: string;
      /** Host mutation identity, also retained on permission tombstones. */
      mutationRevision?: string;
      installAuthority?: PluginInstallAuthorityRecord;
    };

interface GrantsFile {
  [pluginName: string]: StoredGrantEntry;
}

/**
 * One plugin's grants as recorded, with the content they were recorded
 * against. `contentDigest === null` means the record predates content binding
 * — absence of evidence, deliberately not the same value as a digest that
 * fails to match.
 */
export interface PluginGrantRecord {
  permissions: string[];
  contentDigest: string | null;
  installAuthority?: PluginInstallAuthorityRecord;
}

/**
 * How the recorded grant relates to the tree that is installed right now.
 * Every value is DERIVED from a comparison; none is a stored label.
 *
 * - `none` — nothing is recorded for this plugin, so there is nothing to bind.
 * - `bound` — the recorded digest equals the tree's digest. The grant
 *   describes what is installed.
 * - `unverified` — the record predates content binding (no digest was ever
 *   stored). We know the operator consented; we do not know to what.
 * - `changed` — the tree's digest differs from the recorded one, OR the tree
 *   cannot be digested at all. The grant does not describe what is installed.
 */
export type PluginContentBinding = 'none' | 'bound' | 'unverified' | 'changed';

/**
 * **The one derivation**, as a pure function of the stored record and the
 * digest of the tree installed right now. Every consumer — the read path
 * ({@link readPluginGrantState}) and the write path
 * ({@link grantPermissions}) — goes through here, so a grant can never be
 * recorded as effective on terms the read path would have withheld.
 *
 * On `changed`, NOTHING stays effective. See {@link readPluginGrantState} for
 * why that includes passive permissions.
 */
function derivePluginGrantBinding(
  record: PluginGrantRecord,
  currentDigest: string | null,
): { binding: PluginContentBinding; granted: string[]; withheld: string[] } {
  if (record.permissions.length === 0) {
    return { binding: 'none', granted: [], withheld: [] };
  }
  const binding: PluginContentBinding =
    currentDigest === null
      ? 'changed'
      : record.contentDigest === null
        ? 'unverified'
        : record.contentDigest === currentDigest
          ? 'bound'
          : 'changed';
  return binding === 'changed'
    ? { binding, granted: [], withheld: [...record.permissions] }
    : { binding, granted: [...record.permissions], withheld: [] };
}

/** The single derivation every consumer of "what may this plugin do" reads. */
export interface PluginGrantState {
  /** Permissions the store records, ignoring content. */
  recorded: string[];
  /** Permissions that are EFFECTIVE right now. */
  granted: string[];
  /** `recorded` minus `granted` — what the binding took away, by name. */
  withheld: string[];
  binding: PluginContentBinding;
  recordedDigest: string | null;
  currentDigest: string | null;
}

/** The plugin grants store cannot be read; nothing may be decided from it. */
export class PluginGrantsUnavailableError extends GrantsStoreUnavailableError {
  constructor(
    storePath: string,
    detail: string,
    options?: { cause?: unknown },
  ) {
    super(storePath, detail, options);
    this.name = 'PluginGrantsUnavailableError';
  }
}

/**
 * A grant was about to be recorded for a plugin whose installed tree cannot be
 * digested. Consent is consent to bytes; bytes that cannot be read cannot be
 * consented to, so the write is refused rather than stored unbound.
 */
export class PluginContentUnavailableError extends Error {
  readonly pluginName: string;

  constructor(pluginName: string) {
    super(
      `Plugin '${pluginName}' content could not be read, so nothing was granted`,
    );
    this.name = 'PluginContentUnavailableError';
    this.pluginName = pluginName;
  }
}

export function pluginGrantsPath(projectHomeDir: string): string {
  return join(projectHomeDir, 'plugin-grants.json');
}

/**
 * The one place that answers "which tree is a grant for this home bound to".
 *
 * Every caller in the tree already builds `join(projectHomeDir, 'plugins')`
 * for itself (the runtime loader, the subscription service, the route
 * wiring). Deriving it here instead of threading a second parameter through
 * ten call sites removes the only way two callers could disagree about which
 * directory a plugin's consent is bound to.
 */
export function pluginsDirFor(projectHomeDir: string): string {
  return join(projectHomeDir, 'plugins');
}

/** Valid = plain object; every value a legacy array or a bound record. */
function pluginGrantsShapeProblems(value: unknown): string[] {
  if (!isRecord(value)) {
    return ['must be a plain object keyed by plugin name'];
  }
  const problems: string[] = [];
  const permissionsProblem = (pluginName: string, granted: unknown): void => {
    if (!Array.isArray(granted)) {
      problems.push(
        `${pluginName}: grants must be an array of permission strings`,
      );
      return;
    }
    if (granted.some((permission) => typeof permission !== 'string')) {
      problems.push(`${pluginName}: grants must contain only strings`);
    }
  };
  for (const [pluginName, entry] of Object.entries(value)) {
    if (Array.isArray(entry)) {
      permissionsProblem(pluginName, entry);
      continue;
    }
    if (!isRecord(entry)) {
      problems.push(
        `${pluginName}: entry must be an array of permission strings or a { permissions, contentDigest } record`,
      );
      continue;
    }
    permissionsProblem(pluginName, entry.permissions);
    const revisioned =
      typeof entry.mutationRevision === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        entry.mutationRevision,
      );
    if (entry.mutationRevision !== undefined && !revisioned)
      problems.push(
        `${pluginName}: mutationRevision must be a host mutation identity`,
      );
    if (entry.contentDigest === undefined && revisioned) {
      // An explicit revision preserves absence of content binding; never invent a digest.
    } else if (typeof entry.contentDigest !== 'string') {
      problems.push(
        `${pluginName}: contentDigest must be the digest string the grant was given against`,
      );
    } else if (entry.contentDigest.length === 0) {
      problems.push(`${pluginName}: contentDigest must not be empty`);
    }
    if (entry.installAuthority !== undefined) {
      const authority = entry.installAuthority;
      if (!isRecord(authority)) {
        problems.push(`${pluginName}: installAuthority must be an object`);
        continue;
      }
      const authorityKeys = Object.keys(authority).sort().join(',');
      if (
        authorityKeys !== 'installedDigest,ownedDependencies,version' &&
        authorityKeys !==
          'installedDigest,ownedDependencies,ownershipRevision,version'
      ) {
        problems.push(`${pluginName}: installAuthority has unexpected fields`);
        continue;
      }
      if (authority.version !== 1) {
        problems.push(`${pluginName}: installAuthority version must be 1`);
      }
      if (
        authority.ownershipRevision !== undefined &&
        (typeof authority.ownershipRevision !== 'string' ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(
            authority.ownershipRevision,
          ))
      ) {
        problems.push(
          `${pluginName}: installAuthority ownershipRevision must be a UUID`,
        );
      }
      if (
        typeof authority.installedDigest !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(authority.installedDigest)
      ) {
        problems.push(
          `${pluginName}: installAuthority installedDigest must be a SHA-256 digest`,
        );
      }
      if (
        !Array.isArray(authority.ownedDependencies) ||
        authority.ownedDependencies.length > 256
      ) {
        problems.push(
          `${pluginName}: installAuthority ownedDependencies must be a bounded array`,
        );
        continue;
      }
      const ids = new Set<string>();
      for (const dependency of authority.ownedDependencies) {
        if (
          !isRecord(dependency) ||
          !['contentDigest,id', 'contentDigest,generation,id'].includes(
            Object.keys(dependency).sort().join(','),
          ) ||
          (dependency.generation !== undefined &&
            (typeof dependency.generation !== 'string' ||
              !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(
                dependency.generation,
              ))) ||
          !isCanonicalPluginId(dependency.id) ||
          typeof dependency.contentDigest !== 'string' ||
          !/^sha256:[0-9a-f]{64}$/.test(dependency.contentDigest)
        ) {
          problems.push(
            `${pluginName}: installAuthority contains a malformed dependency`,
          );
          continue;
        }
        if (ids.has(dependency.id)) {
          problems.push(
            `${pluginName}: installAuthority contains duplicate dependency ids`,
          );
        }
        ids.add(dependency.id);
      }
    }
  }
  return problems;
}

/** Backup readers use the same authority schema as the live host store. */
export function isPluginInstallAuthorityRecord(
  value: unknown,
): value is PluginInstallAuthorityRecord {
  return (
    value !== undefined &&
    pluginGrantsShapeProblems({
      validation: {
        permissions: [],
        contentDigest: 'validation',
        installAuthority: value,
      },
    }).length === 0
  );
}

/** Reads one entry into the normalized record. Never coerces a bad shape. */
function toGrantRecord(entry: StoredGrantEntry | undefined): PluginGrantRecord {
  if (entry === undefined) return { permissions: [], contentDigest: null };
  if (Array.isArray(entry)) {
    return { permissions: [...entry], contentDigest: null };
  }
  return {
    permissions: [...entry.permissions],
    contentDigest: entry.contentDigest ?? null,
    ...(entry.installAuthority
      ? { installAuthority: structuredClone(entry.installAuthority) }
      : {}),
  };
}

function toStoredEntry(record: PluginGrantRecord): StoredGrantEntry {
  return record.contentDigest === null && !record.installAuthority
    ? [...record.permissions]
    : {
        permissions: [...record.permissions],
        ...(record.contentDigest !== null
          ? { contentDigest: record.contentDigest }
          : {}),
        ...(record.installAuthority
          ? { installAuthority: structuredClone(record.installAuthority) }
          : {}),
      };
}

function grantsStore(projectHomeDir: string): GrantsFileStore<GrantsFile> {
  return new GrantsFileStore<GrantsFile>({
    filePath: pluginGrantsPath(projectHomeDir),
    storeLabel: 'plugin-grants',
    shapeProblems: pluginGrantsShapeProblems,
    makeUnavailableError: (storePath, detail, cause) =>
      new PluginGrantsUnavailableError(storePath, detail, { cause }),
    emptyValue: {},
  });
}

/** Opaque observation of the last permission decision; never permission itself. */
export type PluginGrantRevision = string & {
  readonly __pluginGrantRevision: unique symbol;
};
type PermissionState = Pick<PluginGrantRecord, 'permissions' | 'contentDigest'>;
type GrantWriteReceipt = {
  before: PermissionState;
  beforeRevision: PluginGrantRevision;
  afterRevision: PluginGrantRevision;
  restoredRevision?: PluginGrantRevision;
};
export type PluginGrantRollbackResult = {
  state: 'restored' | 'superseded' | 'unchanged' | 'unavailable';
};
export interface PluginGrantMutationScope {
  /** Expected next owned write; observe again after the scope completes. */
  readonly revision: PluginGrantRevision;
  run<T>(operation: () => Promise<T>): Promise<T>;
  commit(): void;
  rollback(): Promise<PluginGrantRollbackResult>;
}
export interface PluginGrantRevisionSnapshot {
  revisionFor(pluginName: string): PluginGrantRevision;
}
export class PluginGrantMutationSupersededError extends Error {
  readonly code = 'plugin_grant_mutation_superseded';
  constructor() {
    super(
      'Plugin permissions changed. Review them before retrying this operation.',
    );
  }
}
interface GrantMutationOwner {
  home: string;
  plugin: string;
  expected: PluginGrantRevision;
  receipts: GrantWriteReceipt[];
  closed: boolean;
  superseded: boolean;
}
const grantMutationContexts = new AsyncLocalStorage<
  Array<{ owner: GrantMutationOwner; active: boolean }>
>();

function permissionState(entry: StoredGrantEntry | undefined): PermissionState {
  const record = toGrantRecord(entry);
  return {
    permissions: record.permissions,
    contentDigest: record.permissions.length ? record.contentDigest : null,
  };
}
function grantRevision(
  entry: StoredGrantEntry | undefined,
): PluginGrantRevision {
  if (entry && !Array.isArray(entry) && entry.mutationRevision)
    return entry.mutationRevision as PluginGrantRevision;
  return `legacy:${createHash('sha256')
    .update(JSON.stringify(permissionState(entry)))
    .digest('hex')}` as PluginGrantRevision;
}
function permissionTombstone(entry: StoredGrantEntry | undefined): boolean {
  return (
    !!entry &&
    !Array.isArray(entry) &&
    !!entry.mutationRevision &&
    !entry.permissions.length &&
    entry.contentDigest === undefined &&
    !entry.installAuthority
  );
}
function withGrantRevision(
  entry: StoredGrantEntry | undefined,
  revision: string,
): StoredGrantEntry {
  return Array.isArray(entry)
    ? { permissions: [...entry], mutationRevision: revision }
    : entry
      ? { ...entry, mutationRevision: revision }
      : { permissions: [], mutationRevision: revision };
}

function permissionHomeKey(home: string): string {
  let ancestor = resolve(home);
  const suffix: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(ancestor), ...suffix.reverse());
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        dirname(ancestor) === ancestor
      )
        throw new PluginGrantsUnavailableError(
          pluginGrantsPath(home),
          'permission owner is unavailable',
          { cause: error },
        );
      suffix.push(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
}

/** Request-entry observation, before acquisition reveals a package name. */
export function observePluginGrantRevisions(
  projectHomeDir: string,
): PluginGrantRevisionSnapshot {
  const grants = grantsStore(projectHomeDir).read();
  const revisions = new Map(
    Object.entries(grants).map(([key, entry]) => [key, grantRevision(entry)]),
  );
  const absent = grantRevision(undefined);
  return Object.freeze({
    revisionFor: (pluginName: string): PluginGrantRevision =>
      revisions.get(pluginName) ?? absent,
  });
}

export function readPluginGrantRevision(
  projectHomeDir: string,
  pluginName: string,
): PluginGrantRevision {
  return observePluginGrantRevisions(projectHomeDir).revisionFor(pluginName);
}

/** A receipt owner holds no store/content lock while installation or other work awaits. */
export function createPluginGrantMutationScope(
  projectHomeDir: string,
  pluginName: string,
  options?: { expectedRevision?: string },
): PluginGrantMutationScope {
  const initial = readPluginGrantRevision(projectHomeDir, pluginName);
  if (
    options?.expectedRevision !== undefined &&
    options.expectedRevision !== initial
  )
    throw new PluginGrantMutationSupersededError();
  const owner: GrantMutationOwner = {
    home: permissionHomeKey(projectHomeDir),
    plugin: pluginName,
    expected: initial,
    receipts: [],
    closed: false,
    superseded: false,
  };
  let running = false;
  let failed = false;
  return Object.freeze({
    get revision() {
      return owner.expected;
    },
    async run<T>(operation: () => Promise<T>): Promise<T> {
      if (owner.superseded) throw new PluginGrantMutationSupersededError();
      if (owner.closed || running || failed)
        throw new Error('Plugin permission scope is not available.');
      if (
        (grantMutationContexts.getStore() ?? []).some(
          (c) =>
            c.active &&
            c.owner.home === owner.home &&
            c.owner.plugin === owner.plugin,
        )
      )
        throw new Error(
          'Plugin permission scopes cannot nest for the same plugin.',
        );
      running = true;
      const context = { owner, active: true };
      try {
        return await grantMutationContexts.run(
          [...(grantMutationContexts.getStore() ?? []), context],
          operation,
        );
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        context.active = false;
        running = false;
      }
    },
    commit() {
      if (running || failed || owner.superseded)
        throw new Error(
          'Plugin permission scope cannot commit incomplete work.',
        );
      owner.closed = true;
      owner.receipts.length = 0;
    },
    async rollback(): Promise<PluginGrantRollbackResult> {
      if (running || owner.closed)
        throw new Error('Plugin permission scope is not available.');
      if (owner.superseded || !owner.receipts.length) {
        owner.closed = true;
        owner.receipts.length = 0;
        return { state: owner.superseded ? 'superseded' : 'unchanged' };
      }
      let restored = false,
        superseded = false;
      try {
        await grantsStore(projectHomeDir).mutate(
          pluginName,
          (grants) => {
            for (const receipt of [...owner.receipts].reverse()) {
              const current = grants[pluginName];
              const revision = grantRevision(current);
              if (revision !== receipt.afterRevision) {
                if (
                  (revision === receipt.beforeRevision ||
                    revision === receipt.restoredRevision) &&
                  isDeepStrictEqual(permissionState(current), receipt.before)
                )
                  continue;
                superseded = true;
                break;
              }
              // Custody belongs to its own owner. Never restore an old authority snapshot.
              const authority = toGrantRecord(current).installAuthority;
              const before = toStoredEntry({
                ...receipt.before,
                ...(authority ? { installAuthority: authority } : {}),
              });
              const restoredRevision =
                receipt.restoredRevision ??
                (receipt.beforeRevision.startsWith('legacy:')
                  ? (randomUUID() as PluginGrantRevision)
                  : receipt.beforeRevision);
              receipt.restoredRevision = restoredRevision;
              grants[pluginName] = withGrantRevision(before, restoredRevision);
              restored = true;
            }
            return grants;
          },
          { skipUnchanged: true },
        );
      } catch (error) {
        if (error instanceof PluginGrantsUnavailableError)
          return { state: 'unavailable' };
        throw error;
      }
      owner.closed = true;
      owner.receipts.length = 0;
      return {
        state: superseded ? 'superseded' : restored ? 'restored' : 'unchanged',
      };
    },
  });
}

/** Stamp permission decisions in the same file/lock, including same-value decisions.
 * Authority-only mutations retain the current permission revision and cannot join a grant rollback. */
async function mutatePluginGrants(
  projectHomeDir: string,
  mutatedKey: string,
  update: (current: GrantsFile) => GrantsFile,
  permissionDecision = false,
): Promise<GrantsFile> {
  return grantsStore(projectHomeDir).mutate(mutatedKey, (current) => {
    const before = structuredClone(current);
    const home = permissionHomeKey(projectHomeDir);
    const active = (grantMutationContexts.getStore() ?? []).filter(
      (c) => c.active && !c.owner.closed,
    );
    const targetOwner = [...active]
      .reverse()
      .find((c) => c.owner.plugin === mutatedKey);
    if (targetOwner && targetOwner.owner.home !== home) {
      targetOwner.owner.superseded = true;
      throw new PluginGrantMutationSupersededError();
    }
    const contexts = active.filter((c) => c.owner.home === home);
    const check = (key: string) => {
      if (active.length && !contexts.some((c) => c.owner.plugin === key))
        throw new Error(
          'Permission mutation is outside its owned plugin scope.',
        );
      for (const { owner } of contexts.filter((c) => c.owner.plugin === key)) {
        if (owner.receipts.length >= 1024)
          throw new Error(
            'Plugin permission mutation scope exceeded its bounded limit.',
          );
        if (owner.expected !== grantRevision(before[key])) {
          owner.superseded = true;
          throw new PluginGrantMutationSupersededError();
        }
      }
    };
    if (permissionDecision) check(mutatedKey);
    const next = update(current);
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(next),
      mutatedKey,
    ])) {
      const changed = !isDeepStrictEqual(
        permissionState(before[key]),
        permissionState(next[key]),
      );
      const decision = changed || (permissionDecision && key === mutatedKey);
      if (decision) {
        check(key);
        const revision = randomUUID() as PluginGrantRevision;
        const receipt = {
          before: permissionState(before[key]),
          beforeRevision: grantRevision(before[key]),
          afterRevision: revision,
        };
        next[key] = withGrantRevision(next[key], revision);
        // Retain the attempt before the atomic writer: a write error can be indeterminate.
        for (const { owner } of contexts.filter(
          (c) => c.owner.plugin === key,
        )) {
          owner.receipts.push(receipt);
          owner.expected = revision;
        }
      } else {
        const revision =
          before[key] && !Array.isArray(before[key])
            ? before[key].mutationRevision
            : undefined;
        if (revision) next[key] = withGrantRevision(next[key], revision);
      }
    }
    return next;
  });
}

/**
 * One plugin's record, exactly as stored. Throws
 * {@link PluginGrantsUnavailableError} when the store is unreadable or
 * corrupt. A missing store reads as no grants.
 *
 * This is the RECORD, not the decision — it says what was consented to and
 * against which bytes, and says nothing about whether those bytes are still
 * installed. Use {@link readPluginGrantState} to decide anything.
 */
export function readPluginGrantRecord(
  projectHomeDir: string,
  pluginName: string,
): PluginGrantRecord {
  return toGrantRecord(grantsStore(projectHomeDir).read()[pluginName]);
}

export function readPluginGrantRecords(
  projectHomeDir: string,
): ReadonlyMap<string, PluginGrantRecord> {
  return new Map(
    Object.entries(grantsStore(projectHomeDir).read()).map(([name, entry]) => [
      name,
      toGrantRecord(entry),
    ]),
  );
}

/** Server-owned artifact capture. Callers obtain it from installation authority,
 * never from request JSON; currentness includes a fresh physical digest check. */
export interface CapturedPluginPermissionArtifact {
  readonly generation?: string;
  readonly pluginId: string;
  readonly digest: string;
  isCurrent(): boolean;
  isCurrentAsync?(): Promise<boolean>;
}

/**
 * **The derivation.** What this plugin may actually do right now, and why.
 *
 * The defect this closes (archive#4288): `POST /:name/update` replaces a
 * plugin's code, agents, integrations and providers, and the grants recorded
 * against the reviewed bytes carried over to bytes nobody reviewed. Consent
 * was attached to a permission NAME; the design note
 * (`docs/design/plugin-authority-model.md`, "What consent is attached to")
 * calls that one of three incompatible answers Station holds at once, and
 * names attaching the digest to ordinary grants as the cheapest fix.
 *
 * The policy, per state:
 *
 * - `bound` — everything recorded is effective.
 * - `changed` — **every recorded permission is withheld, passive included.**
 *   Positive evidence that the installed bytes are not the reviewed bytes is
 *   exactly what invalidates a consent, so nothing recorded applies until it
 *   is given again.
 *
 *   The passive half of that is a deliberate reversal of the first draft,
 *   which retained passive permissions on the argument that a passive
 *   permission is not consent (`processInstallPermissions` grants them
 *   without asking anyone) so withholding them would cost capability and
 *   protect nothing.
 *
 *   That argument was originally rebutted by naming a specific escalation:
 *   the isolated frame's `api-request` bridge authorized on any granted NAME,
 *   so one surviving passive grant was a credentialed call to any `/api/`
 *   path. archive#4300 DELETED that bridge, and this docblock is restated
 *   rather than left standing on a mechanism that no longer exists — a
 *   comment naming a removed bridge is how the next reader concludes the
 *   decision has lost its reason.
 *
 *   The decision does not depend on that mechanism and is unchanged: a
 *   `changed` binding is positive evidence that the bytes any consent was
 *   given for are gone. Withholding on that evidence is right for every
 *   permission whether or not some particular caller could have spent it,
 *   because the question is what the record still attests to, not what the
 *   holder can currently reach. Restricting the withhold to permissions
 *   someone can name a live consumer for would make this store's answer a
 *   function of the rest of the codebase.
 *
 *   What the first draft's argument DOES still establish is the price:
 *   re-acquiring a passive permission is cheap, because the next update or
 *   re-install auto-grants it again through Station's own path. That is the
 *   right shape — a capability re-acquired by an operator gesture through a
 *   surface that re-binds, rather than inherited by bytes nobody reviewed.
 * - `unverified` — **everything recorded stays effective.** This is the
 *   migration decision for grants that predate content binding, and it is
 *   deliberate rather than convenient. Fail-closed is right for `changed`
 *   because a mismatch is EVIDENCE. A missing digest is the ABSENCE of
 *   evidence: it says the record was written by older code, not that anything
 *   was tampered with. Refusing it would revoke every already-consented
 *   plugin on the upgrade that introduces this file, for no gain — the store
 *   holds nothing to compare against, so failing closed cannot distinguish a
 *   plugin that was quietly laundered before the upgrade from one that never
 *   changed. It would only teach the operator that the re-consent prompt is
 *   noise to click through, which damages the ceremony this mechanism is
 *   protecting. What it must NOT be is invisible: the state is derived, it is
 *   returned on `GET /api/plugins` and `GET /api/plugins/:name/permissions`,
 *   and the permissions panel says so in words. And it closes on first
 *   contact: the next grant ({@link grantPermissions}) or update
 *   ({@link rebindGrantsAfterContentChange}) for that plugin writes a digest,
 *   after which it is bound like anything else. Revocation deliberately does
 *   NOT close it — withdrawing a permission is not a statement about the
 *   bytes the remaining ones were granted against.
 * - `changed` also covers an UNREADABLE tree (`currentDigest === null`): a
 *   tree we cannot digest cannot be shown to be the reviewed one.
 *
 * Cost: `currentDigest` is the memoized {@link pluginContentDigest}, so a
 * plugin with no recorded grants never walks its tree at all, and one with
 * grants walks it once per content mutation rather than once per call.
 */
export function readPluginGrantState(
  projectHomeDir: string,
  pluginName: string,
  artifact?: CapturedPluginPermissionArtifact,
): PluginGrantState {
  const record = readPluginGrantRecord(projectHomeDir, pluginName);
  // A plugin with no recorded grants has nothing to bind, so it never walks
  // its tree at all.
  const currentDigest =
    record.permissions.length === 0
      ? null
      : artifact
        ? artifact.pluginId === pluginName && artifact.isCurrent()
          ? artifact.digest
          : null
        : pluginContentDigest(pluginsDirFor(projectHomeDir), pluginName);
  return describePluginGrantState(record, currentDigest);
}

/** Reread grants after the yielding byte check so revocation during I/O wins. */
export async function readPluginGrantStateAsync(
  projectHomeDir: string,
  pluginName: string,
  artifact: CapturedPluginPermissionArtifact,
): Promise<PluginGrantState> {
  const initial = readPluginGrantRecord(projectHomeDir, pluginName);
  if (initial.permissions.length === 0)
    return describePluginGrantState(initial, null);
  const current =
    artifact.pluginId === pluginName &&
    (await (artifact.isCurrentAsync?.() ?? artifact.isCurrent()));
  const record = readPluginGrantRecord(projectHomeDir, pluginName);
  return describePluginGrantState(
    record,
    current && record.permissions.length > 0 ? artifact.digest : null,
  );
}

/** Inert presentation of a caller's observed bytes; invocation checks own fresh observation. */
export function describePluginGrantState(
  record: PluginGrantRecord,
  currentDigest: string | null,
): PluginGrantState {
  const { binding, granted, withheld } = derivePluginGrantBinding(
    record,
    currentDigest,
  );
  return {
    recorded: [...record.permissions],
    granted,
    withheld,
    binding,
    recordedDigest: record.contentDigest,
    currentDigest,
  };
}

/**
 * EFFECTIVE grants — what the plugin may do, after the content binding is
 * applied. Every enforcement predicate and every display surface reads this,
 * so none of them can disagree about whether a changed tree still holds a
 * grant.
 *
 * Throws {@link PluginGrantsUnavailableError} when the store is unreadable or
 * corrupt. A missing store reads as no grants.
 */
export function getPluginGrants(
  projectHomeDir: string,
  pluginName: string,
): string[] {
  return readPluginGrantState(projectHomeDir, pluginName).granted;
}

/**
 * Records consent, bound to the bytes on disk at this instant.
 *
 * **What carries over is the EFFECTIVE set, never the recorded one**
 * (archive#4288, review HIGH 1). The first draft unioned the whole stored
 * record with the new permissions and stamped the result with the current
 * digest, so granting *anything* re-blessed *everything* already recorded
 * against bytes nobody had reviewed. That laundered consent straight past
 * this route's own ceremony: `POST /:name/grant` refuses `trusted`
 * permissions outright ("Trusted plugin permissions require an isolated host
 * approval channel"), yet a plugin whose tree had been replaced could get its
 * withheld `plugin.server` back by having the operator approve `ui.confirm`.
 *
 * Running the record through {@link derivePluginGrantBinding} first means the
 * new entry is exactly "what this plugin may do right now, plus what is being
 * consented to right now". From `bound` or `unverified` that is the old
 * union, unchanged. From `changed` it is only the new permissions, because a
 * `changed` binding grants nothing — re-consent has to be asked for, one
 * permission at a time, through the surface that is allowed to ask.
 *
 * The digest is REFRESHED rather than read from the memo: a grant commits
 * immediately after an install or a build wrote the tree, and pinning a value
 * cached before those writes would bind consent to a tree that no longer
 * exists — which the very next load would read as a mismatch and withhold.
 *
 * A tree that cannot be digested refuses the write
 * ({@link PluginContentUnavailableError}) instead of storing an unbound grant.
 * The trusted-tier host-approval path already refuses on the same condition
 * (`derivePluginTrustTarget` returns null on a null digest); this makes the
 * ordinary path agree with it.
 *
 * **It returns what it derived, not what it was asked for** (archive#4288,
 * delta review MEDIUM 2). Withdrawing the rest of a `changed` record is the
 * correct behaviour; doing it silently is not. Granting one permission from a
 * `changed` binding deletes every other recorded permission — `trusted` ones
 * included, which are re-acquirable only through the isolated host-approval
 * channel — so the caller has to be able to say so. `withdrawn` is the
 * recorded set minus the set that was actually written; `granted` is what the
 * plugin holds now. This route's own install path already established the
 * standard: a capability that disappears without a word is its own defect.
 */
export async function grantPermissions(
  projectHomeDir: string,
  pluginName: string,
  permissions: string[],
  artifact?: CapturedPluginPermissionArtifact,
): Promise<{ granted: string[]; withdrawn: string[] }> {
  let outcome: { granted: string[]; withdrawn: string[] } = {
    granted: [],
    withdrawn: [],
  };
  await mutatePluginGrants(
    projectHomeDir,
    pluginName,
    (grants) => {
      // Inside the updater on purpose: the store's own read has already
      // succeeded and its lock is held, so an unreadable grants store reports
      // itself as such rather than being masked by whatever the tree read says,
      // and the digest is taken with the write serialized behind it.
      const contentDigest = artifact
        ? artifact.pluginId === pluginName && artifact.isCurrent()
          ? artifact.digest
          : null
        : refreshPluginContentDigest(pluginsDirFor(projectHomeDir), pluginName);
      if (contentDigest === null) {
        throw new PluginContentUnavailableError(pluginName);
      }
      const record = toGrantRecord(grants[pluginName]);
      // The EFFECTIVE set under the binding this write is about to replace —
      // see the note above. On `changed` this is empty, so the withheld
      // permissions are withdrawn here rather than re-blessed.
      const { granted: carried } = derivePluginGrantBinding(
        record,
        contentDigest,
      );
      const next = new Set(carried);
      for (const p of permissions) next.add(p);
      outcome = {
        granted: [...next],
        withdrawn: record.permissions.filter(
          (permission) => !next.has(permission),
        ),
      };
      grants[pluginName] = toStoredEntry({
        permissions: [...next],
        contentDigest,
        ...(record.installAuthority
          ? { installAuthority: record.installAuthority }
          : {}),
      });
      return grants;
    },
    true,
  );
  // Read only after `mutate` resolved: the updater runs before the write, and
  // a write that threw must not report a grant that never landed.
  return outcome;
}

/**
 * Re-binds a plugin's grants after Station itself replaced its content
 * (archive#4288, acceptance 3). Called inside the content lock by BOTH paths
 * that replace an installed plugin's tree — `POST /:name/update` and
 * `installPluginFromSource` when it installs over an existing plugin (review
 * HIGH 2) — once the new tree is final (post-build, post-integration-copy)
 * and before anything reads a grant from it.
 *
 * What it does, and why it is a WRITE rather than the read-path withholding
 * above: a Station-mediated replacement is positive knowledge that the
 * reviewed bytes are gone. Leaving the old permissions recorded-but-ineffective would give the
 * store one truth and the derivation another; withdrawing them makes
 * re-consent an ordinary grant through the ordinary surfaces.
 *
 * Retained: passive permissions the NEW manifest still declares — re-derived
 * from `requiredPermissionsForManifest`, so a permission the new version no
 * longer asks for is dropped too. Everything else is withdrawn, including a
 * permission the new version newly derives (a version that contributes a
 * `serverModule` where the old one did not cannot inherit a `plugin.server`
 * grant that predates it — it was never granted for this code).
 */
export async function rebindGrantsAfterContentChange(
  projectHomeDir: string,
  pluginName: string,
  manifest: ManifestPermissionDeclarations,
  artifact?: CapturedPluginPermissionArtifact,
): Promise<{ retained: string[]; withdrawn: string[] }> {
  let outcome: { retained: string[]; withdrawn: string[] } = {
    retained: [],
    withdrawn: [],
  };
  if (
    readPluginGrantRecord(projectHomeDir, pluginName).permissions.length === 0
  )
    return outcome;
  await mutatePluginGrants(
    projectHomeDir,
    pluginName,
    (grants) => {
      const before = toGrantRecord(grants[pluginName]);
      if (
        artifact &&
        (artifact.pluginId !== pluginName || !artifact.isCurrent())
      )
        throw new PluginContentUnavailableError(pluginName);
      if (before.permissions.length === 0) return grants;
      const contentDigest =
        artifact?.digest ??
        refreshPluginContentDigest(pluginsDirFor(projectHomeDir), pluginName);
      if (contentDigest === null)
        throw new PluginContentUnavailableError(pluginName);
      const declared = new Set(requiredPermissionsForManifest(manifest));
      const retained = before.permissions.filter(
        (permission) => declared.has(permission) && !needsConsent(permission),
      );
      const keep = new Set(retained);
      const withdrawn = before.permissions.filter(
        (permission) => !keep.has(permission),
      );
      // Re-read and derive under the existing mutation owner so a concurrent
      // revocation cannot be resurrected from an earlier snapshot.
      if (retained.length === 0 && !before.installAuthority)
        delete grants[pluginName];
      else
        grants[pluginName] = toStoredEntry({
          permissions: retained,
          contentDigest,
          ...(before.installAuthority
            ? { installAuthority: before.installAuthority }
            : {}),
        });
      outcome = { retained, withdrawn };
      return grants;
    },
    true,
  );
  return outcome;
}

type ManifestPermissionDeclarations = Pick<
  PluginManifest,
  | 'permissions'
  | 'providers'
  | 'serverModule'
  | 'operationalEventSubscriptions'
  | 'chatChannels'
  | 'automationTriggers'
  | 'standingAgentTemplates'
>;

export function requiredPermissionsForManifest(
  manifest: ManifestPermissionDeclarations,
): string[] {
  const permissions = new Set(manifest.permissions ?? []);
  if (manifest.providers?.length) {
    permissions.add('providers.register');
  }
  if (manifest.serverModule) {
    permissions.add('plugin.server');
  }
  if (manifest.operationalEventSubscriptions?.length) {
    permissions.add('events.subscribe');
    if (
      manifest.operationalEventSubscriptions.some(
        (subscription) => subscription.projection === 'envelope',
      )
    ) {
      permissions.add('events.read-payload');
    }
  }
  if (manifest.chatChannels?.length) permissions.add('chat.channels.register');
  if (manifest.automationTriggers?.length)
    permissions.add('automations.triggers.register');
  if (manifest.standingAgentTemplates?.length)
    permissions.add('standing-agents.templates.register');
  return [...permissions];
}

export function assertGrantablePermissions(
  manifest: ManifestPermissionDeclarations,
  requested: string[],
): void {
  const declared = new Set(requiredPermissionsForManifest(manifest));
  for (const permission of requested) {
    if (!declared.has(permission)) {
      throw new Error(`Permission '${permission}' is not declared by plugin`);
    }
  }
}

/**
 * Snapshot of ONE plugin's grants entry for install/uninstall rollback flows
 * (archive#1835 finding 2): `null` = no entry existed. Throws when the store is
 * unavailable — a rollback baseline must never be fabricated from a failed
 * read.
 */
export function snapshotPluginGrantEntry(
  projectHomeDir: string,
  pluginName: string,
): PluginGrantRecord | null {
  const grants = grantsStore(projectHomeDir).read();
  // The RECORD, digest included: a rollback that restored the permissions
  // but not the digest they were granted against would leave the entry
  // reading `unverified` forever, which is a state nobody chose.
  return Object.hasOwn(grants, pluginName) &&
    !permissionTombstone(grants[pluginName])
    ? toGrantRecord(grants[pluginName])
    : null;
}

/**
 * Withdraws specific permissions from a plugin (archive#3815).
 *
 * Granting was already trustworthy — a decision surface plugin code cannot
 * script, one-use nonces, target revalidation, an audit trail — but all of
 * that governed the MOMENT of grant, after which a grant was invisible and
 * permanent until uninstall. The strongest guarantees in the system were
 * protecting a door that could not afterwards be closed.
 *
 * Withdrawal is deliberately unceremonious: it only ever narrows what a
 * plugin may do, so making it easy is the safe direction. It writes through
 * the same per-plugin persistence queue `grantPermissions` uses, so a
 * concurrent grant and revoke cannot interleave into a half-written set.
 * Revoking something never granted is a no-op, not an error — the caller's
 * intent ("this plugin should not hold that") is already satisfied.
 */
export async function revokeGrants(
  projectHomeDir: string,
  pluginName: string,
  permissions: readonly string[],
): Promise<void> {
  const withdrawn = new Set(permissions);
  if (withdrawn.size === 0) return;
  await mutatePluginGrants(
    projectHomeDir,
    pluginName,
    (grants) => {
      const record = toGrantRecord(grants[pluginName]);
      const remaining = record.permissions.filter(
        (permission) => !withdrawn.has(permission),
      );
      // An empty remainder drops a permission-only key. Host-owned install
      // authority survives permission revocation until uninstall completes.
      if (remaining.length === 0 && !record.installAuthority)
        delete grants[pluginName];
      else
        grants[pluginName] = toStoredEntry({
          permissions: remaining,
          // Narrowing never re-binds: withdrawing a permission says nothing
          // about the bytes the surviving ones were granted against, so a
          // legacy entry stays `unverified` and a bound one keeps its digest.
          contentDigest: record.contentDigest,
          ...(record.installAuthority
            ? { installAuthority: record.installAuthority }
            : {}),
        });
      return grants;
    },
    true,
  );
}

/**
 * Final provider publication authority. Call inside the installed-content
 * lease, after module preparation. Grant writes (including revoke, rebind,
 * approval and rollback) use the same cross-process store lock, so none can
 * commit between this fresh grant read and provider publication.
 */
export async function withPluginProviderGrantPublication<T>(
  projectHomeDir: string,
  pluginName: string,
  publish: () => Promise<T>,
  artifact?: CapturedPluginPermissionArtifact,
): Promise<{ kind: 'applied'; value: T } | { kind: 'superseded' }> {
  return withPluginProviderGrantsPublication(
    projectHomeDir,
    [pluginName],
    async (granted) => {
      if (!granted.has(pluginName)) return { kind: 'superseded' };
      return { kind: 'applied', value: await publish() };
    },
    undefined,
    artifact ? new Map([[pluginName, artifact]]) : undefined,
  );
}

export type PluginProviderGrantSnapshot = string & {
  readonly __pluginProviderGrantSnapshot: unique symbol;
};

function providerGrantSnapshot(
  projectHomeDir: string,
  grants: GrantsFile,
): PluginProviderGrantSnapshot {
  return createHash('sha256')
    .update(
      JSON.stringify([
        projectHomeDir,
        Object.fromEntries(
          Object.entries(grants)
            .filter(([, entry]) => !permissionTombstone(entry))
            .map(([key, entry]) => [key, toStoredEntry(toGrantRecord(entry))]),
        ),
      ]),
    )
    .digest('hex') as PluginProviderGrantSnapshot;
}

/**
 * Resolve candidates synchronously under the grant read lease, never import
 * plugin code here. This captures state equivalence, not a monotonic revision
 * or proof that no intermediate grant ABA transition occurred.
 */
export async function withPluginProviderGrantSnapshot<T>(
  projectHomeDir: string,
  resolve: () => T,
): Promise<{ snapshot: PluginProviderGrantSnapshot; value: T }> {
  return grantsStore(projectHomeDir).withReadLease(async (grants) => ({
    snapshot: providerGrantSnapshot(projectHomeDir, grants),
    value: resolve(),
  }));
}

/** Same grant-store lease for an atomic multi-source reload publication. */
export async function withPluginProviderGrantsPublication<T>(
  projectHomeDir: string,
  pluginNames: readonly string[],
  publish: (granted: ReadonlySet<string>) => Promise<T>,
  expectedSnapshot?: PluginProviderGrantSnapshot,
  artifacts?: ReadonlyMap<string, CapturedPluginPermissionArtifact>,
): Promise<T> {
  return grantsStore(projectHomeDir).withReadLease(async (grants) => {
    if (
      expectedSnapshot !== undefined &&
      providerGrantSnapshot(projectHomeDir, grants) !== expectedSnapshot
    )
      throw new Error(
        'Plugin provider grant snapshot was superseded before publication.',
      );
    const granted = new Set<string>();
    for (const name of new Set(pluginNames)) {
      const artifact = artifacts?.get(name);
      const digest = artifacts
        ? artifact?.pluginId === name && artifact.isCurrent()
          ? artifact.digest
          : null
        : refreshPluginContentDigest(pluginsDirFor(projectHomeDir), name);
      if (
        digest !== null &&
        derivePluginGrantBinding(
          toGrantRecord(grants[name]),
          digest,
        ).granted.includes('providers.register')
      )
        granted.add(name);
    }
    return publish(granted);
  });
}

export async function revokeAllGrants(
  projectHomeDir: string,
  pluginName: string,
): Promise<void> {
  await mutatePluginGrants(
    projectHomeDir,
    pluginName,
    (grants) => {
      const record = toGrantRecord(grants[pluginName]);
      if (record.installAuthority) {
        grants[pluginName] = toStoredEntry({
          permissions: [],
          contentDigest: record.contentDigest,
          installAuthority: record.installAuthority,
        });
      } else {
        delete grants[pluginName];
      }
      return grants;
    },
    true,
  );
}

/**
 * Reads the only authority that may decide which dependency trees uninstall
 * can remove. The record is outside plugin-controlled bytes and was committed
 * by Station after the parent installation reached its final content digest.
 */
export function readPluginDependencyOwnership(
  projectHomeDir: string,
  pluginName: string,
): PluginDependencyOwnershipEntry[] {
  return (
    readPluginGrantRecord(projectHomeDir, pluginName).installAuthority
      ?.ownedDependencies ?? []
  ).map((dependency) => ({ ...dependency }));
}

/**
 * Replaces one plugin installation's dependency-deletion authority within the
 * existing locked host state. This is intentionally part of the established
 * per-plugin grant/lifecycle record rather than a parallel install ledger.
 */
export async function recordPluginDependencyOwnership(
  projectHomeDir: string,
  pluginName: string,
  ownedDependencies: readonly PluginDependencyOwnershipEntry[],
  artifact?: CapturedPluginPermissionArtifact,
): Promise<void> {
  if (ownedDependencies.length > 256) {
    throw new Error('Plugin dependency ownership exceeds the bounded limit');
  }
  const dependencyIds = new Set<string>();
  for (const dependency of ownedDependencies) {
    if (
      !isCanonicalPluginId(dependency.id) ||
      !/^sha256:[0-9a-f]{64}$/.test(dependency.contentDigest) ||
      (dependency.generation !== undefined &&
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(
          dependency.generation,
        ))
    ) {
      throw new Error('Plugin dependency ownership entry is malformed');
    }
    if (dependencyIds.has(dependency.id)) {
      throw new Error('Plugin dependency ownership contains duplicate ids');
    }
    dependencyIds.add(dependency.id);
  }
  await mutatePluginGrants(projectHomeDir, pluginName, (grants) => {
    if (artifact && (artifact.pluginId !== pluginName || !artifact.isCurrent()))
      throw new PluginContentUnavailableError(pluginName);
    const record = toGrantRecord(grants[pluginName]);
    if (ownedDependencies.length === 0) {
      if (record.permissions.length === 0) {
        delete grants[pluginName];
      } else {
        grants[pluginName] = toStoredEntry({
          permissions: record.permissions,
          contentDigest: record.contentDigest,
        });
      }
      return grants;
    }
    const installedDigest =
      artifact?.digest ??
      refreshPluginContentDigest(pluginsDirFor(projectHomeDir), pluginName);
    if (installedDigest === null) {
      throw new PluginContentUnavailableError(pluginName);
    }
    grants[pluginName] = toStoredEntry({
      permissions: record.permissions,
      contentDigest:
        record.permissions.length > 0 && record.contentDigest
          ? record.contentDigest
          : installedDigest,
      installAuthority: {
        version: 1,
        installedDigest,
        ownershipRevision: randomUUID(),
        ownedDependencies: ownedDependencies.map((dependency) => ({
          ...dependency,
        })),
      },
    });
    return grants;
  });
}

export interface PluginDependencyOwnershipHandoff {
  readonly recipientPlugin: string;
  rollback(): Promise<void>;
}

interface PluginDependencyOwnershipHandoffData {
  readonly sourcePlugin: string;
  readonly recipientPlugin: string;
  readonly dependency: PluginDependencyOwnershipEntry;
  readonly previousAuthority?: PluginInstallAuthorityRecord;
  readonly writtenRevision: string;
  rolledBack?: boolean;
}

class IneligibleOwnershipRecipient extends Error {}

/**
 * Stage durable custody before the creator record disappears. The source claim
 * remains until its enclosing publication transaction commits, so interruption
 * can duplicate custody but cannot erase the only deletion authority.
 */
export async function copyPluginDependencyOwnership(
  projectHomeDir: string,
  sourcePlugin: string,
  recipientPlugin: string,
  dependency: PluginDependencyOwnershipEntry,
  expectedRecipientDigest: string,
  artifacts?: {
    dependency?: CapturedPluginPermissionArtifact;
    recipient?: CapturedPluginPermissionArtifact;
  },
): Promise<
  | { kind: 'copied'; handoff: PluginDependencyOwnershipHandoff }
  | { kind: 'already-owned' }
  | { kind: 'ineligible' }
> {
  if (
    ![sourcePlugin, recipientPlugin, dependency.id].every(
      isCanonicalPluginId,
    ) ||
    new Set([sourcePlugin, recipientPlugin, dependency.id]).size !== 3
  ) {
    throw new Error('Invalid dependency ownership handoff identities');
  }
  const pluginsDir = pluginsDirFor(projectHomeDir);
  return withPluginContentLock(pluginsDir, dependency.id, () =>
    withPluginContentLock(pluginsDir, recipientPlugin, async () => {
      let handoff: PluginDependencyOwnershipHandoffData | undefined;
      try {
        await mutatePluginGrants(projectHomeDir, recipientPlugin, (grants) => {
          if (
            (artifacts?.dependency &&
              (artifacts.dependency.pluginId !== dependency.id ||
                !artifacts.dependency.isCurrent())) ||
            (artifacts?.recipient &&
              (artifacts.recipient.pluginId !== recipientPlugin ||
                !artifacts.recipient.isCurrent()))
          )
            throw new PluginContentUnavailableError(dependency.id);
          if (
            dependency.generation &&
            artifacts?.dependency?.generation !== dependency.generation
          )
            throw new PluginContentUnavailableError(dependency.id);
          const source = toGrantRecord(grants[sourcePlugin]);
          if (
            !source.installAuthority?.ownedDependencies.some(
              (entry) =>
                entry.id === dependency.id &&
                entry.contentDigest === dependency.contentDigest &&
                entry.generation === dependency.generation,
            )
          ) {
            throw new Error(
              'Dependency ownership handoff has no matching host-owned source claim',
            );
          }
          if (
            (artifacts?.dependency?.digest ??
              refreshPluginContentDigest(pluginsDir, dependency.id)) !==
            dependency.contentDigest
          ) {
            throw new Error('Dependency changed before ownership handoff');
          }
          const installedDigest =
            artifacts?.recipient?.digest ??
            refreshPluginContentDigest(pluginsDir, recipientPlugin);
          if (!installedDigest || installedDigest !== expectedRecipientDigest)
            throw new IneligibleOwnershipRecipient();
          // A managed child may itself be removed by its owner. Transfer only
          // to a surviving root, otherwise its deletion could discard custody.
          if (
            Object.values(grants).some((value) =>
              toGrantRecord(value).installAuthority?.ownedDependencies.some(
                (entry) =>
                  entry.id === recipientPlugin &&
                  entry.contentDigest === installedDigest &&
                  (!entry.generation ||
                    entry.generation === artifacts?.recipient?.generation),
              ),
            )
          ) {
            throw new IneligibleOwnershipRecipient();
          }
          const recipient = toGrantRecord(grants[recipientPlugin]);
          if (
            recipient.permissions.length > 0 &&
            recipient.contentDigest === null
          ) {
            // Adding custody must never turn legacy/unverified grants into
            // consent for the current bytes just to fit a bound host record.
            throw new IneligibleOwnershipRecipient();
          }
          const owned = recipient.installAuthority?.ownedDependencies ?? [];
          const existing = owned.find((entry) => entry.id === dependency.id);
          if (existing) {
            if (
              existing.contentDigest !== dependency.contentDigest ||
              existing.generation !== dependency.generation
            )
              throw new IneligibleOwnershipRecipient();
            return grants;
          }
          if (owned.length >= 256) throw new IneligibleOwnershipRecipient();
          const revision = randomUUID();
          handoff = {
            sourcePlugin,
            recipientPlugin,
            dependency: { ...dependency },
            ...(recipient.installAuthority
              ? {
                  previousAuthority: structuredClone(
                    recipient.installAuthority,
                  ),
                }
              : {}),
            writtenRevision: revision,
          };
          grants[recipientPlugin] = toStoredEntry({
            permissions: recipient.permissions,
            contentDigest: recipient.contentDigest ?? installedDigest,
            installAuthority: {
              version: 1,
              installedDigest,
              ownershipRevision: revision,
              ownedDependencies: [...owned, { ...dependency }],
            },
          });
          return grants;
        });
      } catch (error) {
        if (error instanceof IneligibleOwnershipRecipient)
          return { kind: 'ineligible' };
        throw error;
      }
      if (!handoff) return { kind: 'already-owned' };
      const ownedHandoff = handoff;
      return {
        kind: 'copied',
        handoff: Object.freeze({
          recipientPlugin,
          rollback: () =>
            rollbackPluginDependencyOwnershipHandoff(
              projectHomeDir,
              ownedHandoff,
            ),
        }),
      };
    }),
  );
}

/** Undo only this transaction's custody write, never a later handoff or grants. */
async function rollbackPluginDependencyOwnershipHandoff(
  projectHomeDir: string,
  handoff: PluginDependencyOwnershipHandoffData,
): Promise<void> {
  if (handoff.rolledBack) return;
  await withPluginContentLock(
    pluginsDirFor(projectHomeDir),
    handoff.recipientPlugin,
    async () => {
      await mutatePluginGrants(
        projectHomeDir,
        handoff.recipientPlugin,
        (grants) => {
          const source = toGrantRecord(grants[handoff.sourcePlugin]);
          if (
            !source.installAuthority?.ownedDependencies.some(
              (entry) =>
                entry.id === handoff.dependency.id &&
                entry.contentDigest === handoff.dependency.contentDigest &&
                entry.generation === handoff.dependency.generation,
            )
          ) {
            throw new Error(
              'Original dependency custody must be restored before undoing its handoff',
            );
          }
          const recipient = toGrantRecord(grants[handoff.recipientPlugin]);
          if (
            recipient.installAuthority?.ownershipRevision !==
            handoff.writtenRevision
          ) {
            throw new Error(
              'Dependency ownership changed after handoff; rollback refused',
            );
          }
          if (handoff.previousAuthority) {
            grants[handoff.recipientPlugin] = toStoredEntry({
              permissions: recipient.permissions,
              contentDigest: recipient.contentDigest,
              // Restore the exact prior revision so an earlier handoff in this
              // same transaction can unwind next. Any later committed transfer
              // has a fresh revision and fails the CAS above instead.
              installAuthority: structuredClone(handoff.previousAuthority),
            });
          } else if (recipient.permissions.length === 0) {
            delete grants[handoff.recipientPlugin];
          } else {
            grants[handoff.recipientPlugin] = toStoredEntry({
              permissions: recipient.permissions,
              contentDigest: recipient.contentDigest,
            });
          }
          return grants;
        },
      );
      handoff.rolledBack = true;
    },
  );
}

/** Drops the complete per-plugin host record only after uninstall succeeds. */
export async function removePluginHostRecord(
  projectHomeDir: string,
  pluginName: string,
): Promise<void> {
  await mutatePluginGrants(
    projectHomeDir,
    pluginName,
    (grants) => {
      delete grants[pluginName];
      return grants;
    },
    true,
  );
}

/**
 * Enforcement check for consent/write paths and permission gates: throws
 * {@link PluginGrantsUnavailableError} when the store cannot be read, so the
 * caller can surface "grants unavailable" instead of treating the failure as
 * "not granted" silently.
 */
export function hasGrantOrThrow(
  projectHomeDir: string,
  pluginName: string,
  permission: string,
): boolean {
  return getPluginGrants(projectHomeDir, pluginName).includes(permission);
}

/**
 * Short invocation admission, never a lease spanning provider settlement.
 * The callback must return a boxed Promise when it begins asynchronous work.
 * Use inside the installed-content lease and before Project/Agent locks.
 */
export async function withPluginPermissionInvocation<T>(
  projectHomeDir: string,
  pluginName: string,
  permission: string,
  invoke: () => Promise<T>,
  artifact?: CapturedPluginPermissionArtifact,
): Promise<T> {
  return grantsStore(projectHomeDir).withReadLease(async () => {
    if (
      !readPluginGrantState(
        projectHomeDir,
        pluginName,
        artifact,
      ).granted.includes(permission)
    ) {
      throw new Error('The required plugin permission is unavailable.');
    }
    return invoke();
  });
}

/**
 * Non-throwing enforcement predicate (e.g. the runtime plugin loader, where a
 * throw would abort provider loading for every plugin): when the store is
 * unavailable it DENIES, loudly — an error-level log naming the grants path —
 * and returns false. Never fails open.
 */
export function hasGrant(
  projectHomeDir: string,
  pluginName: string,
  permission: string,
  deniedLogger: Pick<Logger, 'error'> = logger,
  artifact?: CapturedPluginPermissionArtifact,
): boolean {
  try {
    return readPluginGrantState(
      projectHomeDir,
      pluginName,
      artifact,
    ).granted.includes(permission);
  } catch (error) {
    if (error instanceof PluginGrantsUnavailableError) {
      deniedLogger.error(
        'Plugin grants store unavailable; denying permission check',
        {
          path: error.storePath,
          plugin: pluginName,
          permission,
          error: error.message,
        },
      );
      return false;
    }
    throw error;
  }
}

// ── Install-time helpers ───────────────────────────────

export interface PermissionRequest {
  permission: string;
  tier: PermissionTier;
}

/**
 * Given a plugin's declared permissions, auto-grant passive ones
 * and return the list that needs user consent.
 *
 * Throws {@link PluginGrantsUnavailableError} when passive permissions need
 * to be granted but the store cannot be read, or
 * {@link PluginContentUnavailableError} when the installed tree cannot be
 * digested — installation must not proceed as if consent bookkeeping
 * succeeded.
 *
 * `withdrawn` is whatever the auto-grant took away, passed straight through
 * from {@link grantPermissions} rather than assumed empty (archive#4288,
 * delta review). A FIRST install can reach a non-empty value: a leftover
 * grants entry for a name that was uninstalled by hand, or whose uninstall
 * failed after the tree went, is `changed` against the freshly installed
 * tree, so auto-granting the new manifest's passive permissions drops
 * everything the old entry held.
 *
 * `consented` is what the operator approved BEFORE the install ran
 * (archive#4288) — the decision the installer already refused to proceed
 * without. Active-tier members of it are recorded here, bound to the tree
 * that just landed, rather than left for a second round trip after the
 * mutation. Trusted-tier members are NOT: a same-origin click cannot
 * authorize the trusted tier by design, so they stay in `pendingConsent` for
 * the distinct-origin host review, which revalidates against the installed
 * tree.
 *
 * `autoGranted` keeps meaning "granted without asking anyone" and
 * `consentGranted` means "granted because the operator said so". Folding the
 * second into the first would make the name a lie on a permission surface,
 * which is the one place a reader has to be able to trust a word.
 */
export async function processInstallPermissions(
  projectHomeDir: string,
  pluginName: string,
  declaredPermissions: string[],
  options?: {
    consented?: readonly string[];
    artifact?: CapturedPluginPermissionArtifact;
  },
): Promise<{
  autoGranted: string[];
  consentGranted: string[];
  pendingConsent: PermissionRequest[];
  withdrawn: string[];
}> {
  const consented = new Set(options?.consented ?? []);
  const autoGranted: string[] = [];
  const consentGranted: string[] = [];
  const pendingConsent: PermissionRequest[] = [];

  for (const perm of declaredPermissions) {
    if (!needsConsent(perm)) {
      autoGranted.push(perm);
    } else if (getPermissionTier(perm) !== 'trusted' && consented.has(perm)) {
      consentGranted.push(perm);
    } else {
      pendingConsent.push({ permission: perm, tier: getPermissionTier(perm) });
    }
  }

  // One write, not two: passive and operator-approved permissions land in the
  // same locked mutate against the same freshly refreshed digest, so there is
  // no window where a plugin holds half of what it was granted.
  const granting = [...autoGranted, ...consentGranted];
  const withdrawn =
    granting.length > 0
      ? (
          await grantPermissions(
            projectHomeDir,
            pluginName,
            granting,
            options?.artifact,
          )
        ).withdrawn
      : [];

  return { autoGranted, consentGranted, pendingConsent, withdrawn };
}
