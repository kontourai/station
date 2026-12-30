/**
 * K2 seam types — Knowledge Kit store layer (ADR-0009 Layer 1).
 *
 * Transcribed from `docs/design/knowledge-foundation.md`'s K2 section, which is itself
 * normative against the Knowledge Kit's published store contract
 * (`kits/knowledge/docs/store-contract.md` §1/§4/§6/§7/§8/§8.1, plus Addendum A.6
 * `supersede` and Addendum B.5 `retire`). Field names and method signatures here are
 * the shared vocabulary both `kit-default-store` and (Wave 2) `kit-obsidian-store`
 * adapters implement — do not rename fields to something not present in that contract.
 *
 * Station never parses or writes the Kit's on-disk format via a Kit-internal import
 * (ADR-0001): adapters implement the *published file format*, not Kit module internals.
 */

// ── Root registry ───────────────────────────────────────────────────────────

/** Scope tier of a store root. Org tier is deferred (ADR-0009) — not in the union on purpose. */
export type KnowledgeRootScope =
  | { kind: 'personal' } // a scope tag; the registry can contain multiple personal roots
  | { kind: 'project'; projectSlug: string }; // one or more per project

/** A live, read-only directory of plain notes, separate from either Kit format. */
export const MARKDOWN_FOLDER_ADAPTER_ID = 'markdown-folder';

/** Local text snapshots. These sources do not register a remote connection. */
export const KNOWLEDGE_SNAPSHOTS = [
  {
    id: 'github',
    label: 'GitHub issue',
    reference: 'OWNER/REPO/123',
    settings: 'GITHUB_TOKEN for private issues',
  },
  {
    id: 'notion',
    label: 'Notion page',
    reference: 'PAGE_ID',
    settings: 'NOTION_TOKEN',
  },
  {
    id: 'drive',
    label: 'Google Doc',
    reference: 'DOCUMENT_ID',
    settings: 'GOOGLE_DRIVE_TOKEN',
  },
  {
    id: 'confluence',
    label: 'Confluence Cloud page',
    reference: 'CLOUD_ID/PAGE_ID',
    settings: 'CONFLUENCE_TOKEN',
  },
  {
    id: 'linear',
    label: 'Linear issue',
    reference: 'TEAM-123',
    settings: 'LINEAR_API_KEY',
  },
  {
    id: 'qdrant',
    label: 'Qdrant point',
    reference: 'COLLECTION/POINT_ID',
    settings: 'STATION_SNAPSHOT_QDRANT_URL and optional QDRANT_API_KEY',
  },
  {
    id: 'mcp',
    label: 'MCP text resource',
    reference: 'notes://RESOURCE_ID',
    settings:
      'STATION_SNAPSHOT_MCP_URL and optional STATION_SNAPSHOT_MCP_TOKEN',
  },
  {
    id: 'json',
    label: 'JSON file',
    reference: 'note.json',
    settings: 'A file with title and text fields',
  },
] as const;

export interface KnowledgeStoreRoot {
  id: string; // stable id, e.g. 'root:personal', 'root:project-<slug>[:<name>]'
  scope: KnowledgeRootScope;
  /** Durable Project identity; absent on legacy registrations, never inferred from slug for member access. */
  projectId?: string;
  /** Absent preserves the existing root policy. Private roots require their recorded author. */
  readPolicy?: { kind: 'author-private'; ownerId: string };
  /** Server-issued generation for a registration created or explicitly attached by the provider. */
  registrationId?: string;
  /** Opaque physical directory identity pinned by Station for read-only Markdown folders. */
  folderIdentity?: string;
  adapterId: string; // which registered adapter serves this root
  storeRoot: string; // absolute path handed to the adapter constructor — the Kit's
  // real published axis (store-contract.md §8: `{ storeRoot: string }`)
  displayName: string;
  createdAt: string; // ISO-8601
}

/** Read projection. Only the Station operator receives the registered host path. */
export type KnowledgeStoreRootView = Omit<KnowledgeStoreRoot, 'storeRoot'> & {
  storeRoot?: string;
};

export interface KnowledgeSourceCapabilities {
  canManageSources: boolean;
  canAttachLegacy: boolean;
  canCheckHostPaths: boolean;
}

/** A name match never establishes ownership after Project rename or replacement. */
export function isProjectKnowledgeRoot(
  root: Pick<KnowledgeStoreRoot, 'scope' | 'projectId' | 'readPolicy'>,
  projectId: string | undefined,
): boolean {
  return (
    root.scope.kind === 'project' &&
    root.readPolicy === undefined &&
    Boolean(projectId) &&
    root.projectId === projectId
  );
}

// ── Record envelope (store-contract.md §1, §4, Addendum A.2/A.3, B.1) ──────

export type KitRecordType =
  | 'raw'
  | 'compiled'
  | 'concept'
  | 'snapshot'
  | 'person';

/** Lifecycle status (Addendum B.1). Records without a `status` are treated as `active`. */
export type KitRecordStatus = 'active' | 'implemented' | 'retired';

/** A directed link from a source record to a target record (store-contract.md §2.1). */
export interface KitLink {
  target_id: string;
  kind: string;
  label?: string;
}

/**
 * An inbound (reverse) edge as returned by `getLinks(id).reverse` and persisted in
 * `graph-index.json`'s `reverse` map (store-contract.md §5.1: `{ source_id, kind }`,
 * with no `label` — the label lives only on the *forward* entry). Deliberately
 * distinct from `KitLink`: a reverse entry names the *source* that points at the
 * queried record, not a `target_id` — the design doc's simplified K2 excerpt
 * collapses this to `KitLink[]`, but §5.1's schema and the Kit's own reference
 * adapter both return `source_id`-shaped objects (no `label`) for `reverse`, which
 * this type follows precisely (see s200-knowledge-store plan notes for the record).
 */
export interface KitReverseLink {
  source_id: string;
  kind: string;
}

/** Immutable creation provenance (store-contract.md §4.1). */
export interface KitProvenance {
  source_ids?: string[];
  agent: string;
  session_id?: string;
  note?: string;
}

/** One append-only mutation log entry (store-contract.md §4.2). */
export interface KitMutationLogEntry {
  op: string;
  at: string; // ISO-8601
  agent: string;
  note?: string;
  evidence?: Record<string, unknown>;
  // supersede/retire log entries carry additional op-specific top-level fields
  // (e.g. `rationale`, `new_id`, `targetStatus`) alongside `evidence`.
  [key: string]: unknown;
}

/** The common record envelope (store-contract.md §1.1) as returned by `get`/list ops. */
export interface KitRecord {
  id: string;
  type: KitRecordType;
  title: string;
  body: string;
  category: string;
  tags?: string[];
  aliases?: string[]; // Addendum H — human-readable, category-scoped slug aliases
  links?: KitLink[];
  provenance: KitProvenance;
  created_at: string; // ISO-8601
  updated_at: string; // ISO-8601
  expires_at?: string; // ISO-8601 (Addendum J — optional record-carried expiry)
  ttl_seconds?: number; // Addendum J — relative expiry in seconds from created_at
  status?: KitRecordStatus;
  mutation_log?: KitMutationLogEntry[];
}

// ── Mutation input/evidence types (store-contract.md §6, A.5, B.4) ─────────

export interface CreateInput {
  /** Optional new identity. Create refuses an existing record, including a retired one; it is not an upsert. */
  id?: string; // adapter generates when omitted
  type: KitRecordType;
  title: string;
  body: string;
  category: string;
  tags?: string[];
  aliases?: string[];
  links?: KitLink[];
  provenance: KitProvenance;
  expires_at?: string;
  ttl_seconds?: number;
}

export interface UpdateFields {
  title?: string;
  body?: string;
  category?: string;
  tags?: string[];
  links?: KitLink[];
  aliases?: string[]; // append-only union with existing aliases (Addendum H.4)
  /** `null`/`""` clears the field (Addendum J.2). */
  expires_at?: string | null;
  ttl_seconds?: number | null;
}

export interface UpdateEvidence {
  agent: string;
  note?: string;
}

export interface LinkEvidence {
  agent: string;
  note?: string;
}

export interface ProposeEvidence {
  agent: string;
  proposal: string;
}

export interface ApplyEvidence {
  agent: string;
  new_body: string;
  rationale: string;
}

export interface RejectEvidence {
  agent: string;
  reason: string;
}

/** Addendum A.6 — `supersede` evidence. */
export interface SupersedeEvidence {
  agent: string;
  rationale: string;
  note?: string;
}

/** Addendum B.5 — `retire` evidence. `implementedByRef` required iff targetStatus === 'implemented'. */
export interface RetireEvidence {
  agent: string;
  rationale: string;
  implementedByRef?: string;
  supersededByRef?: string;
  note?: string;
}

// ── Error contract (store-contract.md §8.1) ────────────────────────────────

export type KnowledgeStoreErrorCode =
  | 'MISSING_EVIDENCE'
  | 'NOT_FOUND'
  | 'AMBIGUOUS_ID'
  | 'SLUG_CONFLICT'
  /**
   * station#1879: a Station extension BEYOND store-contract §8.1 — the published
   * Kit contract has no notion of a non-writing adapter, so this code is not part
   * of the upstream error vocabulary. Thrown by adapters that implement
   * `KnowledgeStoreAdapter` over a derived, read-only projection (e.g. Station's
   * conversation-history root) from every one of the eight mutation verbs
   * (`create`/`update`/`link`/`propose`/`apply`/`reject`/`supersede`/`retire`).
   * A conformant, non-Station reader of the same contract will not encounter this
   * code, because a non-Station adapter never returns it.
   */
  | 'READ_ONLY';

export interface KnowledgeStoreError extends Error {
  code: KnowledgeStoreErrorCode;
  /** Populated on AMBIGUOUS_ID — the colliding full ids (Addendum H.3). */
  matches?: string[];
}

// ── Adapter contract (store-contract.md §8 + Addendum A.6/B.5, Addendum H) ─

/**
 * The Kit's adapter contract, §8 verbatim (+ A.6 supersede, B.5 retire).
 * Station TYPES this seam but the implementations are Station-owned adapters
 * (`kit-default-store`, `kit-obsidian-store`) that read/write the Kit's published
 * on-disk file format directly — never a deep/internal import of the Kit package
 * (ADR-0001; the Kit's own `exports` map does not expose these modules for import).
 */
export interface KnowledgeStoreAdapter {
  /** False for live-only sources whose content must stay out of derived indexes. */
  readonly supportsIndexing?: boolean;
  create(record: CreateInput): Promise<string>;
  update(
    id: string,
    fields: UpdateFields,
    evidence: UpdateEvidence,
  ): Promise<void>;
  link(
    sourceId: string,
    links: KitLink[],
    evidence: LinkEvidence,
  ): Promise<void>;
  propose(
    conceptId: string,
    proposerId: string,
    evidence: ProposeEvidence,
  ): Promise<void>;
  apply(
    conceptId: string,
    proposerId: string,
    evidence: ApplyEvidence,
  ): Promise<void>;
  reject(
    conceptId: string,
    proposerId: string,
    evidence: RejectEvidence,
  ): Promise<void>;
  supersede(
    newId: string,
    supersededIds: string[],
    evidence: SupersedeEvidence,
  ): Promise<void>; // A.6
  retire(
    id: string,
    targetStatus: 'implemented' | 'retired',
    evidence: RetireEvidence,
  ): Promise<void>; // B.5
  /** Addendum H: idOrHandle may be a full id, a slug alias, or an unambiguous ≥8-char id prefix. */
  get(idOrHandle: string): Promise<KitRecord | null>;
  getLinks(
    idOrHandle: string,
  ): Promise<{ forward: KitLink[]; reverse: KitReverseLink[] }>;
  /** Optional bounded read for direct recall. Includes retired records so
   * the caller can apply one freshness policy across the entire batch.
   * File stores may reserve a slot for a matching ID they already list. */
  readRecordBatch?(
    limit: number,
    signal?: AbortSignal,
    preferredId?: string,
  ): Promise<{
    records: KitRecord[];
    examined: number;
    /** At least one file or subtree could not be read. */
    incomplete?: boolean;
    hasMore: boolean;
  }>;
  // B.5 also adds `includeRetired?: boolean` to both list methods' options (default: excludes retired).
  listByCategory(
    category: string,
    options?: { prefix?: boolean; includeRetired?: boolean },
  ): Promise<KitRecord[]>;
  listByType(
    type: KitRecordType,
    options?: { includeRetired?: boolean },
  ): Promise<KitRecord[]>;
}

export interface KnowledgeRootValidation {
  ok: boolean;
  reason?: string;
  /** Compare on registration to refuse a substituted directory. */
  folderIdentity?: string;
}

/** Adapter registration — additive, mirroring `registerConnectionFactory`. */
export interface KnowledgeAdapterDescriptor {
  id: string; // 'kit-default-store' | 'kit-obsidian-store' | plugin-contributed
  displayName: string;
  create(options: {
    storeRoot: string;
    folderIdentity?: string;
  }): Promise<KnowledgeStoreAdapter>;
  /** Refuse a registration whose metadata is not valid for this adapter. */
  validateRegistration?(root: KnowledgeStoreRoot): void;
  /** e.g. the Obsidian adapter validating an existing vault; optional. */
  validateRoot?(storeRoot: string): Promise<KnowledgeRootValidation>;
}

/** The K2 seam Station's services and routes consume. */
export interface KnowledgeStoreProvider {
  // Root registry
  listRoots(): Promise<KnowledgeStoreRoot[]>;
  getRoot(rootId: string): Promise<KnowledgeStoreRoot | null>;
  createRoot(
    input: Omit<KnowledgeStoreRoot, 'id' | 'createdAt' | 'registrationId'>,
  ): Promise<KnowledgeStoreRoot>;
  attachRootToProject?(
    expected: KnowledgeStoreRoot,
    projectSlug: string,
    projectId: string,
  ): Promise<KnowledgeStoreRoot>;
  removeRoot(rootId: string, expected?: KnowledgeStoreRoot): Promise<void>; // deregisters only — NEVER deletes store files

  /** Hold the exact registry registration across a bounded adapter operation. */
  readonly withRootRevision?: <T>(
    expected: KnowledgeStoreRoot,
    operation: (adapter: KnowledgeStoreAdapter) => Promise<T>,
  ) => Promise<T>;

  // Adapter registry (additive provider pattern; plugins may contribute)
  registerAdapter(descriptor: KnowledgeAdapterDescriptor): void;
  listAdapters(): KnowledgeAdapterDescriptor[];

  /**
   * K4 onboarding hook (additive): validates a candidate `storeRoot` against a
   * REGISTERED adapter's own `validateRoot` hook (e.g. the Obsidian adapter
   * checking for a real vault) BEFORE a root is created — never rewrites the
   * adapter's own `reason` string (dishonest-validation stop-short risk).
   * An adapter with no `validateRoot` hook (e.g. `kit-default-store`, which is
   * always safe to create fresh) is trivially `{ ok: true }`. An unknown
   * `adapterId` is `{ ok: false, reason }`, never a throw — callers always get
   * the same `{ ok, reason? }` shape regardless of why validation failed.
   */
  validateRootForAdapter(
    adapterId: string,
    storeRoot: string,
  ): Promise<KnowledgeRootValidation>;

  // Record access — thin delegation to the root's adapter instance
  adapterFor(rootId: string): Promise<KnowledgeStoreAdapter>;

  // Change signal for the derived index (K3 subscribes; see rebuild contract)
  onRecordsChanged(
    listener: (event: { rootId: string; recordIds: string[] }) => void,
  ): () => void;
}

export const KNOWLEDGE_DOCUMENT_MAX_BYTES = 262144;
export const KNOWLEDGE_DOCUMENT_BATCH_MAX_BYTES = 1048576;
export const KNOWLEDGE_DOCUMENT_BATCH_MAX_FILES = 8;
export interface KnowledgeDocumentImportInput {
  requestId: string;
  expectedRoot: KnowledgeStoreRoot;
  documents: { filename: string; contentBase64: string }[];
  retryUncertain?: boolean;
}
export interface KnowledgeDocumentImportReceipt {
  requestId: string;
  rootId: string;
  registrationId: string;
  phase: 'pending' | 'imported' | 'partial' | 'uncertain' | 'unavailable';
  documents: {
    filename: string;
    bytes: number;
    sha256: string;
    recordId: string;
    phase: 'pending' | 'imported' | 'uncertain' | 'unavailable';
    originalAvailable: boolean;
  }[];
}
