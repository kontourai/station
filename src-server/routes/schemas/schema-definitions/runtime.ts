import { parseEngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { validateChatInputFileParts } from '@kontourai/station-contracts/chat-attachment';
import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import {
  isSafeToolServerCredentialKey,
  isSafeToolServerId,
  isToolClientMetadataDocumentUrl,
} from '@kontourai/station-contracts/tool';
import { z } from 'zod/v3';
import {
  CHAT_INPUT_MAX_CHARS,
  CHAT_INPUT_TOOL_PART_MAX_CHARS,
  chatInputSize,
  collectChatInputFileParts,
} from '../../../../src-shared/chat-input-limits.js';
import { validateCredentialProfileEnv } from '../../../services/connections/connection-env.js';
import { TASK_BRIEF_MAX_CHARS } from '../../../services/projects/task-brief.js';
import { chatInputLimitRefusals } from '../../../telemetry/metrics.js';

/**
 * The ordinary ambient context bound (4000, as the orchestration seam's own
 * `ambientContext` field) plus a Task brief (epic #4003). The Station engine
 * relays a turn's composed ambient context to this route, and a Session
 * dispatched for a Task carries its brief there on the first turn; at the
 * old 4000 bound that first turn was refused.
 */
const CHAT_AMBIENT_CONTEXT_MAX_CHARS = 4000 + 1 + TASK_BRIEF_MAX_CHARS;

// ACP
export const acpConnectionSchema = z.object({
  id: z
    .string()
    .refine((value) => parseEngineConnectionId(value) !== undefined, {
      message:
        'must be a clean engine identity using lowercase letters, digits, and hyphens',
    })
    // Remote task engine connections own this prefix: their vendor token
    // shares the engine vault, keyed by connection id
    // (docs/decisions/remote-task-engines.md).
    .refine((value) => !value.startsWith('remote-task-'), {
      message:
        'must not start with "remote-task-", which remote task engines use',
    }),
  command: z.string().min(1),
  name: z.string().optional(),
  args: z.array(z.string()).optional(),
  icon: z.string().optional(),
  cwd: z.string().optional(),
  enabled: z.boolean().optional(),
  /**
   * Explicit opt-in (docs/design/connections-onboarding.md §5): ids of
   * Station tool servers to pass through to this connection's ACP sessions.
   * Absent/empty ⇒ off (the default) — see ACPConnectionConfig. Each id is
   * validated with the SAME safety-only rule storage uses
   * (`isSafeToolServerId` — rejects path separators, `.`, `..`, empty, and
   * dangerous object keys), not an aesthetic naming pattern: a legacy on-disk integration id
   * may contain dots/uppercase, and a user must still be able to opt a real,
   * already-installed tool server into passthrough. The array must not
   * contain duplicates. This value ultimately joins into a filesystem path
   * (`config-loader-storage.ts`'s load/save/deleteIntegrationConfig) and is
   * re-validated defensively there too — this schema check is the first
   * line of defense, not the only one.
   */
  provideToolServers: z
    .array(
      z.string().refine(isSafeToolServerId, {
        message: 'must not be empty, ".", "..", or contain a path separator',
      }),
    )
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'provideToolServers must not contain duplicate ids',
    })
    .optional(),
});

/**
 * An edit of one ACP connection: any of its own fields, and the settings it
 * keeps beside them. Only `config.defaultModel` is a setting of an ACP
 * connection; any other key in `config` is dropped, not saved.
 */
export const acpConnectionUpdateSchema = acpConnectionSchema.partial().extend({
  argsClearRequested: z.boolean().optional(),
  config: z.object({ defaultModel: z.string().max(512).optional() }).optional(),
});

const acpProviderIdSchema = z.string().min(1).max(128);
const acpHeaderNameSchema = z
  .string()
  .refine((name) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name), {
    message: 'must be a valid HTTP header name',
  });
const acpBaseUrlSchema = z
  .string()
  .url()
  .max(2_048)
  .refine(
    (value) => {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.username.length === 0 &&
        url.password.length === 0 &&
        url.search.length === 0 &&
        url.hash.length === 0
      );
    },
    {
      message:
        'must be an HTTP(S) base URL without userinfo, query parameters, or a fragment',
    },
  );

export const acpSetProviderSchema = z
  .object({
    providerId: acpProviderIdSchema,
    apiType: z
      .string()
      .min(1)
      .max(128)
      .refine(
        (value) =>
          value.trim() === value &&
          ![...value].some((character) => {
            const code = character.charCodeAt(0);
            return code <= 0x1f || code === 0x7f;
          }),
        {
          message: 'must be a bounded ACP protocol identifier',
        },
      ),
    baseUrl: acpBaseUrlSchema,
    secretHeaderRefs: z
      .record(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/))
      .refine(
        (refs) =>
          Object.keys(refs).every(
            (name) => acpHeaderNameSchema.safeParse(name).success,
          ),
        { message: 'contains an invalid HTTP header name' },
      )
      .optional(),
  })
  .strict();

export const acpDisableProviderSchema = z.object({
  providerId: acpProviderIdSchema,
});

// App-home profiles (archive#896, docs/design/agent-engine-unification.md §6.1's
// overlay model). `includeCredentials` is the explicit opt-in checkbox —
// absent/false ⇒ credentials are never copied (never inferred).
export const appHomeImportRequestSchema = z.object({
  includeCredentials: z.boolean().optional(),
});

// Credential-profile recovery is deliberately management-only: the opaque
// ref selects a Station-owned hashed app-home directory, never a user path.
// Keep this validation aligned with the registry's defensive normalizer so a
// rejected request cannot become a directory name, telemetry attribute, or
// provider argument further down the stack.
const credentialProfileText = (field: 'ref' | 'label') =>
  z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine(
      (value) =>
        ![...value].some((character) => {
          const code = character.charCodeAt(0);
          return code <= 0x1f || code === 0x7f;
        }),
      {
        message: `${field} must not contain control characters`,
      },
    );

export const credentialProfileRefSchema = credentialProfileText('ref').refine(
  (value) => value !== '.' && value !== '..' && !/[\\/]/.test(value),
  { message: 'ref must not be a path' },
);

export const credentialProfileUpsertRequestSchema = z.object({
  ref: credentialProfileRefSchema,
  label: credentialProfileText('label').optional(),
  // #2966: upsert manages ref/label only. An `env` here would otherwise be
  // stripped silently; refuse it and name the route that owns the overlay.
  env: z
    .undefined({
      errorMap: () => ({
        message:
          'env is not accepted here; set it with PUT /api/connections/agent/:id/credential-recovery/profiles/:ref/env (station connections profile-env)',
      }),
    })
    .optional(),
});

export const credentialProfileEnrollmentRequestSchema = z.object({
  enrolled: z.boolean(),
});

// #2966: the overlay is refused whole (never trimmed) when any entry breaks
// the profile-env rules, so the 400 names every offending variable.
//
// Body bound: a valid overlay holds at most 64 values of at most 32,768
// code units each (2 MiB of value text). Compact `{"env":{...}}` JSON adds
// 393 bytes of syntax at 64 entries plus the names, so the 64 KiB headroom
// admits a full-cap overlay only when every value is printable ASCII that
// needs no JSON escaping (no `"`, `\`, or control characters) and the names
// total at most 65,143 bytes. Multi-byte or escaped value text, or pretty-
// printed JSON, can push a near-cap overlay past the bound; it gets a 413
// rather than being read whole. Names have no length cap of their own.
export const CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES =
  64 * 32 * 1024 + 64 * 1024;
export const credentialProfileEnvRequestSchema = z.object({
  env: z.record(z.string(), z.string()).superRefine((env, ctx) => {
    const validation = validateCredentialProfileEnv(env);
    if (validation.ok) return;
    for (const message of validation.violations) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
  }),
});

export const credentialRecoveryPolicyRequestSchema = z.object({
  automatic: z.boolean(),
  allowancePreference: z
    .object({
      windowId: z.string().min(1).max(128),
      minimumRemainingPercent: z.number().finite().min(1).max(100),
    })
    .nullable()
    .optional(),
});

export const credentialProfileImportRequestSchema = z.object({
  includeCredentials: z.boolean().optional(),
});

/** "Continue on <label>" on a usage-limit stop: the profile the person chose. */
export const usageLimitContinueOnRequestSchema = z
  .object({
    profileRef: credentialProfileRefSchema,
    /** The stop the account was offered for; a newer stop refuses it. */
    stopId: z.string().min(1).max(1024),
  })
  .strict();

export const credentialProfileApplyRequestSchema = z.object({
  // Applying a profile sends one bounded provider turn. `true` is a separate
  // literal so omitted/false confirmation never reaches the service seam.
  confirmed: z.literal(true),
  timeoutMs: z.number().int().min(5_000).max(60_000).optional(),
});

// Integrations
const untrustedContentPermissionSchema = z.enum(['ask', 'allow', 'deny']);

export const appResourceSchema = z
  .object({
    action: z.enum(['status', 'read']),
    endpoint: z.string().max(2048),
    uri: z.string().max(2048),
  })
  .strict();

export const integrationSchema = z.object({
  id: z.string().refine(isSafeToolServerId, {
    message:
      'invalid tool-server id: empty, path-like, and dangerous keys (__proto__, constructor, prototype) are not allowed',
  }),
  enabled: z.boolean().optional(),
  disabledTools: z.array(z.string()).optional(),
  kind: z.string().optional(),
  transport: z.enum(['stdio', 'sse', 'streamable-http']).optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  endpoint: z.string().optional(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  /** A glyph or bounded relative local raster path. Remote URLs never render. */
  icon: z.string().max(240).optional(),
  env: z
    .unknown()
    .refine(
      (value) =>
        Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.keys(value).every(isSafeToolServerCredentialKey),
        ),
      {
        message:
          'invalid tool-server env name: empty, path-like, and dangerous keys (__proto__, constructor, prototype) are not allowed',
      },
    )
    .pipe(z.record(z.string(), z.string()))
    .optional(),
  secretEnv: z
    .unknown()
    .refine(
      (value) =>
        Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.keys(value).every(isSafeToolServerCredentialKey),
        ),
      {
        message:
          'invalid tool-server env name: empty, path-like, and dangerous keys (__proto__, constructor, prototype) are not allowed',
      },
    )
    .pipe(z.record(z.string(), z.string()))
    .optional(),
  // `secretEnvRefs` is deliberately absent: raw integration JSON cannot
  // create grants or binding references. The structured operator bind/unbind
  // flow is the only writer.
  removeSecretEnvKeys: z
    .array(z.string().refine(isSafeToolServerCredentialKey))
    .optional(),
  timeouts: z
    .object({
      startupMs: z.number().optional(),
      requestMs: z.number().optional(),
    })
    .optional(),
  healthCheck: z
    .object({
      kind: z.enum(['jsonrpc', 'http', 'command']).optional(),
      path: z.string().optional(),
      intervalMs: z.number().optional(),
    })
    .optional(),
  appResourceUri: z.string().max(2048).url().optional(),
  // #3279: each person connects their own account for this integration.
  credentialOwnership: z
    .object({
      owner: z.literal('principal'),
      allowInstanceFallback: z.boolean().optional(),
    })
    .strict()
    .optional(),
  // #3483: the person's classification and outbound-after-untrusted-content
  // permissions. Change receipts are server-written and never accepted here.
  contentTrust: z.enum(['untrusted', 'trusted']).optional(),
  trustReadOnlyHints: z.boolean().optional(),
  untrustedContentPermissions: z
    .object({
      default: untrustedContentPermissionSchema.optional(),
      tools: z
        .record(
          z.string().min(1).max(200).refine(isSafeToolServerCredentialKey),
          untrustedContentPermissionSchema,
        )
        .refine((tools) => Object.keys(tools).length <= 500)
        .optional(),
    })
    .strict()
    .optional(),
  // `clientSecretRef` is deliberately absent, like `secretEnvRefs`: only the
  // secret-binding routes write it, and a save preserves the existing one.
  oauthClient: z
    .object({
      clientId: z
        .string()
        .trim()
        .min(1)
        .max(512)
        .regex(/^[\x21-\x7e]+$/, 'Client ID must be visible ASCII')
        .optional(),
      issuer: z
        .string()
        .max(2048)
        .refine(isAuthorizationServerIssuer, {
          message:
            'Authorization server must be an HTTPS issuer URL with no credentials, query or fragment',
        })
        .optional(),
      clientMetadataUrl: z
        .string()
        .max(2048)
        .refine(isToolClientMetadataDocumentUrl, {
          message:
            'Client metadata URL must be an HTTPS URL with a path and no credentials or fragment',
        })
        .optional(),
      scopes: z
        .array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/))
        .max(32)
        .optional(),
    })
    .strict()
    .optional(),
});

/** RFC 8414 issuer identifier: HTTPS, no credentials, query or fragment. */
function isAuthorizationServerIssuer(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.includes('?') &&
      !value.includes('#')
    );
  } catch {
    return false;
  }
}

export const integrationUpdateSchema = integrationSchema.partial().extend({
  /** The `revision` the page was shown; a save over a newer one is refused. */
  expectedRevision: z.string().max(128).optional(),
});

export const integrationEnabledSchema = z.object({
  enabled: z.boolean(),
  executionReview: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export const integrationToolsApplySchema = z.object({
  disabledTools: z.array(z.string()),
});

// Agent tools
export const addToolSchema = z.object({
  toolId: z.string().min(1),
  /** Set only when the Agent has no loading preference yet. */
  mcpLoading: z.enum(['on-demand', 'always']).optional(),
});
export const updateAllowedSchema = z.object({ allowed: z.array(z.string()) });
// Unattended exact-tool grants (archive#2037). The HTTP boundary rejects blank
// values early; the store repeats the same validation for direct callers.
export const unattendedGrantMutationSchema = z.object({
  principalKey: z.string().trim().min(1),
  toolName: z.string().trim().min(1),
});

// Invoke
export const MODEL_SELECTOR_MAX_LENGTH = 512;
export const modelSelectorSchema = z
  .string()
  .min(1)
  .max(MODEL_SELECTOR_MAX_LENGTH);

// archive#2807: the turn-starting text fields on the invoke routes derive
// their size bound from the same declared prompt maximum as chatSchema below.
// Tool-carried text (a tool part's `input`/`output`) is sized against its own
// declared budget, CHAT_INPUT_TOOL_PART_MAX_CHARS, inside chatSchema — two
// budgets, two constants, both declared in src-shared/chat-input-limits.ts.
export const invokeSchema = z.object({
  input: z.string().max(CHAT_INPUT_MAX_CHARS),
  model: modelSelectorSchema.optional(),
  tools: z.array(z.string()).optional(),
  schema: z.any().optional(),
});

export const invokeStreamSchema = z.object({
  prompt: z.string().max(CHAT_INPUT_MAX_CHARS),
  model: modelSelectorSchema.optional(),
  tools: z.array(z.string()).optional(),
  maxSteps: z.number().int().nonnegative().optional(),
  schema: z.any().optional(),
});

export const toolApprovalSchema = z.object({ approved: z.boolean() });

export const globalInvokeSchema = z.object({
  visual: z
    .object({
      mode: z.enum(['ask', 'guide']),
      frames: z
        .array(
          z
            .string()
            .max(700_000)
            .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/),
        )
        .min(1)
        .max(4),
    })
    .strict()
    .optional(),
  prompt: z.string().max(CHAT_INPUT_MAX_CHARS),
  schema: z.any().optional(),
  tools: z.array(z.string()).optional(),
  maxSteps: z.number().int().nonnegative().optional(),
  model: modelSelectorSchema.optional(),
  structureModel: modelSelectorSchema.optional(),
  system: z.string().max(CHAT_INPUT_MAX_CHARS).optional(),
});

// Chat
export const chatSchema = z.object({
  // archive#2807: refuse an oversized prompt at the validate() boundary,
  // before any provider/engine work. The message names the actual size AND
  // the limit so a client can compute the overage without guessing. Sizing
  // handles every accepted shape and FAILS CLOSED on unrecognized ones (see
  // chatInputSize); `z.any()`'s permissive passthrough is otherwise
  // unchanged. Refusals are counted (chatInputLimitRefusals) so how often
  // the bound fires is observable.
  input: z.any().superRefine((value, ctx) => {
    const size = chatInputSize(value);
    if (!size.recognized) {
      chatInputLimitRefusals.add(1, { reason: 'unrecognized_shape' });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Message shape is not recognized, so its size cannot be verified (refused). Send input as a plain string, or as an array of messages carrying text in parts[] or content.',
      });
      return;
    }
    if (size.length > CHAT_INPUT_MAX_CHARS) {
      chatInputLimitRefusals.add(1, { reason: 'over_limit' });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Message is ${size.length} characters, which is ${
          size.length - CHAT_INPUT_MAX_CHARS
        } over the ${CHAT_INPUT_MAX_CHARS}-character limit.`,
      });
      return;
    }
    // archive#2830: tool-carried text gets its own budget, not the authored
    // limit — machine-generated payloads are legitimately larger than a
    // hand-typed prompt. Same fail-closed traversal, second declared
    // constant; without this check a recognized tool part measured zero.
    if (size.toolPayloadLength > CHAT_INPUT_TOOL_PART_MAX_CHARS) {
      chatInputLimitRefusals.add(1, { reason: 'tool_payload_over_limit' });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Tool-part text is ${size.toolPayloadLength} characters, which is ${
          size.toolPayloadLength - CHAT_INPUT_TOOL_PART_MAX_CHARS
        } over the ${CHAT_INPUT_TOOL_PART_MAX_CHARS}-character limit.`,
      });
      return;
    }
    // archive#2828: the size guard above deliberately excludes file-part
    // `url`s, which left inline attachments on THIS route bounded only by the
    // 22 MiB whole-body cap — a 20 MB base64 data URL measured 0 characters
    // and was admitted. The orchestration seam already applied these limits;
    // this route applies the same ones, from the same constants, over the
    // same traversal.
    const attachments = collectChatInputFileParts(value);
    if (!attachments.recognized) {
      chatInputLimitRefusals.add(1, { reason: 'unrecognized_shape' });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Message shape is not recognized, so its attachments cannot be verified (refused).',
      });
      return;
    }
    const attachmentError = validateChatInputFileParts(attachments.parts);
    if (attachmentError) {
      chatInputLimitRefusals.add(1, { reason: 'attachment_rejected' });
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: attachmentError });
    }
  }),
  // Ambient, model-facing context (timezone, attached files, …) composed into
  // the model input server-side; never part of the persisted user turn.
  ambientContext: z.string().max(CHAT_AMBIENT_CONTEXT_MAX_CHARS).optional(),
  options: z
    .object({ model: modelSelectorSchema.optional() })
    .passthrough()
    .optional(),
  projectSlug: z.string().optional(),
});

// Feedback
export const rateSchema = z.object({
  agentSlug: z.string().optional(),
  messagePreview: z.string().max(10000).optional(),
  expectedSessionId: z.string().min(1).max(512).optional(),
  expectedTurnId: z.string().min(1).max(512).optional(),
  target: z.never().optional(),
  messageIndex: z.number().int().min(0),
  rating: z.enum(['thumbs_up', 'thumbs_down']),
  conversationId: z.string().optional(),
  reason: z.string().optional(),
});

/**
 * An OpenAI-compatible connection is nothing without the server it talks to.
 * A save with no address used to persist a record that listings marked as
 * missing a prerequisite while capability lookups (the Knowledge embedding
 * connection among them) still selected it, because they read `enabled` and
 * `capabilities`, not readiness. Refusing the write here covers create and
 * update on both connection routes; an update that turns the connection off
 * is the one exception (see refuseMissingAddressUnlessTurnedOff).
 */
const CONNECTION_ADDRESS_REQUIRED_CODE = 'connection_address_required';
const CONNECTION_ADDRESS_REQUIRED_MESSAGE =
  'A server URL is required to save this connection.';

type ConnectionAddressInput = {
  type: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
};

function refuseMissingOpenAICompatAddress(
  data: ConnectionAddressInput,
  ctx: z.RefinementCtx,
) {
  // The same judgement the lookups use to skip a record, so what a save
  // refuses and what a lookup passes over cannot drift apart.
  if (data.type !== 'openai-compat' || isConnectionUsable(data)) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ['config', 'baseUrl'],
    message: CONNECTION_ADDRESS_REQUIRED_MESSAGE,
    params: { code: CONNECTION_ADDRESS_REQUIRED_CODE },
  });
}

/**
 * An update that leaves the connection turned off needs no address, so a
 * record saved before addresses were required can be turned off without
 * inventing one. Only an explicit `enabled: false` qualifies: turning it on,
 * an update that omits `enabled`, and every create still need the address.
 */
function refuseMissingAddressUnlessTurnedOff(
  data: ConnectionAddressInput,
  ctx: z.RefinementCtx,
) {
  if (data.enabled === false) return;
  refuseMissingOpenAICompatAddress(data, ctx);
}

/** `validate()` refusal that names the missing address instead of "Validation failed". */
export function connectionAddressRefusal(issues: z.ZodIssue[]) {
  const missing = issues.find(
    (issue) =>
      issue.code === z.ZodIssueCode.custom &&
      issue.params?.code === CONNECTION_ADDRESS_REQUIRED_CODE,
  );
  return missing
    ? { code: CONNECTION_ADDRESS_REQUIRED_CODE, error: missing.message }
    : undefined;
}

// Provider
const providerFields = z.object({
  type: z.string().min(1),
  name: z.string().min(1),
  config: z.record(z.any()),
  enabled: z.boolean().optional(),
  capabilities: z.array(z.string()).optional(),
});

export const providerSchema = providerFields.superRefine(
  refuseMissingOpenAICompatAddress,
);

export const providerUpdateSchema = providerFields.superRefine(
  refuseMissingAddressUnlessTurnedOff,
);

const BEDROCK_AUTH_MODES = ['chain', 'profile', 'api-key'] as const;

const connectionFields = z.object({
  id: z.string().optional(),
  kind: z.enum(['model', 'agent', 'runtime']),
  type: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  config: z.record(z.any()),
  enabled: z.boolean(),
  capabilities: z.array(z.string()),
  status: z
    .enum(['ready', 'degraded', 'missing_prerequisites', 'disabled', 'error'])
    .optional(),
  prerequisites: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        status: z.enum(['installed', 'missing', 'error']),
        category: z.enum(['required', 'optional']),
        source: z.string().optional(),
        installGuide: z
          .object({
            steps: z.array(z.string()),
            commands: z.array(z.string()).optional(),
            links: z.array(z.string()).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  lastCheckedAt: z.string().nullable().optional(),
});

// Bedrock's auth-mode discriminant (docs/design/connections-onboarding.md
// §3.1) is enforced here, not just at the credential-resolution helper: a
// save must never persist a mode with its required field missing, which
// would otherwise silently resolve to the default credential chain later
// (HIGH-2, review fix round). `config` stays a generic `z.record` for
// every other connection type — this refinement only fires for `bedrock`.
function refuseIncompleteBedrockAuth(
  data: z.infer<typeof connectionFields>,
  ctx: z.RefinementCtx,
) {
  if (data.type !== 'bedrock') return;
  const authMode = data.config?.authMode;
  if (authMode === undefined) return;
  if (
    !BEDROCK_AUTH_MODES.includes(
      authMode as (typeof BEDROCK_AUTH_MODES)[number],
    )
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['config', 'authMode'],
      message: `Bedrock authMode must be one of: ${BEDROCK_AUTH_MODES.join(', ')}.`,
    });
    return;
  }
  if (authMode === 'profile') {
    const profile = data.config?.profile;
    if (typeof profile !== 'string' || profile.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['config', 'profile'],
        message: 'A named AWS profile is required when authMode is "profile".',
      });
    }
  }
  if (authMode === 'api-key') {
    const apiKey = data.config?.apiKey;
    if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['config', 'apiKey'],
        message: 'A Bedrock API key is required when authMode is "api-key".',
      });
    }
  }
}

const API_FORMAT_CHOICES = ['detect', 'openai', 'anthropic'] as const;

/**
 * The API format of an OpenAI-compatible address is one of three choices: left
 * to a check to detect, or named by the person. Nothing else is stored under
 * the name.
 */
function refuseUnknownApiFormat(
  data: z.infer<typeof connectionFields>,
  ctx: z.RefinementCtx,
) {
  if (data.type !== 'openai-compat') return;
  const choice = data.config?.apiFormat;
  if (
    choice !== undefined &&
    !API_FORMAT_CHOICES.includes(choice as (typeof API_FORMAT_CHOICES)[number])
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['config', 'apiFormat'],
      message: `The API format must be one of: ${API_FORMAT_CHOICES.join(', ')}.`,
    });
  }
}

export const connectionSchema = connectionFields
  .superRefine(refuseMissingOpenAICompatAddress)
  .superRefine(refuseIncompleteBedrockAuth)
  .superRefine(refuseUnknownApiFormat);

export const connectionUpdateSchema = connectionFields
  .superRefine(refuseMissingAddressUnlessTurnedOff)
  .superRefine(refuseIncompleteBedrockAuth)
  .superRefine(refuseUnknownApiFormat);

// Conversation context
export const contextActionSchema = z.object({
  action: z.string().min(1),
  // archive#2830 finding: `add-system-message` writes this into the
  // transcript as a user message (`[SYSTEM_EVENT] …`), so the next turn
  // carries it as model-facing text — an unbounded `content` here was an
  // entry path into agent turns that bypassed every chat bound. Same
  // authored-text budget, same declared constant.
  content: z.string().max(CHAT_INPUT_MAX_CHARS).optional(),
});
