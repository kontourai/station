import { CLEAN_ID_PATTERN } from '@kontourai/station-contracts/agent-identity';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import {
  type LayoutConfig,
  type LayoutTemplate,
  layoutOwner,
  layoutSubject,
} from '@kontourai/station-contracts/layout';
import {
  isPrincipalRef,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import {
  PROJECT_EFFORTS,
  type ProjectConfig,
} from '@kontourai/station-contracts/project';
import {
  PROJECT_CHAT_APPROVAL_POSTURES,
  PROJECT_CHAT_DEFAULT_SELECTIONS,
} from '@kontourai/station-contracts/project-chat-defaults';
import { MAX_COORDINATOR_CONCURRENT_TASKS } from '@kontourai/station-contracts/project-room-coordinator';
import {
  PROJECT_GOAL_MAX_CHARS,
  PROJECT_INSTRUCTIONS_MAX_CHARS,
} from '@kontourai/station-contracts/project-session-context';
import { MAX_PULL_REQUEST_FIX_ATTEMPTS } from '@kontourai/station-contracts/pull-request-watch';
import { TASK_OVERVIEW_AUTO_RESOLVE_MAX_DAYS } from '@kontourai/station-contracts/task-overview';
import { isSafeToolServerId } from '@kontourai/station-contracts/tool';
import { z } from 'zod';
import { isSafePathSegment } from '../knowledge-index/path-safety.js';
import type { ConversationRecord, DocumentRecord } from './storage-adapter.js';

const nonEmptyString = z.string().min(1);
const optionalString = z.string().optional();
const timestamp = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), {
    message: 'expected an ISO timestamp',
  });

const knowledgeNamespaceSchema = z
  .object({
    id: nonEmptyString,
    label: nonEmptyString,
    behavior: z.enum(['rag', 'inject']),
    description: optionalString,
    builtIn: z.boolean().optional(),
    storageDir: optionalString,
    repoRoot: z
      .object({ repoId: nonEmptyString, path: nonEmptyString })
      .strict()
      .optional(),
    writeFiles: z.boolean().optional(),
    syncOnScan: z.boolean().optional(),
    enhance: z
      .object({ agent: nonEmptyString, auto: z.boolean().optional() })
      .strict()
      .optional(),
  })
  .strict();

const projectViewSlugs = z
  .array(
    z
      .string()
      .refine(
        (slug) =>
          isSafePathSegment(slug) && slug !== 'overview' && slug !== 'files',
        'Invalid project view slug',
      ),
  )
  .max(64)
  .refine(
    (slugs) => new Set(slugs).size === slugs.length,
    'Duplicate project view slug',
  );

export const projectViewPreferencesSchema = z
  .object({
    order: projectViewSlugs.optional(),
    hidden: projectViewSlugs.optional(),
  })
  .strict();

const projectSchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    slug: nonEmptyString,
    icon: optionalString,
    iconDisabled: z.boolean().optional(),
    description: optionalString,
    goal: z.string().max(PROJECT_GOAL_MAX_CHARS).optional(),
    instructions: z.string().max(PROJECT_INSTRUCTIONS_MAX_CHARS).optional(),
    views: projectViewPreferencesSchema.optional(),
    instructionsMigratedAt: timestamp.optional(),
    legacyRulesResolution: z.enum(['copied', 'dismissed']).optional(),
    coordinatorEffort: z.enum(PROJECT_EFFORTS).optional(),
    taskModel: optionalString,
    taskProviderId: optionalString,
    taskEffort: z.enum(PROJECT_EFFORTS).optional(),
    workingDirectory: optionalString,
    copyEngineChats: z.boolean().optional(),
    repositorySource: z
      .object({
        acquisitionId: z.string().uuid(),
        attempt: z.number().int().positive(),
        sourceUrl: nonEmptyString,
        sourceRef: optionalString,
        subdirectory: optionalString,
        canonicalRemote: nonEmptyString,
        resolvedCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
        acquiredAt: timestamp,
      })
      .strict()
      .optional(),
    defaultWorkspaceIsolation: z.enum(['shared', 'worktree']).optional(),
    defaultEnvironment: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('current') }).strict(),
        z.object({ kind: z.literal('saved'), id: nonEmptyString }).strict(),
      ])
      .optional(),
    defaultProviderId: optionalString,
    defaultModel: optionalString,
    defaultModelSelection: z.enum(PROJECT_CHAT_DEFAULT_SELECTIONS).optional(),
    defaultApprovalMode: z.enum(PROJECT_CHAT_APPROVAL_POSTURES).optional(),
    defaultApprovalModeSelection: z
      .enum(PROJECT_CHAT_DEFAULT_SELECTIONS)
      .optional(),
    defaultAgent: z.string().regex(CLEAN_ID_PATTERN).optional(),
    defaultEmbeddingProviderId: optionalString,
    defaultEmbeddingModel: optionalString,
    similarityThreshold: z.number().finite().optional(),
    topK: z.number().int().nonnegative().optional(),
    agents: z.array(z.string().regex(CLEAN_ID_PATTERN)).optional(),
    knowledgeNamespaces: z.array(knowledgeNamespaceSchema).optional(),
    toolDefaults: z
      .object({
        mcpServers: z
          .array(z.string().min(1).max(128).refine(isSafeToolServerId))
          .max(32)
          .optional(),
        knowledge: z.boolean().optional(),
      })
      .strict()
      .optional(),
    personalLayouts: z
      .enum(['off', 'project-panes', 'allowed-plugins'])
      .optional(),
    personalLayoutAllowedPlugins: z.array(nonEmptyString).optional(),
    overviewAutoResolveDays: z
      .number()
      .int()
      .min(0)
      .max(TASK_OVERVIEW_AUTO_RESOLVE_MAX_DAYS)
      .optional(),
    pullRequestWatch: z
      .object({
        enabled: z.boolean(),
        maxFixAttempts: z
          .number()
          .int()
          .min(1)
          .max(MAX_PULL_REQUEST_FIX_ATTEMPTS),
      })
      .strict()
      .optional(),
    // #5063: server-written by `PUT /:slug/room-coordinator` only.
    roomCoordinator: z
      .object({
        startWithoutAsking: z.boolean(),
        maxConcurrentTasks: z
          .number()
          .int()
          .min(1)
          .max(MAX_COORDINATOR_CONCURRENT_TASKS),
        pullRequests: z.enum(['when-asked', 'allowed']),
      })
      .strict()
      .optional(),
    position: z.number().int().nonnegative().optional(),
    // #5069: server-written by the lifecycle route only.
    lifecycle: z
      .object({
        state: z.enum(['paused', 'archived']),
        changedAt: timestamp,
      })
      .strict()
      .optional(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();

const contributionSourceSchema = z
  .object({
    id: nonEmptyString,
    kind: z.enum(['builtin', 'local', 'remote']),
    source: optionalString,
  })
  .strict();

const contributionProvenanceSchema = z
  .object({
    origin: z.enum(['builtin', 'plugin', 'mcp']),
    pluginId: optionalString,
    mcpServerId: optionalString,
  })
  .strict();

/**
 * Ownership as persisted. `projectSlug` stays required-in-practice for a
 * project-owned record and `owner` is absent from it, so every Layout written
 * before Boards parses byte-identically; only a principal- or instance-owned
 * record persists `owner`. The contradiction rule ("owned by one or the other,
 * never both") is NOT re-encoded here — `layoutOwner` owns it, and this schema
 * calls it, so the storage parser and every reader answer ownership the same
 * way.
 */
const layoutOwnerSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('project'), projectSlug: nonEmptyString })
    .strict(),
  z
    .object({
      kind: z.literal('principal'),
      principal: z.custom<PrincipalRef>(isPrincipalRef, {
        message: 'expected a well-formed PrincipalRef',
      }),
    })
    .strict(),
  z.object({ kind: z.literal('instance') }).strict(),
]);

const layoutSchema = z
  .object({
    id: nonEmptyString,
    projectSlug: nonEmptyString.optional(),
    owner: layoutOwnerSchema.optional(),
    subject: z
      .object({ kind: z.literal('project'), projectSlug: nonEmptyString })
      .strict()
      .optional(),
    type: nonEmptyString,
    workspaceBinding: z.literal('repository').optional(),
    name: nonEmptyString,
    slug: nonEmptyString,
    icon: optionalString,
    description: optionalString,
    catalogContribution: z
      .object({
        id: nonEmptyString,
        version: nonEmptyString,
        sourceIdentity: contributionSourceSchema,
        provenance: contributionProvenanceSchema,
      })
      .strict()
      .optional(),
    // Layout configuration is an intentional extension payload. Its outer
    // record is strict; this one field remains provider-defined data.
    config: z.record(z.string(), z.unknown()).default({}),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict()
  .superRefine((value, ctx) => {
    try {
      layoutOwner(value);
      layoutSubject(value);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message:
          error instanceof Error ? error.message : 'invalid layout owner',
      });
    }
  });

const conversationSchema = z
  .object({
    id: nonEmptyString,
    projectId: nonEmptyString,
    title: z.string(),
    agentSlug: nonEmptyString,
    layoutId: optionalString,
    providerId: optionalString,
    model: optionalString,
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();

const documentSchema = z
  .object({
    id: nonEmptyString,
    projectId: nonEmptyString,
    filename: nonEmptyString,
    mimeType: nonEmptyString,
    size: z.number().int().nonnegative(),
    source: z.enum(['upload', 'directory-scan', 'url']),
    sourceUri: optionalString,
    chunkCount: z.number().int().nonnegative(),
    status: z.enum(['pending', 'processing', 'embedded', 'error']),
    error: optionalString,
    embeddedAt: timestamp.optional(),
    createdAt: timestamp,
  })
  .strict();

const layoutTemplateSchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    description: optionalString,
    icon: optionalString,
    type: nonEmptyString,
    config: z.record(z.string(), z.unknown()),
    createdAt: timestamp,
  })
  .strict();

const knowledgeRootSchema = z
  .object({
    id: nonEmptyString,
    scope: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('personal') }).strict(),
      z
        .object({ kind: z.literal('project'), projectSlug: nonEmptyString })
        .strict(),
    ]),
    projectId: z.string().uuid().optional(),
    readPolicy: z
      .object({ kind: z.literal('author-private'), ownerId: nonEmptyString })
      .strict()
      .optional(),
    registrationId: z.string().uuid().optional(),
    folderIdentity: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    adapterId: nonEmptyString,
    storeRoot: nonEmptyString,
    displayName: nonEmptyString,
    createdAt: timestamp,
  })
  .strict();

function parsePersisted<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
  throw new Error(
    `${label} is invalid${at}: ${issue?.message ?? 'invalid persisted value'}`,
  );
}

function parsePersistedList<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): T[] {
  return parsePersisted(z.array(schema), value, label);
}

export const parseProjectConfig = (value: unknown): ProjectConfig =>
  parsePersisted(
    projectSchema as z.ZodType<ProjectConfig>,
    value,
    'project record',
  );

export const parseLayoutConfig = (value: unknown): LayoutConfig =>
  parsePersisted(
    layoutSchema as z.ZodType<LayoutConfig>,
    value,
    'layout record',
  );

export const parseConversationRecords = (
  value: unknown,
): ConversationRecord[] =>
  parsePersistedList(conversationSchema, value, 'conversation records');

export const parseDocumentRecords = (value: unknown): DocumentRecord[] =>
  parsePersistedList(documentSchema, value, 'document records');

export const parseLayoutTemplates = (value: unknown): LayoutTemplate[] =>
  parsePersistedList(layoutTemplateSchema, value, 'layout templates');

export const parseKnowledgeStoreRoots = (
  value: unknown,
): KnowledgeStoreRoot[] =>
  parsePersistedList(knowledgeRootSchema, value, 'knowledge store roots');
