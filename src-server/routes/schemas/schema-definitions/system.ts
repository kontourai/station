import { z } from 'zod/v3';

// Notifications
export const notificationCreateSchema = z
  .object({
    title: z.string().min(1),
    body: z.string().optional(),
    category: z.string().optional(),
    source: z.string().optional(),
    // Stored as `api:<tag>` (#2597); bounded so the prefixed tag stays sane.
    dedupeTag: z.string().trim().min(1).max(256).optional(),
  })
  .passthrough();

export const notificationSnoozeSchema = z.object({
  until: z.string().min(1),
});

// Config
export const appConfigUpdateSchema = z.record(z.unknown());

export const featurePreviewUpdateSchema = z.object({
  enabled: z.boolean(),
});

// SSH environments
export const sshEnvironmentCreateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  hostAlias: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/),
  remoteProjectPath: z.string().min(1).max(4096),
  remotePort: z.number().int().min(1).max(65_535).optional(),
  // archive#1133 R2: opt-in managed launch. Omitted entirely defaults to
  // 'attach' (today's behavior, byte-identical).
  launchMode: z.enum(['attach', 'managed']).optional(),
});

/**
 * "Test connection" for a prospective SSH computer (audit CI-R1/CI-R14).
 * Deliberately narrower than the create schema: a probe writes nothing, so
 * it needs only the host — everything else it reports (user, port, auth) is
 * DERIVED from the resolvable SSH config rather than supplied by the caller.
 */
export const sshEnvironmentProbeSchema = z.object({
  hostAlias: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/),
});

// Outbound peer credentials (archive#1123)
export const peerCredentialUpsertSchema = z.object({
  environmentId: z.string().min(1).max(200),
  apiBase: z.string().min(1).max(2048),
  credential: z.string().min(16).max(4096),
  scope: z.string().min(1).max(256),
  label: z.string().min(1).max(120).optional(),
});

// Answer share permalinks (archive#1423)
export const answerShareMintSchema = z.object({
  sessionId: z.string().min(1).max(200),
  turnId: z.string().min(1).max(200),
  label: z.string().min(1).max(120).optional(),
  // Bounded here as well as clamped in the store: a caller-supplied lifetime
  // is the one field on this route that changes how long a capability lives.
  ttlMs: z
    .number()
    .int()
    .positive()
    .max(90 * 24 * 60 * 60 * 1000)
    .optional(),
});

// Coding
// #2412: every coding route that takes a client path names the Project it
// acts in; the route refuses a path outside that Project's folder.
const codingProjectSlug = z.string().min(1).max(200);

export const execCommandSchema = z.object({
  projectSlug: codingProjectSlug,
  command: z.string().min(1),
  cwd: z.string().optional(),
});

export const gitCheckoutSchema = z.object({
  projectSlug: codingProjectSlug,
  path: z.string().min(1),
  branch: z.string().min(1),
  create: z.boolean().optional(),
});

// #2363: commit and push act on a Project's own folder. `path` only selects
// a repository inside it (a multi-repo workspace); the route refuses one
// outside the Project.
// The folder the view shows; the route starts only in the Project's own.
export const trackChangesSchema = z.object({
  projectSlug: z.string().min(1).max(200),
  path: z.string().min(1).max(4096),
  /** What the person looked at, from the offer. */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export const gitCommitSchema = z.object({
  projectSlug: z.string().min(1).max(200),
  path: z.string().min(1).optional(),
  message: z.string().trim().min(1, 'Write a commit message').max(10_000),
  // Both from the `/git/diff` answer the person was looking at: a commit
  // records the files they chose from that list, or nothing.
  revision: z
    .string({
      required_error: 'Update this app to commit: it did not say which files',
    })
    .regex(/^[0-9a-f]{64}$/),
  // The same words: an app that sends neither is told once.
  paths: z
    .array(z.string().min(1).max(4096), {
      required_error: 'Update this app to commit: it did not say which files',
    })
    .min(1, 'Choose at least one file to commit')
    .max(5000),
});

export const gitPushSchema = z.object({
  projectSlug: z.string().min(1).max(200),
  path: z.string().min(1).optional(),
  remote: z.string().min(1).max(200).optional(),
  branch: z.string().min(1).max(250).optional(),
  setUpstream: z.boolean().optional(),
});

// Telemetry
export const telemetryEventsSchema = z.object({
  events: z
    .array(
      z
        .object({
          event: z.string().min(1).max(48),
          attributes: z.record(
            z.string().max(48),
            z.union([z.string().max(48), z.number().int().min(0).max(65535)]),
          ),
          plugin: z.string().max(128).optional(),
          timestamp: z.number().finite().optional(),
        })
        .strict(),
    )
    .min(1)
    .max(100),
});

// Voice
export const voiceSessionCreateSchema = z.object({
  agentSlug: z.string().optional(),
});

// Registry
export const registryInstallSchema = z.object({
  id: z.string().min(1),
});

// Plugins
//
// A preview names its subject either directly (`source`) or as a registry
// entry (`registryId`) whose source the server resolves — the registry
// listing shows provider labels, not paths, so the client cannot name the
// path itself. The route refuses a body that names neither.
export const pluginPreviewSchema = z.object({
  source: z.string().min(1).optional(),
  registryId: z.string().min(1).optional(),
});

/**
 * `POST /api/plugins/validate` (#2323 S1) names a source only. It has no
 * registry form and no consent field, because it is an authoring check and
 * never the first half of an install.
 */
export const pluginValidateSchema = z
  .object({
    /** A plugin folder on this host: operator or command authority only. */
    source: z.string().trim().min(1).max(4096).optional(),
    /** Uploaded plugin.json text, validated without reading the host. */
    manifest: z
      .string()
      .min(1)
      .max(2 * 1024 * 1024)
      .optional(),
  })
  .strict()
  .refine(
    (body) => (body.source === undefined) !== (body.manifest === undefined),
    {
      message: 'Send exactly one of source or manifest',
    },
  );

/**
 * `POST /api/plugin-proposals` (#2323 S5): an agent asks a person to install,
 * update or remove a plugin. No consent field, by construction: a proposal is
 * an ask, and the person's decision is taken later on the ordinary preview.
 *
 * `_sourceContext` is the agent/conversation the tool call reported
 * (`mcp-manager.ts` stamps it for Station's own agents). The route honours it
 * only for Station's internal caller class, and only as display provenance.
 */
const pluginProposalSourceContextSchema = z
  .object({
    agentSlug: z.string().trim().min(1).max(128).optional(),
    conversationId: z.string().trim().min(1).max(256).optional(),
    attestation: z.string().min(1).max(128).optional(),
  })
  .strict()
  .optional();

export const pluginProposalCreateSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('install'),
      source: z.string().trim().min(1).max(4096),
      rationale: z.string().trim().min(1).max(2000),
      _sourceContext: pluginProposalSourceContextSchema,
    })
    .strict(),
  z
    .object({
      kind: z.enum(['update', 'remove']),
      pluginName: z.string().trim().min(1).max(128),
      rationale: z.string().trim().min(1).max(2000),
      _sourceContext: pluginProposalSourceContextSchema,
    })
    .strict(),
]);

/**
 * `consent` is the operator's pre-install decision (archive#4288): the derived
 * permission set they were shown, the digest of the bytes they were shown, and
 * the dependency ids that decision named. It is `optional()` here only so the
 * route can answer the omission with a sentence that says what to do instead
 * of a field-shape error; the route refuses without it, and the installer
 * refuses a decision that does not match the staged source.
 */
export const pluginInstallConsentSchema = z.object({
  grantRevision: z.string().min(1).max(256).optional(),
  registryTrustRevision: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional(),
  permissions: z.array(z.string()).max(256),
  contentDigest: z.string().min(1).max(256),
  /**
   * #2719: the preview staged this source without its git metadata (an open
   * install proposal named it), as the preview's own `gitMetadata` said. The
   * install stages the same way, so the approval covers the bytes installed.
   */
  gitMetadata: z.literal('excluded').optional(),
  dependencies: z.array(z.string()).max(256).optional(),
  dependencyApprovals: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        grantRevision: z.string().min(1).max(256).optional(),
        registryTrustRevision: z
          .string()
          .regex(/^sha256:[a-f0-9]{64}$/)
          .optional(),
        permissions: z.array(z.string()).max(256),
        contentDigest: z.string().min(1).max(256),
        dependencies: z.array(z.string()).max(256),
      }),
    )
    .max(256)
    .optional(),
});

const pluginInstallationRevisionSchema = z
  .object({
    scope: z.string().uuid(),
    installation: z.string().min(1).max(64),
    generation: z.string().uuid(),
    materialization: z.string().uuid(),
    dataScope: z.string().uuid(),
    origin: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    artifact: z
      .object({ digest: z.string().regex(/^sha256:[0-9a-f]{64}$/) })
      .strict(),
  })
  .strict();

/** The `changeUnconfirmed` value of the row the person confirmed. */
export const pluginInterruptedChangeSchema = z
  .object({ change: z.string().uuid() })
  .strict();

export const pluginRecoverySchema = z
  .object({
    recoveryRevision: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    consent: pluginInstallConsentSchema.extend({
      grantRevision: z.string().min(1).max(256),
    }),
  })
  .strict();

/**
 * #5995: the engine connection each contributed Agent runs on, by Agent slug;
 * `null` is Station's own engine. Applies only to an Agent the preview
 * offered an `engine` for, while the `plugin-agent-engine-choice` Feature
 * Preview is on.
 */
const pluginAgentEnginesSchema = z
  .record(z.string().min(1).max(128), z.string().min(1).max(256).nullable())
  .refine((value) => Object.keys(value).length <= 64, {
    message: 'At most 64 Agents',
  })
  .optional();

export const pluginInstallSchema = z.object({
  dataPolicy: z.enum(['preserve', 'retain-and-reset']).optional(),
  expectedInstallation: pluginInstallationRevisionSchema.nullable().optional(),
  source: z.string().min(1),
  skip: z.array(z.string()).optional(),
  consent: pluginInstallConsentSchema.optional(),
  /**
   * #2323 S5: the plugin lifecycle proposal this install completes. Carries
   * no authority: the install is decided by `consent` exactly as without it,
   * and the proposal is marked completed only after the install succeeded
   * and only when it asked for this source.
   */
  proposalId: z.string().uuid().optional(),
  /** #5995: see `pluginAgentEnginesSchema`. Gated by `pluginAgentEngines`. */
  agentEngines: pluginAgentEnginesSchema,
});

/**
 * Registry installs of PLUGINS carry the same optional operator decision the
 * direct plugin install route does (archive#4288): a registry entry with code
 * contributions (`entrypoint`, `layout`, `workspacePanes`) is refused without
 * one, so the Registry view previews the resolved source and sends the
 * decision along. `skip` mirrors `pluginInstallSchema` for the preview's
 * conflict checkboxes. Callers installing a plain agent definition send `id`
 * alone, exactly as before.
 */
export const registryPluginInstallSchema = registryInstallSchema.extend({
  dataPolicy: z.enum(['preserve', 'retain-and-reset']).optional(),
  expectedInstallation: pluginInstallationRevisionSchema.nullable().optional(),
  skip: z.array(z.string()).max(256).optional(),
  consent: pluginInstallConsentSchema.optional(),
  /**
   * #6085: as on `pluginInstallSchema`. Gated for clients by
   * `pluginRegistryAgentEngines`.
   */
  agentEngines: pluginAgentEnginesSchema,
});

export const pluginGrantSchema = z.object({
  permissions: z.array(z.string()),
});

/**
 * A per-principal plugin visibility grant or revocation (#2067).
 *
 * `principalId` is the TARGET of the change, never the authority for it: the
 * route resolves the caller from the request's own authentication and refuses
 * a non-operator before this body is read
 * (`routes/plugins/plugin-visibility-routes.ts`). Both fields are bounded
 * here for shape only; `PluginVisibilityService` re-validates each against
 * the principal-id grammar and the canonical plugin-name grammar, because the
 * store must not depend on which route reached it.
 */
export const pluginVisibilityGrantSchema = z.object({
  principalId: z.string().trim().min(1).max(512),
  plugin: z.string().trim().min(1).max(64),
});

/**
 * Both plugin-override write routes copy caller-supplied values VERBATIM into
 * `<home>/config/plugin-overrides.json` — `PUT /:name/settings` keeps every
 * undeclared settings key, `PUT /:name/overrides` keeps `disabled` as given —
 * and neither `z.record(z.unknown())` bounded how deeply those values nest.
 * Two consequences, both measured (archive#4307 review):
 *
 * - amplification: `JSON.stringify(…, null, 2)` indents by depth, so a 24 KB
 *   body of nested objects persisted as a 32 MB file (~1336x), re-parsed on
 *   every read of the store including at server boot;
 * - a hard ceiling nobody declared: `JSON.stringify` itself throws above
 *   ~6.2k levels, so a deeper body failed the write with a 500 rather than a
 *   refusal naming the reason.
 *
 * A settings map is a flat field-name→scalar record in the manifest contract,
 * so 32 is far above anything a real plugin writes; the point is that a store
 * refuses at its own boundary instead of persisting something a later reader
 * has to survive. The reader is bounded independently — `nullPrototypeDeep`
 * is iterative — so this cap is defence in depth, not the only guard.
 */
const MAX_PLUGIN_OVERRIDE_DEPTH = 32;

/**
 * True when `value` nests more than `limit` levels of object/array. Iterative
 * for the same reason the cap exists: a recursive depth check would itself
 * overflow on the input it is meant to refuse. Stops descending as soon as the
 * limit is passed, so an over-deep payload is refused without a full walk.
 */
function exceedsJsonDepth(value: unknown, limit: number): boolean {
  const pending: Array<[unknown, number]> = [[value, 1]];
  while (pending.length > 0) {
    const frame = pending.pop();
    if (!frame) break;
    const [current, depth] = frame;
    if (typeof current !== 'object' || current === null) continue;
    if (depth > limit) return true;
    for (const entry of Object.values(current)) {
      pending.push([entry, depth + 1]);
    }
  }
  return false;
}

const boundedOverrideDepth = <T>(value: T): boolean =>
  !exceedsJsonDepth(value, MAX_PLUGIN_OVERRIDE_DEPTH);

const overrideDepthMessage = `Plugin override values may nest at most ${MAX_PLUGIN_OVERRIDE_DEPTH} levels`;

export const pluginSettingsSchema = z
  .record(z.unknown())
  .refine(boundedOverrideDepth, { message: overrideDepthMessage });

export const pluginOverridesSchema = z
  .record(z.unknown())
  .refine(boundedOverrideDepth, { message: overrideDepthMessage });

export const pluginFetchSchema = z.object({
  url: z.string().min(1),
  method: z.string().optional(),
  headers: z.record(z.string()).optional(),
  body: z.unknown().optional(),
});

// Troubleshoot (#4470). Seed lengths are refused by the shared seed admitter
// with a specific message; this schema only fixes the shape.
export const troubleshootPrepareSchema = z
  .object({
    surface: z.enum(['desktop', 'web', 'mobile', 'unknown']).optional(),
    seed: z
      .object({
        route: z.string().optional(),
        errorSummary: z.string().optional(),
        conversationId: z.string().optional(),
        turnId: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

// Feedback
export const feedbackAnalyzeSchema = z.object({
  maxReinforce: z.number().int().min(1).max(50).optional(),
  maxAvoid: z.number().int().min(1).max(50).optional(),
});

export const feedbackDeleteSchema = z.object({
  conversationId: z.string().optional(),
  messageIndex: z.number().int().min(0),
});

// Conversations
/** Only the name can be changed; whatever else a body holds goes no further. */
export const conversationUpdateSchema = z.object({
  title: z.string().optional(),
});

// Skills
/**
 * A registry id becomes a DIRECTORY NAME on both sides of the install copy, so
 * it must be a single, ordinary path segment. The leading character excludes
 * `.` and `_`, which is what keeps `..`, `.` and `__proto__` out; the service
 * asserts the same thing again at the write seam (`resolveSkillDirectory`),
 * because this schema guards one route and that seam guards every caller.
 */
const skillDirectoryName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, {
    message:
      'Skill id must be a single directory name: letters or digits first, then letters, digits, dots, dashes or underscores',
  });

export const skillInstallSchema = z.object({
  reviewedMarkdownDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  id: z.union([
    skillDirectoryName,
    z
      .string()
      .max(1500)
      .regex(/^catalog\.[A-Za-z0-9_-]+$/),
  ]),
});

export const skillCreateSchema = z.object({
  name: skillDirectoryName,
  source: z.enum(['local', 'registry', 'plugin']).optional(),
  path: z.string().optional(),
});

// Coding file operations. `path` is the workspace root; `target`/`from`/`to`
// are paths relative to it. The service enforces that they resolve inside the
// root (no traversal) before touching disk.
export const fileCreateSchema = z.object({
  projectSlug: codingProjectSlug,
  path: z.string().min(1),
  target: z.string().min(1),
  type: z.enum(['file', 'directory']),
});

export const fileRenameSchema = z.object({
  projectSlug: codingProjectSlug,
  path: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});

export const fileDeleteSchema = z.object({
  projectSlug: codingProjectSlug,
  path: z.string().min(1),
  target: z.string().min(1),
});
