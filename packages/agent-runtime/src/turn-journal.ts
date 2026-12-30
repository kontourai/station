import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { OwnerIdentity, OwnerLiveness } from '@kontourai/monument';
import type {
  AtomicCommand,
  AtomicParticipant,
  AtomicPort,
} from '@kontourai/monument/testing';
import { z } from 'zod';
import {
  canonical,
  fence,
  hash,
  owner,
  RuntimeError,
  runKey,
  text,
} from './encoding.js';
import {
  type ApprovalCommand,
  type ApprovalResult,
  approvalCommands,
  approvalsDefinition,
  decideAgentApproval,
  readAgentApproval,
  validateAgentApprovals,
} from './turn-approvals.js';
import {
  binaryBodyChunkDefinition,
  bodyChunkDefinitions,
  bodyDefinitions,
  bodyNodeDefinitions,
  migrateBinaryAgentText,
  readAgentBody,
  readAgentBodyChunk,
  readAgentBodyNode,
  repackAgentBodies,
} from './turn-bodies.js';
import {
  changeDefinitions,
  compactAgentChanges,
  compactChangeDefinitions,
  retainedChangeDelete,
} from './turn-changes.js';
import { agentCheckpoint } from './turn-checkpoint.js';
import {
  agentEffectHeader,
  copyAgentEffect,
  decideAgentEffect,
  type EffectCommand,
  type EffectResult,
  effectCommands,
  effectIndexDefinition,
  effectsDefinition,
  migrateAgentEffectBatches,
  migrateAgentEffects,
  migrateAgentEffectTails,
  takeOverAgentEffects,
  unfinishedAgentEffects,
  validateAgentEffects,
} from './turn-effects.js';
import {
  type FrameBatchCommand,
  type FrameBatchResult,
  type FrameCommand,
  type FrameResult,
  frameBatchCommand,
  frameBlockDefinitions,
  frameCommand,
  framesDefinition,
  migrateAgentFrameBlocks,
  projectAgentFrame,
  projectAgentFrames,
  readAgentFrame,
  readAgentFrameBatch,
  readAgentFrames,
} from './turn-projection.js';
import {
  indexedBodyGuards,
  installAgentReferences,
  referenceDefinitions,
  seedAgentReferences,
  withAgentReferences,
} from './turn-references.js';
import {
  compactAgentBodies,
  incrementalRetentionDefinitions,
  retainAgentTurns,
  retainedBodyDefinitions,
  retentionDefinitions,
} from './turn-retention.js';
import { agentStatement } from './turn-statements.js';
import {
  acceptAgentValidation,
  invalidateAgentValidation,
  synchronizeAgentValidation,
} from './turn-validation.js';
import type { Fence, RunKey } from './types.js';

export interface AgentTurnSpec {
  readonly key: RunKey;
  /** Immutable host input, without credentials or process-local capabilities. */
  readonly input: string;
  readonly implementation: string;
  readonly affinityConversationId?: string;
}
const spec = z
  .object({
    key: runKey,
    input: text.max(32 * 1024 * 1024),
    implementation: text,
    affinityConversationId: text.optional(),
  })
  .strict();
const turnSchema = z
  .object({
    version: z.literal(1),
    spec,
    inputDigest: text,
    retired: z.boolean().optional(),
    outputLimited: z.boolean().optional(),
    fence,
    state: z.enum(['running', 'completed', 'cancelled', 'blocked']),
    cancelRequested: z.boolean().optional(),
    cancelRequestedAt: z.number().int().positive().safe().optional(),
  })
  .strict();
export type AgentTurnRecord = z.infer<typeof turnSchema>;
export type AgentJournalResult =
  | ApprovalResult
  | EffectResult
  | FrameResult
  | FrameBatchResult
  | {
      readonly kind: 'owned';
      readonly frameCapacity?: true;
      readonly turn: AgentTurnRecord;
      readonly providerSessionId: string;
      readonly settledAt: number | null;
    }
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'refused';
      readonly reason:
        | 'busy'
        | 'stale'
        | 'unknown-owner'
        | 'conflict'
        | 'settled';
    };
function copyAgentAnswer(answer: AgentJournalResult): AgentJournalResult {
  if (answer.kind === 'effect')
    return { ...answer, effect: copyAgentEffect(answer.effect) };
  if (answer.kind === 'owned')
    return {
      ...answer,
      turn: {
        ...answer.turn,
        spec: { ...answer.turn.spec, key: { ...answer.turn.spec.key } },
        fence: { ...answer.turn.fence, owner: { ...answer.turn.fence.owner } },
      },
    };
  if (answer.kind === 'approval')
    return { ...answer, approval: { ...answer.approval } };
  if (answer.kind === 'frame') return { ...answer, frame: { ...answer.frame } };
  return { ...answer };
}
type Owned = { readonly key: RunKey; readonly expected: Fence };
type StepCommand =
  | EffectCommand
  | ApprovalCommand
  | FrameCommand
  | FrameBatchCommand;
type EffectProtocol = {
  [K in StepCommand['type']]: {
    command: Extract<StepCommand, { type: K }>;
    result: AgentJournalResult;
  };
};
export type AgentJournalProtocol = EffectProtocol & {
  requestCancel: {
    command: {
      readonly type: 'requestCancel';
      readonly key: RunKey;
      readonly inputDigest: string;
    };
    result: AgentJournalResult;
  };
  open: {
    command: {
      readonly type: 'open';
      readonly spec: AgentTurnSpec;
      readonly owner: OwnerIdentity;
    };
    result: AgentJournalResult;
  };
  read: {
    command: { readonly type: 'read'; readonly key: RunKey };
    result: AgentJournalResult;
  };
  claim: {
    command: Owned & { readonly type: 'claim'; readonly owner: OwnerIdentity };
    result: AgentJournalResult;
  };
  settle: {
    command: Owned & {
      readonly type: 'settle';
      readonly state: 'completed' | 'cancelled' | 'blocked';
    };
    result: AgentJournalResult;
  };
};
export type AgentJournalContext = {
  readonly liveness: OwnerLiveness;
  readonly now?: () => number;
};
export type AgentJournal = AtomicPort<
  AgentJournalProtocol,
  AgentJournalContext
>;
export type AgentJournalParticipant = AtomicParticipant<
  AgentJournalProtocol,
  DatabaseSync
>;
const ownedFields = { key: runKey, expected: fence };
const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('requestCancel'),
      key: runKey,
      inputDigest: text,
    })
    .strict(),
  ...effectCommands,
  ...approvalCommands,
  frameCommand,
  frameBatchCommand,
  z.object({ type: z.literal('open'), spec, owner }).strict(),
  z.object({ type: z.literal('read'), key: runKey }).strict(),
  z.object({ type: z.literal('claim'), ...ownedFields, owner }).strict(),
  z
    .object({
      type: z.literal('settle'),
      ...ownedFields,
      state: z.enum(['completed', 'cancelled', 'blocked']),
    })
    .strict(),
]);
const unresolved =
  "active=1 OR CASE WHEN json_valid(record)=0 THEN 1 WHEN json_extract(record,'$.state') NOT IN ('completed','cancelled','blocked') THEN 1 WHEN json_type(record,'$.state') IS NOT 'text' THEN 1 ELSE 0 END=1";
const affinityDefinition =
  'CREATE TABLE agent_steps_affinity(scope TEXT NOT NULL, conversation TEXT NOT NULL, provider_session_id TEXT NOT NULL UNIQUE, PRIMARY KEY(scope,conversation)) STRICT';
const unresolvedDefinition = `CREATE INDEX agent_steps_unresolved ON agent_steps_turns(id) WHERE ${unresolved}`;
const terminalDefinition =
  "CREATE TABLE agent_steps_terminal(turn_id TEXT PRIMARY KEY REFERENCES agent_steps_turns(id), state TEXT NOT NULL CHECK(state IN ('completed','cancelled','blocked')), settled_at INTEGER NOT NULL CHECK(settled_at>0)) STRICT";
const definitions = [
  "CREATE TABLE agent_steps_meta(id INTEGER PRIMARY KEY CHECK(id=1), writer_format TEXT NOT NULL CHECK(writer_format='agent-steps/6')) STRICT",
  'CREATE TABLE agent_steps_turns(id TEXT PRIMARY KEY, scope TEXT NOT NULL, conversation TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), record TEXT NOT NULL) STRICT',
  'CREATE UNIQUE INDEX agent_steps_active_conversation ON agent_steps_turns(scope,conversation) WHERE active=1',
  effectsDefinition,
  approvalsDefinition,
  affinityDefinition,
  unresolvedDefinition,
  "CREATE TRIGGER agent_steps_affinity_no_update BEFORE UPDATE ON agent_steps_affinity BEGIN SELECT RAISE(ABORT,'immutable provider session'); END",
  "CREATE TRIGGER agent_steps_affinity_no_delete BEFORE DELETE ON agent_steps_affinity BEGIN SELECT RAISE(ABORT,'immutable provider session'); END",
  terminalDefinition,
  framesDefinition,
] as const;
const writer7Definitions = [
  definitions[0].replaceAll('agent-steps/6', 'agent-steps/7'),
  ...definitions.slice(1),
  ...bodyDefinitions,
  effectIndexDefinition,
];
const writer8Definitions = [
  writer7Definitions[0]!.replaceAll('agent-steps/7', 'agent-steps/8'),
  ...writer7Definitions.slice(1),
  ...changeDefinitions,
];
const writer9Definitions = [
  writer8Definitions[0]!.replaceAll('agent-steps/8', 'agent-steps/9'),
  ...writer8Definitions.slice(1),
];
const writer10Definitions = [
  writer9Definitions[0]!.replaceAll('agent-steps/9', 'agent-steps/10'),
  ...writer9Definitions
    .slice(1)
    .filter((sql) => !new Set<string>(changeDefinitions).has(sql)),
  ...compactChangeDefinitions,
  ...bodyChunkDefinitions,
];
const writer11Definitions = [
  writer10Definitions[0]!.replaceAll('agent-steps/10', 'agent-steps/11'),
  ...writer10Definitions
    .slice(1)
    .filter(
      (sql) =>
        sql !== framesDefinition &&
        !sql.startsWith('CREATE INDEX agent_steps_changes_turn'),
    )
    .map((sql) =>
      sql.startsWith('CREATE TRIGGER agent_steps_bodies_no_delete')
        ? retainedBodyDefinitions[0]!
        : sql.startsWith('CREATE TRIGGER agent_steps_body_chunks_no_delete')
          ? retainedBodyDefinitions[1]!
          : sql.startsWith('CREATE TRIGGER agent_steps_changes_no_delete')
            ? retainedChangeDelete
            : sql,
    ),
  ...frameBlockDefinitions,
  ...bodyNodeDefinitions,
  ...retentionDefinitions,
];
const currentDefinitions = [
  writer11Definitions[0]!.replaceAll('agent-steps/11', 'agent-steps/12'),
  ...writer11Definitions.slice(1).map((sql) => {
    if (sql === bodyChunkDefinitions[0]) return binaryBodyChunkDefinition;
    if (sql.startsWith('CREATE TRIGGER agent_steps_bodies_no_delete'))
      return indexedBodyGuards[0]!;
    if (sql.startsWith('CREATE TRIGGER agent_steps_body_chunks_no_delete'))
      return indexedBodyGuards[1]!;
    if (sql.startsWith('CREATE TRIGGER agent_steps_body_nodes_no_delete'))
      return indexedBodyGuards[2]!;
    return sql;
  }),
  ...referenceDefinitions,
  ...incrementalRetentionDefinitions,
];
const idOf = (key: RunKey) => canonical(key);
const affinityKey = (spec: AgentTurnSpec): RunKey => ({
  ...spec.key,
  conversationId: spec.affinityConversationId ?? spec.key.conversationId,
});
function validateRow(row: Record<string, unknown>): AgentTurnRecord {
  const turn = turnSchema.parse(JSON.parse(String(row.record)));
  if (
    row.id !== idOf(turn.spec.key) ||
    row.scope !== turn.spec.key.scopeId ||
    row.conversation !== turn.spec.key.conversationId ||
    row.active !== Number(turn.state === 'running') ||
    (turn.retired
      ? turn.state === 'running' || turn.spec.input !== '[expired]'
      : turn.inputDigest !== hash(turn.spec.input)) ||
    (turn.outputLimited === true &&
      !['blocked', 'cancelled'].includes(turn.state)) ||
    (turn.cancelRequested === true) !== (turn.cancelRequestedAt !== undefined)
  )
    throw new Error('DURABLE_AGENT_JOURNAL_DAMAGED');
  return turn;
}

const validatedSchemas = new WeakMap<DatabaseSync, string>();

function validateAgentJournalSchema(
  database: DatabaseSync,
  inTransaction = false,
) {
  if (
    agentStatement(database, 'PRAGMA journal_mode').get()?.journal_mode !==
      'wal' ||
    agentStatement(database, 'PRAGMA synchronous').get()?.synchronous !== 2 ||
    agentStatement(database, 'PRAGMA foreign_keys').get()?.foreign_keys !== 1 ||
    (database.isTransaction && !inTransaction)
  )
    throw new Error('DURABLE_AGENT_STORAGE_POLICY');
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format !== 'agent-steps/12'
  )
    throw new Error('DURABLE_AGENT_WRITER_UNSUPPORTED');
  const schema = JSON.stringify([
    agentStatement(database, 'PRAGMA main.schema_version').get()
      ?.schema_version,
    agentStatement(database, 'PRAGMA temp.schema_version').get()
      ?.schema_version,
  ]);
  if (validatedSchemas.get(database) === schema) return;
  const rows = agentStatement(
    database,
    "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
  ).all();
  if (
    canonical(rows.map((r) => r.sql).sort()) !==
      canonical([...currentDefinitions].sort()) ||
    agentStatement(
      database,
      "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
    ).get() ||
    agentStatement(
      database,
      'SELECT count(*) AS n FROM main.agent_steps_meta',
    ).get()?.n !== 1 ||
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format !== 'agent-steps/12'
  )
    throw new Error('DURABLE_AGENT_WRITER_UNSUPPORTED');
  validatedSchemas.set(database, schema);
}

function readAffinity(
  database: DatabaseSync,
  key: Pick<RunKey, 'scopeId' | 'conversationId'>,
) {
  const id = agentStatement(
    database,
    'SELECT provider_session_id FROM agent_steps_affinity WHERE scope=? AND conversation=?',
  ).get(key.scopeId, key.conversationId)?.provider_session_id;
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
  )
    throw new Error('DURABLE_AGENT_AFFINITY_DAMAGED');
  return id;
}

function settledAt(
  database: DatabaseSync,
  turn: AgentTurnRecord,
): number | null {
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/12'
  ) {
    const expired =
      agentStatement(
        database,
        'SELECT 1 FROM agent_steps_retained WHERE turn_id=?',
      ).get(idOf(turn.spec.key)) !== undefined;
    if (expired !== (turn.retired === true))
      throw new Error('DURABLE_AGENT_RETENTION_DAMAGED');
  }
  const row = agentStatement(
    database,
    'SELECT state,settled_at FROM agent_steps_terminal WHERE turn_id=?',
  ).get(idOf(turn.spec.key));
  if (turn.state === 'running') {
    if (row) throw new Error('DURABLE_AGENT_TERMINAL_DAMAGED');
    return null;
  }
  if (
    !row ||
    row.state !== turn.state ||
    typeof row.settled_at !== 'number' ||
    !Number.isSafeInteger(row.settled_at) ||
    row.settled_at < 1
  )
    throw new Error('DURABLE_AGENT_TERMINAL_DAMAGED');
  return row.settled_at;
}

function readSnapshot<T>(
  database: DatabaseSync,
  read: (changed: boolean) => T,
  turnId?: string,
): T {
  validateAgentJournalSchema(database);
  database.exec('BEGIN');
  try {
    validateAgentJournalSchema(database, true);
    const value = read(synchronizeAgentValidation(database, turnId));
    // Observe inside the snapshot: a peer commit after COMMIT must invalidate us.
    acceptAgentValidation(database, turnId);
    database.exec('COMMIT');
    return value;
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    invalidateAgentValidation(database);
    throw error;
  }
}
function selectedTurn(database: DatabaseSync, key: RunKey, changed: boolean) {
  const row = agentStatement(
    database,
    'SELECT * FROM agent_steps_turns WHERE id=?',
  ).get(idOf(runKey.parse(key)));
  if (!row) return undefined;
  const turn = validateRow(row);
  if (changed) {
    validateAgentEffects(database, idOf(key));
    validateAgentApprovals(database, idOf(key));
  }
  return {
    turn,
    providerSessionId: readAffinity(database, affinityKey(turn.spec)),
    settledAt: settledAt(database, turn),
  };
}
/** Synchronous owner observation for a host's native authority lease. */
export function readSqliteAgentTurn({
  database,
  key,
}: {
  readonly database: DatabaseSync;
  readonly key: RunKey;
}) {
  return readSnapshot(
    database,
    (changed) => selectedTurn(database, key, changed),
    idOf(key),
  );
}
export function readSqliteAgentFrame({
  database,
  key,
  id,
}: {
  readonly database: DatabaseSync;
  readonly key: RunKey;
  readonly id: string;
}) {
  return readSnapshot(
    database,
    (changed) =>
      selectedTurn(database, key, changed)
        ? readAgentFrame(database, idOf(key), text.parse(id))
        : undefined,
    idOf(key),
  );
}
export function readSqliteAgentFrames({
  database,
  key,
}: {
  readonly database: DatabaseSync;
  readonly key: RunKey;
}) {
  return readSnapshot(
    database,
    (changed) =>
      selectedTurn(database, key, changed)
        ? readAgentFrames(database, idOf(key))
        : [],
    idOf(key),
  );
}
export function readSqliteAgentApproval({
  database,
  key,
  id,
}: {
  readonly database: DatabaseSync;
  readonly key: RunKey;
  readonly id: string;
}) {
  return readSnapshot(
    database,
    (changed) =>
      selectedTurn(database, key, changed)
        ? readAgentApproval(database, idOf(key), text.parse(id))
        : undefined,
    idOf(key),
  );
}
export function readSqliteAgentApprovals({
  database,
  key,
}: {
  readonly database: DatabaseSync;
  readonly key: RunKey;
}) {
  return readSnapshot(
    database,
    (changed) =>
      selectedTurn(database, key, changed)
        ? validateAgentApprovals(database, idOf(key))
        : [],
    idOf(key),
  );
}

/**
 * One bounded slice of dropping everything these conversations said, which
 * otherwise waits for its age. Call it until it is not `more`. `busy`: a turn
 * is running, or one of theirs has not settled; nothing was changed. What
 * stays is the identity of each turn, so none can be admitted twice.
 */
export function forgetSqliteAgentConversations({
  database,
  conversations,
  now = Date.now(),
}: {
  readonly database: DatabaseSync;
  readonly conversations: readonly string[];
  readonly now?: number;
}): 'more' | 'done' | 'busy' {
  validateAgentJournalSchema(database);
  database.exec('BEGIN IMMEDIATE');
  try {
    const unsettled = agentStatement(
      database,
      'SELECT 1 FROM agent_steps_turns t WHERE t.active=1 OR (t.conversation IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM agent_steps_terminal s WHERE s.turn_id=t.id)) LIMIT 1',
    ).get(JSON.stringify(conversations));
    const changed =
      !unsettled &&
      withAgentReferences(database, () =>
        retainAgentTurns(database, now, performance.now() + 10, conversations),
      );
    if (changed) invalidateAgentValidation(database);
    database.exec('COMMIT');
    return unsettled ? 'busy' : changed ? 'more' : 'done';
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    invalidateAgentValidation(database);
    throw error;
  }
}

/** Snapshot unresolved keys and inputs without consulting settled history. */
export function listSqliteAgentTurns({
  database,
}: {
  readonly database: DatabaseSync;
}) {
  validateAgentJournalSchema(database);
  database.exec('BEGIN');
  try {
    const turns = agentStatement(
      database,
      `SELECT * FROM agent_steps_turns WHERE ${unresolved}`,
    )
      .all()
      .map(validateRow);
    for (const turn of turns) {
      validateAgentEffects(database, idOf(turn.spec.key));
      validateAgentApprovals(database, idOf(turn.spec.key));
      readAffinity(database, affinityKey(turn.spec));
      settledAt(database, turn);
      readAgentFrames(database, idOf(turn.spec.key));
    }
    return structuredClone(turns);
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
  }
}

/** Quiescent, read-only integrity diagnosis; never initializes or migrates. */
export function auditSqliteAgentJournal({
  database,
}: {
  readonly database: DatabaseSync;
}) {
  invalidateAgentValidation(database);
  validateAgentJournalSchema(database);
  database.exec('BEGIN');
  try {
    const turns = agentStatement(database, 'SELECT * FROM agent_steps_turns')
      .all()
      .map(validateRow);
    let effects = 0;
    let approvals = 0;
    for (const turn of turns) {
      effects += validateAgentEffects(database, idOf(turn.spec.key)).length;
      readAgentFrames(database, idOf(turn.spec.key));
      approvals += validateAgentApprovals(database, idOf(turn.spec.key)).length;
      readAffinity(database, affinityKey(turn.spec));
      settledAt(database, turn);
    }
    for (const row of agentStatement(
      database,
      'SELECT digest FROM agent_steps_bodies',
    ).all())
      readAgentBody(database, String(row.digest));
    for (const row of agentStatement(
      database,
      'SELECT digest FROM agent_steps_body_chunks',
    ).all())
      readAgentBodyChunk(database, String(row.digest));
    for (const row of agentStatement(
      database,
      'SELECT digest FROM agent_steps_body_nodes',
    ).all()) {
      if (!(row.digest instanceof Uint8Array))
        throw new Error('DURABLE_AGENT_BODY_DAMAGED');
      readAgentBodyNode(database, row.digest);
    }
    for (const row of agentStatement(
      database,
      'SELECT seq,turn_id,kind,id FROM agent_steps_changes',
    ).all()) {
      if (
        typeof row.seq !== 'number' ||
        !Number.isSafeInteger(row.seq) ||
        row.seq < 1 ||
        typeof row.turn_id !== 'string' ||
        idOf(runKey.parse(JSON.parse(row.turn_id))) !== row.turn_id ||
        typeof row.id !== 'string' ||
        !row.id ||
        !['effect', 'approval'].includes(String(row.kind))
      )
        throw new Error('DURABLE_AGENT_CHANGE_DAMAGED');
    }
    for (const row of agentStatement(
      database,
      'SELECT * FROM agent_steps_affinity',
    ).all()) {
      const key = runKey.parse({
        scopeId: row.scope,
        conversationId: row.conversation,
        invocationId: 'audit',
      });
      readAffinity(database, key);
    }
    if (
      agentStatement(
        database,
        'PRAGMA foreign_key_check(agent_steps_frame_blocks)',
      ).all().length ||
      agentStatement(
        database,
        'PRAGMA foreign_key_check(agent_steps_retained)',
      ).all().length ||
      agentStatement(
        database,
        'PRAGMA foreign_key_check(agent_steps_terminal)',
      ).all().length ||
      agentStatement(
        database,
        'PRAGMA foreign_key_check(agent_steps_effects)',
      ).all().length ||
      agentStatement(
        database,
        'PRAGMA foreign_key_check(agent_steps_approvals)',
      ).all().length
    )
      throw new Error('DURABLE_AGENT_JOURNAL_DAMAGED');
    return { turns: turns.length, effects, approvals };
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
  }
}

/** A new namespace and writer format; the runtime-model/1 tables are untouched. */
export function openSqliteAgentJournal(options: {
  readonly database: DatabaseSync;
  readonly participants?: readonly AgentJournalParticipant[];
  readonly checkpoint?: { run(): Promise<void>; close(): Promise<void> };
}): AgentJournal {
  const { database } = options;
  installAgentReferences(database);
  invalidateAgentValidation(database);
  let closed = false;
  const participants = [...(options.participants ?? [])];
  const affinity = (turnSpec: AgentTurnSpec) =>
    readAffinity(database, affinityKey(turnSpec));
  const seedAffinity = (key: RunKey) => {
    agentStatement(
      database,
      'INSERT INTO agent_steps_affinity VALUES(?,?,?) ON CONFLICT(scope,conversation) DO NOTHING',
    ).run(key.scopeId, key.conversationId, randomUUID());
  };
  const owned = (turn: AgentTurnRecord): AgentJournalResult => ({
    kind: 'owned',
    turn,
    ...(turn.outputLimited ? { frameCapacity: true as const } : {}),
    providerSessionId: affinity(turn.spec),
    settledAt: settledAt(database, turn),
  });
  const validateSchema = (inTransaction = false) =>
    validateAgentJournalSchema(database, inTransaction);
  if (
    agentStatement(database, 'PRAGMA journal_mode').get()?.journal_mode !==
      'wal' ||
    agentStatement(database, 'PRAGMA synchronous').get()?.synchronous !== 2 ||
    agentStatement(database, 'PRAGMA foreign_keys').get()?.foreign_keys !== 1 ||
    database.isTransaction
  )
    throw new Error('DURABLE_AGENT_STORAGE_POLICY');
  if (
    !agentStatement(
      database,
      "SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
    ).get()
  ) {
    if (
      !agentStatement(
        database,
        'SELECT 1 FROM main.sqlite_schema WHERE sql IS NOT NULL LIMIT 1',
      ).get()
    ) {
      database.exec('PRAGMA journal_mode=DELETE');
      try {
        database.exec(
          'PRAGMA page_size=2048; PRAGMA auto_vacuum=INCREMENTAL; VACUUM',
        );
      } finally {
        database.exec('PRAGMA journal_mode=WAL');
      }
    } else database.exec('PRAGMA auto_vacuum=INCREMENTAL; VACUUM');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const sql of currentDefinitions) database.exec(sql);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/12')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }
  const priorWriter = agentStatement(
    database,
    'SELECT writer_format FROM main.agent_steps_meta WHERE id=1',
  ).get()?.writer_format;
  if (priorWriter === 'agent-steps/5') {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL",
    )
      .all()
      .map((row) => row.sql)
      .sort();
    const expected = definitions
      .map((sql) => sql.replace('agent-steps/6', 'agent-steps/5'))
      .sort();
    if (
      canonical(actual) !== canonical(expected) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of agentStatement(
        database,
        'SELECT * FROM main.agent_steps_turns',
      ).all()) {
        const turn = validateRow(row);
        if (turn.spec.affinityConversationId !== undefined)
          throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
        validateAgentEffects(database, idOf(turn.spec.key));
        validateAgentApprovals(database, idOf(turn.spec.key));
        readAffinity(database, turn.spec.key);
        readAgentFrames(database, idOf(turn.spec.key));
        settledAt(database, turn);
      }
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(definitions[0]);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/6')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }
  if (
    priorWriter === 'agent-steps/1' ||
    priorWriter === 'agent-steps/2' ||
    priorWriter === 'agent-steps/3' ||
    priorWriter === 'agent-steps/4'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL",
    )
      .all()
      .map((r) => r.sql)
      .sort();
    const expected = definitions
      .slice(
        0,
        priorWriter === 'agent-steps/1'
          ? 3
          : priorWriter === 'agent-steps/2'
            ? 4
            : priorWriter === 'agent-steps/3'
              ? 5
              : 9,
      )
      .map((sql) => sql.replace('agent-steps/6', priorWriter))
      .sort();
    if (
      canonical(actual) !== canonical(expected) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of agentStatement(
        database,
        'SELECT * FROM main.agent_steps_turns',
      ).all()) {
        const turn = validateRow(row);
        if (
          turn.cancelRequested !== undefined ||
          turn.cancelRequestedAt !== undefined ||
          turn.spec.affinityConversationId !== undefined
        )
          throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
      }
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(definitions[0]);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/6')");
      if (priorWriter === 'agent-steps/1') database.exec(effectsDefinition);
      else
        for (const row of agentStatement(
          database,
          'SELECT id FROM main.agent_steps_turns',
        ).all())
          if (
            validateAgentEffects(database, String(row.id)).some(
              (effect) =>
                effect.intent.kind === 'entry' ||
                effect.intent.kind === 'provider' ||
                effect.intent.codec !== undefined,
            )
          )
            throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
      if (priorWriter === 'agent-steps/1' || priorWriter === 'agent-steps/2')
        database.exec(approvalsDefinition);
      else
        for (const row of agentStatement(
          database,
          'SELECT id FROM agent_steps_turns',
        ).all())
          validateAgentApprovals(database, String(row.id));
      if (priorWriter !== 'agent-steps/4') {
        database.exec(affinityDefinition);
        database.exec(unresolvedDefinition);
        for (const sql of definitions.slice(7, 9)) database.exec(sql);
        for (const row of agentStatement(
          database,
          'SELECT * FROM agent_steps_turns',
        ).all())
          seedAffinity(validateRow(row).spec.key);
      }
      database.exec(terminalDefinition);
      database.exec(framesDefinition);
      for (const row of agentStatement(
        database,
        'SELECT * FROM agent_steps_turns WHERE active=0',
      ).all()) {
        const turn = validateRow(row);
        agentStatement(
          database,
          'INSERT INTO agent_steps_terminal VALUES(?,?,?)',
        ).run(idOf(turn.spec.key), turn.state, Date.now());
      }
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/6'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (
      canonical(actual) !== canonical([...definitions].sort()) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const sql of bodyDefinitions) database.exec(sql);
      migrateAgentEffects(database);
      database.exec(effectIndexDefinition);
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(writer7Definitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/7')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/7'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (
      canonical(actual) !== canonical([...writer7Definitions].sort()) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of agentStatement(
        database,
        'SELECT * FROM agent_steps_turns',
      ).all()) {
        const turn = validateRow(row);
        const id = idOf(turn.spec.key);
        validateAgentEffects(database, id);
        validateAgentApprovals(database, id);
        readAgentFrames(database, id);
        affinity(turn.spec);
        settledAt(database, turn);
      }
      for (const sql of changeDefinitions) database.exec(sql);
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(writer8Definitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/8')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/8'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (
      canonical(actual) !== canonical([...writer8Definitions].sort()) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of agentStatement(
        database,
        'SELECT * FROM agent_steps_turns',
      ).all()) {
        const turn = validateRow(row);
        const id = idOf(turn.spec.key);
        validateAgentEffects(database, id);
        validateAgentApprovals(database, id);
        readAgentFrames(database, id);
        affinity(turn.spec);
        settledAt(database, turn);
      }
      migrateAgentEffectBatches(database);
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(writer9Definitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/9')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/9'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (
      canonical(actual) !== canonical([...writer9Definitions].sort()) ||
      agentStatement(
        database,
        "SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*'",
      ).get()
    )
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of agentStatement(
        database,
        'SELECT * FROM agent_steps_turns',
      ).all()) {
        const turn = validateRow(row);
        const id = idOf(turn.spec.key);
        validateAgentEffects(database, id);
        validateAgentApprovals(database, id);
        readAgentFrames(database, id);
        affinity(turn.spec);
        settledAt(database, turn);
      }
      compactAgentChanges(database);
      for (const sql of bodyChunkDefinitions) database.exec(sql);
      migrateAgentEffectTails(database);
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(writer10Definitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/10')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/10'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (canonical(actual) !== canonical([...writer10Definitions].sort()))
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const sql of frameBlockDefinitions) database.exec(sql);
      migrateAgentFrameBlocks(database);
      database.exec('DROP INDEX agent_steps_changes_turn');
      for (const sql of bodyNodeDefinitions) database.exec(sql);
      for (const sql of retentionDefinitions) database.exec(sql);
      database.exec(
        'DROP TRIGGER agent_steps_bodies_no_delete; DROP TRIGGER agent_steps_body_chunks_no_delete; DROP TRIGGER agent_steps_changes_no_delete',
      );
      for (const sql of retainedBodyDefinitions) database.exec(sql);
      database.exec(retainedChangeDelete);
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(writer11Definitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/11')");
      migrateAgentEffectTails(database);
      repackAgentBodies(database);
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  if (
    agentStatement(
      database,
      'SELECT writer_format FROM agent_steps_meta WHERE id=1',
    ).get()?.writer_format === 'agent-steps/11'
  ) {
    const actual = agentStatement(
      database,
      "SELECT sql FROM main.sqlite_schema WHERE (lower(name) GLOB 'agent_steps_*' OR lower(tbl_name) GLOB 'agent_steps_*') AND sql IS NOT NULL ORDER BY sql",
    )
      .all()
      .map((row) => row.sql);
    if (canonical(actual) !== canonical([...writer11Definitions].sort()))
      throw new Error('DURABLE_AGENT_MIGRATION_REFUSED');
    database.exec('BEGIN IMMEDIATE');
    try {
      migrateBinaryAgentText(database);
      for (const sql of referenceDefinitions) database.exec(sql);
      seedAgentReferences(database);
      for (const name of ['bodies', 'body_chunks', 'body_nodes'])
        database.exec(`DROP TRIGGER agent_steps_${name}_no_delete`);
      for (const sql of indexedBodyGuards) database.exec(sql);
      for (const sql of incrementalRetentionDefinitions) database.exec(sql);
      database.exec(
        'INSERT INTO agent_steps_reclaimable SELECT s.turn_id,s.settled_at FROM agent_steps_terminal s WHERE NOT EXISTS(SELECT 1 FROM agent_steps_retained r WHERE r.turn_id=s.turn_id)',
      );
      database.exec(
        'INSERT INTO agent_steps_retained_cleanup SELECT turn_id FROM agent_steps_retained',
      );
      database.exec('DROP TABLE agent_steps_meta');
      database.exec(currentDefinitions[0]!);
      database.exec("INSERT INTO agent_steps_meta VALUES(1,'agent-steps/12')");
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      invalidateAgentValidation(database);
      throw error;
    }
  }
  invalidateAgentValidation(database);
  validateSchema();
  if (agentStatement(database, 'PRAGMA auto_vacuum').get()?.auto_vacuum !== 2) {
    database.exec('PRAGMA auto_vacuum=INCREMENTAL; VACUUM');
    invalidateAgentValidation(database);
    validateSchema();
  }
  const validateUnresolved = () => {
    for (const row of agentStatement(
      database,
      `SELECT * FROM agent_steps_turns WHERE ${unresolved}`,
    ).all()) {
      const id = idOf(validateRow(row).spec.key);
      validateAgentEffects(database, id);
      validateAgentApprovals(database, id);
      affinity(validateRow(row).spec);
      settledAt(database, validateRow(row));
      readAgentFrames(database, id);
      acceptAgentValidation(database, id);
    }
  };
  readSnapshot(database, () => {
    validateUnresolved();
  });
  let validateSelected = false;
  const read = (key: RunKey) => {
    const row = agentStatement(
      database,
      'SELECT * FROM agent_steps_turns WHERE id=?',
    ).get(idOf(key));
    if (!row) return undefined;
    const turn = validateRow(row);
    if (validateSelected) {
      validateAgentEffects(database, idOf(key));
      validateAgentApprovals(database, idOf(key));
    }
    affinity(turn.spec);
    settledAt(database, turn);
    return turn;
  };
  const write = (turn: AgentTurnRecord) => {
    turnSchema.parse(turn);
    agentStatement(
      database,
      'INSERT INTO agent_steps_turns VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=excluded.active,record=excluded.record',
    ).run(
      idOf(turn.spec.key),
      turn.spec.key.scopeId,
      turn.spec.key.conversationId,
      Number(turn.state === 'running'),
      canonical(turn),
    );
  };
  const checkpoint = agentCheckpoint(database, options.checkpoint);
  let maintenance: ReturnType<typeof setImmediate> | undefined;
  let maintenanceNow = 0;
  let maintenanceError: unknown;
  const scheduleMaintenance = () => {
    if (closed || maintenance) return;
    maintenance = setImmediate(() => {
      maintenance = undefined;
      if (closed || !database.isOpen || database.isTransaction) return;
      let pending: Promise<void> | undefined;
      try {
        pending = checkpoint.beforeTransaction();
      } catch (error) {
        maintenanceError = error;
        return;
      }
      if (pending) {
        void pending.then(scheduleMaintenance, (error: unknown) => {
          if (
            !(
              error instanceof Error &&
              error.message === 'DURABLE_AGENT_CHECKPOINT_BUSY'
            )
          )
            maintenanceError = error;
        });
        return;
      }
      // Admission and every turn command run synchronously between these callbacks.
      if (
        agentStatement(
          database,
          'SELECT 1 FROM agent_steps_turns WHERE active=1 LIMIT 1',
        ).get()
      )
        return;
      const busyTimeout = Number(
        agentStatement(database, 'PRAGMA busy_timeout').get()?.timeout ?? 0,
      );
      try {
        database.exec('PRAGMA busy_timeout=0');
        database.exec('BEGIN IMMEDIATE');
        const changed = withAgentReferences(database, () =>
          retainAgentTurns(database, maintenanceNow, performance.now() + 10),
        );
        const vacuum =
          !changed &&
          Number(
            agentStatement(database, 'PRAGMA freelist_count').get()
              ?.freelist_count,
          ) > 0;
        if (vacuum) database.exec('PRAGMA incremental_vacuum(1)');
        if (changed || vacuum) invalidateAgentValidation(database);
        checkpoint.commit();
        if (changed || vacuum) scheduleMaintenance();
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        invalidateAgentValidation(database);
        if (
          !(
            error instanceof Error &&
            /(?:database|table).*locked|SQLITE_BUSY/.test(error.message)
          )
        )
          maintenanceError = error;
      } finally {
        database.exec(`PRAGMA busy_timeout=${busyTimeout}`);
      }
    });
    maintenance.unref();
  };
  return {
    async execute(
      raw: AtomicCommand<AgentJournalProtocol>,
      context: AgentJournalContext,
    ): Promise<AgentJournalResult> {
      if (closed) throw new Error('DURABLE_AGENT_STORAGE_CLOSED');
      if (maintenanceError) throw maintenanceError;
      const command = commandSchema.parse(raw);
      let pending = checkpoint.beforeTransaction();
      while (pending) {
        await pending;
        if (closed || !database.isOpen)
          throw new Error('DURABLE_AGENT_STORAGE_CLOSED');
        // Earlier checkpoint waiters may have committed more WAL before this one resumed.
        pending = checkpoint.beforeTransaction();
      }
      if (closed || !database.isOpen)
        throw new Error('DURABLE_AGENT_STORAGE_CLOSED');
      if (maintenanceError) throw maintenanceError;
      const clock = () => {
        const before = agentStatement(
          database,
          'SELECT total_changes() AS n',
        ).get()?.n;
        const at = (context.now ?? Date.now)();
        if (
          agentStatement(database, 'SELECT total_changes() AS n').get()?.n !==
          before
        )
          throw new Error('DURABLE_AGENT_CLOCK_CHANGED_STATE');
        return at;
      };
      database.exec(command.type === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        validateSchema(true);
        const key = command.type === 'open' ? command.spec.key : command.key;
        validateSelected = synchronizeAgentValidation(database, idOf(key));
        const trackMembership =
          participants.length > 0 ||
          !['projectFrame', 'projectFrameBatch'].includes(command.type);
        const beforeIds = !trackMembership
          ? []
          : agentStatement(
              database,
              `SELECT id FROM agent_steps_turns WHERE ${unresolved} ORDER BY id`,
            )
              .all()
              .map((row) => String(row.id));
        const probe = (candidate: OwnerIdentity) => {
          const changes = agentStatement(
            database,
            'SELECT total_changes() AS n',
          ).get()?.n;
          const verdict = context.liveness(structuredClone(candidate));
          if (
            agentStatement(database, 'SELECT total_changes() AS n').get()?.n !==
            changes
          )
            throw new Error('DURABLE_AGENT_LIVENESS_CHANGED_STATE');
          return verdict;
        };
        const decide = (): AgentJournalResult => {
          const turn = read(key);
          if (command.type === 'read')
            return turn ? owned(turn) : { kind: 'absent' };
          if (command.type === 'open') {
            if (turn) return { kind: 'refused', reason: 'conflict' };
            const active = agentStatement(
              database,
              `SELECT * FROM agent_steps_turns WHERE ${unresolved}`,
            )
              .all()
              .map(validateRow);
            if (
              active.length >= 128 ||
              active.some(
                (r) =>
                  r.spec.key.scopeId === key.scopeId &&
                  r.spec.key.conversationId === key.conversationId,
              )
            )
              return { kind: 'refused', reason: 'busy' };
            if (probe(command.owner) !== 'live')
              return { kind: 'refused', reason: 'unknown-owner' };
            const created: AgentTurnRecord = {
              version: 1,
              spec: command.spec,
              inputDigest: hash(command.spec.input),
              fence: { owner: command.owner, revision: '0' },
              state: 'running',
              cancelRequested: false,
            };
            write(created);
            seedAffinity(affinityKey(created.spec));
            return owned(created);
          }
          if (command.type === 'requestCancel') {
            if (!turn) return { kind: 'absent' };
            if (turn.inputDigest !== command.inputDigest)
              return { kind: 'refused', reason: 'conflict' };
            if (turn.state === 'running' && !turn.cancelRequested) {
              turn.cancelRequested = true;
              turn.cancelRequestedAt = clock();
              write(turn);
            }
            return owned(turn);
          }
          if (!turn || canonical(turn.fence) !== canonical(command.expected))
            return { kind: 'refused', reason: 'stale' };
          if (
            command.type === 'projectFrame' ||
            command.type === 'projectFrameBatch'
          ) {
            if (turn.retired) return { kind: 'refused', reason: 'settled' };
            if (probe(turn.fence.owner) !== 'live')
              return { kind: 'refused', reason: 'unknown-owner' };
            const at = clock();
            database.exec('SAVEPOINT frame_projection');
            try {
              if (command.type === 'projectFrameBatch')
                return {
                  kind: 'frames',
                  frames: projectAgentFrames(
                    database,
                    idOf(key),
                    command.frames.map((frame) => ({
                      type: 'projectFrame',
                      key,
                      expected: command.expected,
                      ...frame,
                    })),
                    at,
                  ),
                };
              return projectAgentFrame(database, idOf(key), command, at);
            } catch (error) {
              if (
                !(error instanceof RuntimeError) ||
                error.code !== 'DURABLE_AGENT_FRAME_CAPACITY'
              )
                throw error;
              database.exec('ROLLBACK TO frame_projection');
              turn.outputLimited = true;
              turn.state = turn.cancelRequested ? 'cancelled' : 'blocked';
              agentStatement(
                database,
                'INSERT INTO agent_steps_terminal VALUES(?,?,?) ON CONFLICT(turn_id) DO UPDATE SET state=excluded.state',
              ).run(idOf(key), turn.state, at);
              write(turn);
              return owned(turn);
            } finally {
              database.exec('RELEASE frame_projection');
            }
          }
          if (turn.outputLimited && command.type === 'settle')
            return owned(turn);
          if (turn.state !== 'running')
            return { kind: 'refused', reason: 'settled' };
          if (
            turn.cancelRequested &&
            (command.type === 'effectBegin' ||
              (command.type === 'effectPlan' &&
                command.intent.kind !== 'entry'))
          )
            return { kind: 'refused', reason: 'settled' };
          if (command.type === 'claim') {
            readAgentFrames(database, idOf(key));
            const live = probe(turn.fence.owner);
            if (live !== 'dead')
              return {
                kind: 'refused',
                reason: live === 'live' ? 'busy' : 'unknown-owner',
              };
            if (
              command.owner.id === turn.fence.owner.id ||
              probe(command.owner) !== 'live'
            )
              return { kind: 'refused', reason: 'conflict' };
            turn.fence.owner = command.owner;
            takeOverAgentEffects(database, idOf(key));
          } else if (
            command.type === 'effectRead' ||
            command.type === 'effectPlan' ||
            command.type === 'effectBegin' ||
            command.type === 'effectPartial' ||
            command.type === 'effectPartialBatch' ||
            command.type === 'effectComplete'
          ) {
            if (probe(turn.fence.owner) !== 'live')
              return { kind: 'refused', reason: 'unknown-owner' };
            return decideAgentEffect(database, idOf(key), command, clock());
          } else if (
            command.type === 'approvalPlan' ||
            command.type === 'approvalResolve'
          ) {
            if (probe(turn.fence.owner) !== 'live')
              return { kind: 'refused', reason: 'unknown-owner' };
            return decideAgentApproval(database, idOf(key), command, clock());
          } else {
            if (probe(turn.fence.owner) !== 'live')
              return { kind: 'refused', reason: 'unknown-owner' };
            if (
              command.state === 'completed' &&
              !turn.cancelRequested &&
              (unfinishedAgentEffects(database, idOf(key)) ||
                validateAgentApprovals(database, idOf(key)).some(
                  (approval) => approval.state === 'pending',
                ))
            )
              return { kind: 'refused', reason: 'busy' };
            turn.state = turn.cancelRequested ? 'cancelled' : command.state;
            const at = clock();
            if (!Number.isSafeInteger(at) || at < 1)
              throw new Error('DURABLE_AGENT_CLOCK_UNAVAILABLE');
            agentStatement(
              database,
              'INSERT INTO agent_steps_terminal VALUES(?,?,?)',
            ).run(idOf(key), turn.state, at);
          }
          turn.fence.revision = String(BigInt(turn.fence.revision) + 1n);
          write(turn);
          return owned(turn);
        };
        const answer = withAgentReferences(database, () => {
          const answer = decide();
          if (command.type === 'effectComplete' && answer.kind === 'effect')
            compactAgentBodies(database, performance.now() + 2);
          return answer;
        });
        if (
          command.type !== 'read' &&
          command.type !== 'effectRead' &&
          (answer.kind === 'owned' ||
            answer.kind === 'effect' ||
            answer.kind === 'approval' ||
            answer.kind === 'frame' ||
            answer.kind === 'frames')
        ) {
          for (const participant of participants) {
            const returned: unknown = participant.commit?.(
              {
                command: structuredClone(command),
                result: structuredClone(answer),
              },
              database,
            );
            if (returned !== undefined)
              throw new Error('DURABLE_ASYNC_PARTICIPANT');
          }
        }
        if (participants.length) {
          invalidateAgentValidation(database);
          validateSelected = true;
          validateAgentEffects(database, idOf(key));
          validateAgentApprovals(database, idOf(key));
        }
        validateSchema(true);
        if (
          participants.length > 0 &&
          answer.kind === 'frame' &&
          canonical(readAgentFrame(database, idOf(key), answer.frame.id)) !==
            canonical(answer.frame)
        )
          throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_STATE');
        if (participants.length > 0 && answer.kind === 'frames') {
          const stored = readAgentFrameBatch(
            database,
            idOf(key),
            answer.frames.map((frame) => frame.id),
          );
          for (const [index, frame] of answer.frames.entries())
            if (!stored[index] || canonical(stored[index]) !== canonical(frame))
              throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_STATE');
        }
        if (trackMembership) {
          const expectedIds = new Set(beforeIds);
          if (answer.kind === 'owned') {
            if (answer.turn.state === 'running') expectedIds.add(idOf(key));
            else expectedIds.delete(idOf(key));
          }
          const afterIds = agentStatement(
            database,
            `SELECT id FROM agent_steps_turns WHERE ${unresolved} ORDER BY id`,
          )
            .all()
            .map((row) => String(row.id))
            .sort();
          if (canonical(afterIds) !== canonical([...expectedIds].sort()))
            throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_MEMBERSHIP');
        }
        if (
          answer.kind === 'owned' &&
          canonical(read(answer.turn.spec.key)) !== canonical(answer.turn)
        )
          throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_STATE');
        if (
          answer.kind === 'owned' &&
          affinity(answer.turn.spec) !== answer.providerSessionId
        )
          throw new Error('DURABLE_AGENT_AFFINITY_CHANGED');
        if (
          answer.kind === 'approval' &&
          canonical(
            readAgentApproval(
              database,
              idOf(command.type === 'open' ? command.spec.key : command.key),
              answer.approval.id,
            ),
          ) !== canonical(answer.approval)
        )
          throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_STATE');
        if (answer.kind === 'effect') {
          const expected = agentEffectHeader(database, answer.effect);
          const actual = agentStatement(
            database,
            'SELECT record FROM agent_steps_effects WHERE turn_id=? AND id=?',
          ).get(idOf(key), answer.effect.intent.id)?.record;
          if (
            typeof actual !== 'string' ||
            (actual !== expected && canonical(JSON.parse(actual)) !== expected)
          )
            throw new Error('DURABLE_AGENT_PARTICIPANT_CHANGED_STATE');
        }
        acceptAgentValidation(database, idOf(key));
        const maintain =
          (command.type === 'open' || command.type === 'settle') &&
          answer.kind === 'owned';
        if (maintain) maintenanceNow = clock();
        checkpoint.commit();
        if (maintain) scheduleMaintenance();
        return copyAgentAnswer(answer);
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        invalidateAgentValidation(database);
        throw error;
      }
    },
    async close() {
      closed = true;
      if (maintenance) clearImmediate(maintenance);
      await checkpoint.close();
    },
  };
}
