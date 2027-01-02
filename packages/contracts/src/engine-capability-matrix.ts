import {
  type EngineConnectionId,
  type EngineId,
  parseEngineId,
  engineId as toEngineId,
} from './agent-identity.js';
import { engineDisplayLabel } from './engine-display.js';
import type {
  AttachedSessionSourceMetadata,
  ProviderDurabilityProfile,
} from './provider.js';

/**
 * The honest, single-source capability
 * matrix per engine (docs/design/agent-engine-unification.md §4.1). This is
 * the editor's truth AND the session-delivery truth: `sessionDeliveryChannels`
 * below derives `session-agent-resolution.ts`'s per-provider delivery map
 * from this same data, so the two surfaces cannot diverge (§5's
 * single-source-of-truth requirement).
 *
 * Cells are honest about what actually ships today, not what a wire channel
 * theoretically supports — e.g. codex's `systemPrompt` is `unsupported`
 * even though `developerInstructions` is a confirmed wire param, because
 * there is no version/capability signal to gate sending it on safely (see
 * that cell's own comment below). Entries move from `unsupported` to
 * `session`/`native` as support lands; see the
 * `docs/design/agent-engine-unification.md` §9 status table. Claude's
 * `toolServers` cell has the same shape (archive#895 → archive#1157): the
 * SDK's `mcpServers` channel existed but was unwired until archive#1157
 * wired it in `claude-adapter.ts buildOptions`. Codex's `toolServers` cell
 * (archive#1195) is the same, on the `wire` channel:
 * `codex-mcp-passthrough.ts` wires per-session
 * `-c mcp_servers.<id>....` overrides into the `codex app-server` spawn
 * argv (`codex app-server`'s own `-c`/`--config` session-layer overrides
 * — verified against codex-cli 0.145.0 — apply per-process-invocation
 * with no version/capability-signal ambiguity, unlike the `systemPrompt`
 * `developerInstructions` cell below).
 */

export type DeliveryChannel =
  // Crosses to an external, less-trusted process that spawns its own MCP
  // children (ACP: the connected agent app, e.g. Kiro; Codex: `codex
  // app-server`, an external app-server process that manages
  // its OWN outbound MCP connections — station never gets to
  // intercept or supply that connection's env). A tool server's `env` must
  // never cross this channel (see acp-mcp-passthrough.ts /
  // codex-mcp-passthrough.ts).
  | 'wire'
  // The engine spawns its MCP servers itself, IN Station's own server
  // process (Claude Agent SDK's `mcpServers` option — no external app in
  // between). Distinct from 'wire' specifically so a security-boundary
  // decision (which channel may reconstruct env for the
  // built-in station-control server) can key on this real property
  // instead of a hardcoded per-engine id check.
  | 'subprocess'
  | 'app-home'
  | 'workspace-overlay'
  | 'flag'
  // Ordinary turn text, not a system-prompt field: the `instructionsInFirstTurn`
  // capability's only channel. The engine never sees anything resembling a
  // system prompt — Station prepends the authored prompt into the FIRST
  // turn's already-composed model input (orchestration's ambientContext
  // choke point) and every later turn on the same session is unchanged.
  | 'first-turn'
  // Also ordinary turn text: Station fills in the person's command (an
  // Agent's `commands` entry, or a skill called with `/`) and sends the
  // finished text as the message. The `commands` capability's channel.
  | 'message-text';

/**
 * Which SAFE, non-secret-crossing mechanism (if any) this
 * engine's delivery layer uses to make the canonical BUILT-IN
 * `station-control` server actually work, despite the resolver's blanket
 * secret-boundary-env rule (session-agent-resolution.ts) rejecting its
 * persisted `ToolDef.env` (`STATION_API_BASE`/`STATION_PORT`) on every
 * channel by default. This is deliberately a NAMED, per-engine, opt-in
 * capability — not a broadened env exemption — so the resolver's exemption
 * check can key on the matrix (single source of truth) instead of a
 * hardcoded per-engine id. A cell that leaves this `undefined` keeps
 * rejecting the built-in server exactly like any other env-bearing tool
 * server — no exemption, no substitution channel. Every engine with a
 * `session` toolServers cell names a mechanism, so `undefined`
 * is the shape a NEW engine class starts in, not a live engine's answer.
 * Note that naming a mechanism is not the same as being able to use it: a
 * `basis: 'runtime_observation'` mechanism (below) is a policy the
 * delivering adapter must still verify per connection.
 *
 * - `'env'` — Claude (subprocess channel): the credential rides the actual
 *   spawn env, safe because the Claude Agent SDK spawns the MCP child
 *   itself inside Station's own process (see
 *   `claude-mcp-passthrough.ts`'s header comment).
 * - `'url-token'` — retained legacy wire delivery. The URL contains a scoped
 *   bearer, so possession is bearer-exposed rather than bound.
 * - `'http-header-token'` — Codex's private thread/start, thread/resume and
 *   thread/fork JSON-RPC configuration carries a header-only bearer. ACP
 *   carries it in its declared HTTP MCP header field, but only after its live
 *   initialize handshake advertises HTTP MCP support. Both are delegated
 *   custody: moving a credential off argv does not prove connection binding.
 *
 * ## Why this is an object with a `basis`, not a bare string
 *
 * The two shipped mechanisms are *statically* true of their engine: Claude's
 * SDK owns the MCP child, Codex's private thread configuration accepts
 * HTTP headers. Neither varies per connection, so their basis is
 * `'declared'` — a reviewed, permanent property of the engine class.
 *
 * ACP's HTTP MCP transport is NOT statically knowable: it is an optional,
 * capability-negotiated property of THE CONNECTED CLI, advertised (or not)
 * at `initialize` via `agentCapabilities.mcpCapabilities.http`. OpenCode
 * advertises it; gemini-cli 0.4.0 did not; Kiro 2.16.0 does (both of its
 * engines). None of those three facts can be
 * written into this cell: the same Station connection points at whatever
 * binary is on disk today, so a CLI upgrade or a swapped command changes
 * the answer with no matrix change at all. So
 * the cell can honestly declare only the POLICY — "a reviewed mechanism
 * exists, and using it requires a live runtime observation of this specific
 * subject" — while the evidence lives on the connection.
 *
 * `basis: 'runtime_observation'` is deliberately the underscore spelling: it
 * is `@kontourai/surface`'s own `EvidenceType` member, consumed rather than
 * re-worded, so the vocabulary cannot silently fork from the spec that
 * defines the declared-vs-observed distinction
 * (`conformance/sf-runtime-observation-required.json`: a claim whose policy
 * names `requiredEvidence: ["runtime_observation"]` stays unverified until a
 * live observation is recorded, and the status is then DERIVED, never
 * stored). `packages/contracts` has no dependency on `@kontourai/surface`
 * and must not gain one for a string literal; instead a type-level
 * assignability test in the station tree (which does depend on surface) pins
 * `basis` ⊆ `'declared' | EvidenceType`. See
 * `src-server/services/orchestration/__tests__/engine-capability-basis-vocabulary.test.ts`.
 *
 * Note what this is NOT: there is no `negotiated: true` marker and no stored
 * status. A marker is a label; the spec defines a derivation. The third
 * capability state lives in `engineControlPlaneCapability`'s CODOMAIN, not
 * in the matrix.
 */
export type BuiltinStationControlDelivery =
  | { mechanism: 'env'; basis: 'declared' }
  | { mechanism: 'url-token'; basis: 'declared' }
  | { mechanism: 'http-header-token'; basis: 'declared' }
  | {
      mechanism: 'http-header-token';
      basis: 'runtime_observation';
      /**
       * The observed fact that verifies the claim for ONE connection: a live
       * `initialize` handshake advertising `mcpCapabilities.http`. Named on
       * the cell so the policy says WHICH evidence it requires, the way
       * `VerificationPolicy.requiredEvidence` does in the spec.
       */
      observation: 'acp-mcp-http';
    }
  | {
      mechanism: 'http-header-token';
      basis: 'runtime_observation';
      /**
       * #6067. `muse-session-mcp`: this `muse serve` host's `initialize`
       * granted `sessionMcp`. `copilot-session-mcp`: the Copilot runtime
       * listed the server as configured for the session it just created.
       */
      observation: 'muse-session-mcp' | 'copilot-session-mcp';
      /**
       * The adapter delivers one thing: a session's default orchestration
       * tools (`STATION_DEFAULT_ORCHESTRATION_TOOLS`), on a credential held
       * to that list. It delivers no authored tool server and never the
       * whole Station Control server, so the engine cannot run the built-in
       * assistant or a coordinator ({@link engineControlPlaneCapability} is
       * `chat-only`) and an Agent's own tool servers stay undeliverable
       * ({@link deliversAuthoredToolServers}).
       */
      scope: 'default-tools';
    };

export type CapabilityDelivery =
  | { state: 'native' }
  | {
      state: 'session';
      channel: DeliveryChannel;
      builtinStationControlDelivery?: BuiltinStationControlDelivery;
    }
  | { state: 'unsupported' };

/** The managed Station-only pre-tool seams external adapters must not call. */
export const STATION_PRE_TOOL_POLICY_SEAMS = [
  'beforeToolCall',
  'checkToolCall',
] as const;

/**
 * The Station-owned pre-tool blocking and grant chain. It is deliberately
 * narrower than every policy Station may report: configuration, quality, and
 * uniform-stop gates can run after a tool request or at a different lifecycle
 * boundary. This declaration says only whether Station can block or grant an
 * engine's tool request before the engine executes it.
 *
 * This is distinct from `toolServers`: delivering an MCP server does not imply
 * intercepting calls it subsequently makes.
 */
export type ToolPolicyDelivery =
  | {
      state: 'native';
      /** Station owns the complete pre-tool blocking/grant dispatch. */
      evidence: 'beforeToolCall';
    }
  | {
      state: 'partial';
      /** Native callback Station uses for the engine-owned interactive prompt. */
      permissionHook: 'canUseTool' | 'requestPermission';
      /** Native pre-dispatch hook when Station can block before the engine runs. */
      preToolHook?: 'PreToolUse';
      /** The demonstrably delivered portion of the Station pre-tool chain. */
      evidence: 'tools.autoApprove' | 'sharedStagedPolicy';
      /** Present when the engine, rather than Station, supplies tool identity. */
      toolIdentity?: 'self-reported';
      /** Display-safe boundary on when the native callback is observable. */
      coverageLimit?: string;
      /** Adapter module name, used by the conformance tripwire. */
      adapterModule: string;
    }
  | {
      state: 'unsupported';
      /** Known adapter module, if this is a declared engine rather than unknown. */
      adapterModule?: string;
      /** A separate pre-dispatch path available only on eligible preview sessions. */
      boundToolPreview?: {
        id: 'codex-bound-browser-device-tools';
        hook: 'approveBoundTool';
        coverageLimit: string;
      };
    };

export type ExternalToolPolicyDelivery =
  | Extract<ToolPolicyDelivery, { state: 'partial' }>
  | (Extract<ToolPolicyDelivery, { state: 'unsupported' }> & {
      adapterModule: string;
    });

function hasExternalToolPolicyAdapter(
  delivery: ToolPolicyDelivery,
): delivery is ExternalToolPolicyDelivery {
  return (
    delivery.state === 'partial' ||
    (delivery.state === 'unsupported' &&
      typeof delivery.adapterModule === 'string')
  );
}

/**
 * How an engine carries a chat image attachment to the model it runs
 * (archive#3344). Two distinct mechanisms ship today, and the difference is
 * load-bearing enough to name rather than collapse into a boolean:
 *
 * - `'native-content'` — the adapter serializes the decoded bytes into the
 *   engine's OWN protocol content block (Anthropic
 *   `{type:'image',source:{type:'base64'}}` in `claude-adapter.ts`, a
 *   `{type:'image',url:'data:...'}` turn input in `codex-adapter.ts`, an ACP
 *   `ContentBlock` in `acp-adapter.ts`).
 * - `'relay-multipart'` — Station's own engine has no external protocol: the
 *   `station-agent` adapter relays the attachment back through
 *   `POST /api/agents/:slug/chat` as an AI-SDK `{type:'file', url, mediaType}`
 * part, and `convertToModelMessages` produces the model's image part
 * (archive#1885).
 */
export type ImageInputChannel = 'native-content' | 'relay-multipart';

/**
 * The declared per-engine answer to "can a pasted image reach this model?".
 *
 * This exists because the composer used to INFER it. `modelSupportsAttachments`
 * was `selectedModelSupportsImages || runtimeConnection.capabilities.includes(
 * 'image-input') || agent.supportsAttachments`, and each of those three terms
 * is false for an ordinary Station-engine chat: the model catalog is the
 * Bedrock `ListFoundationModels` projection (empty without AWS credentials),
 * an unbound Station agent has no engine connection to read capabilities off,
 * and `supportsAttachments` has no producer anywhere in the server. So the
 * composer refused every pasted image on the exact engine whose relay was
 * built to carry them.
 *
 * `basis` follows this module's existing declared-vs-observed vocabulary (see
 * `BuiltinStationControlDelivery`): `'declared'` is a permanent property of
 * the engine class, while `'runtime_observation'` means the engine class has
 * the mechanism but a given CONNECTION must still prove it — ACP's
 * `agentCapabilities.promptCapabilities.image` is negotiated at `initialize`
 * by whatever CLI is on disk, and `acp-adapter.ts` refuses the send when the
 * live handshake did not advertise it. The composer treats
 * `'runtime_observation'` as attachable (the connection probably can) and
 * lets that adapter's refusal be the honest authority; it is an error the
 * user sees, never a silent drop.
 */
export type ImageInputDelivery =
  | {
      state: 'unsupported';
      /** Shown verbatim at paste time, so the refusal names a real reason. */
      reason: string;
    }
  | {
      state: 'session';
      channel: ImageInputChannel;
      basis: 'declared' | 'runtime_observation';
    };

/**
 * What the engine's own BUILT-IN toolbox is, as far as
 * anything derives it. Three states, because three different facts exist:
 *
 * - `station-configured`: the Station engine has no built-in toolbox of its
 *   own — an agent runs exactly the tools its Station configuration
 *   supplies.
 * - `documented`: the engine ships a known built-in toolset, and Station has
 *   observed its tool identity at a real seam. `categories` names only what
 *   the cited evidence supports; `evidence` says where that observation
 *   lives, per this file's evidence-first rule.
 * - `unenumerated`: the engine runs its own tools and Station has NO
 *   derivation for what they are (custom/ACP engines are whatever the
 *   connected CLI brings; muse demonstrably RUNS tools — its stream emits
 *   `tool.completed` — but nothing enumerates which). A surface rendering
 *   this state must say Station cannot enumerate the toolbox, never guess.
 */
export type BuiltInToolCategory = 'shell' | 'file-read' | 'file-edit';
export type BuiltInToolsCell =
  | { state: 'station-configured' }
  | {
      state: 'documented';
      categories: readonly BuiltInToolCategory[];
      /** Where the observation lives — an adapter seam or its test. */
      evidence: string;
    }
  | { state: 'unenumerated' };

/**
 * Whether Station has a WIRED path to disable specific
 * built-in tools on this engine. The rule: a disable control may
 * only ever ship where this cell names a real enforcement path; an engine at
 * `none` gets NO control, because a switch wired to nothing is the
 * label-without-derivation defect. NO external engine has
 * a wired per-tool disable:
 *
 * - claude: `claude-adapter.ts buildOptions` passes the SDK's
 *   `disallowedTools` only for an Agent's MCP tool selection and to keep
 *   the `Artifact` tool off while `claudeArtifactsEnabled` is off. Nothing
 *   carries a per-built-in-tool disable from a person to it, so no control
 *   is wired (the same actually-ships-today rule as codex's `systemPrompt`
 *   cell above).
 * - codex: `approvalPolicy`/`sandbox` knobs (codex-approval-mode.ts) are
 *   MODE-level gates over execution, not per-tool disables.
 * - muse / acp / unknown: no channel exists at all.
 */
export type BuiltInToolControlCell =
  | { state: 'station-owned' }
  | { state: 'none'; note?: string };

/** Shared current limits. None of these cells authorizes automatic effect replay. */
export const EXTERNAL_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  steerPlacement: {
    state: 'none',
    detail: 'Additional input cannot join a running turn.',
  },
  crashContinuation: {
    state: 'none',
    detail: 'A running turn cannot continue after a Station restart.',
  },
  toolReplay: {
    state: 'none',
    detail: 'Interrupted tool calls are not automatically replayed.',
  },
  pendingApprovals: {
    state: 'none',
    detail: 'Pending approvals do not survive an engine restart.',
  },
  contextCarriage: {
    state: 'emulated',
    history: 'seed',
    detail:
      'Station can supply context as text; delivery is not acknowledged across restarts.',
  },
  fork: { state: 'none', detail: 'No native conversation fork is declared.' },
  compaction: {
    state: 'none',
    owner: 'engine',
    detail:
      'The engine owns compaction; Station does not checkpoint it for recovery.',
  },
  partialOutput: {
    state: 'emulated',
    detail:
      'Station keeps observed output; partial output is not a completed answer.',
  },
  usage: {
    state: 'emulated',
    detail:
      'Usage is engine-reported when available; missing usage remains unknown.',
  },
};

export const STEERING_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  ...EXTERNAL_ENGINE_DURABILITY,
  steerPlacement: {
    state: 'native',
    detail:
      'Additional input joins through the engine’s live steering channel; placement is engine-defined.',
  },
};

export const ACP_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  ...EXTERNAL_ENGINE_DURABILITY,
  steerPlacement: {
    state: 'emulated',
    boundary: 'engine-defined',
    detail:
      'Steering cancels the active prompt, waits for its answer, and continues the same task with the additional instruction.',
  },
};

export const STATION_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  ...EXTERNAL_ENGINE_DURABILITY,
  steerPlacement: {
    state: 'emulated',
    boundary: 'station-observed',
    detail:
      'Held until Station observes a post-tool boundary, otherwise the next turn boundary.',
  },
  compaction: {
    state: 'none',
    owner: 'station',
    detail:
      'Station owns context management, but compaction is not a crash-recovery checkpoint.',
  },
  contextCarriage: {
    state: 'emulated',
    history: 'station-memory',
    detail:
      'Station supplies conversation history; mid-turn recovery and delivery acknowledgement are unavailable.',
  },
  fork: {
    state: 'emulated',
    detail:
      'A new conversation receives replayed history rather than a native fork.',
  },
};

/**
 * A remote task keeps running at the vendor whatever Station does: Station
 * recovers nothing itself, and the vendor keeps the work and its context.
 */
export const REMOTE_TASK_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  steerPlacement: {
    state: 'none',
    detail: 'A follow-up is a new turn; a running remote task is not steered.',
  },
  crashContinuation: {
    state: 'none',
    detail: 'The task keeps running at the vendor; Station only catches up.',
  },
  toolReplay: { state: 'none', detail: 'No tool runs on this host.' },
  pendingApprovals: { state: 'none', detail: 'No Station approval is opened.' },
  contextCarriage: {
    state: 'none',
    detail: 'The vendor keeps the task context; Station sends only messages.',
  },
  fork: { state: 'none', detail: 'A remote task cannot be forked.' },
  compaction: {
    state: 'none',
    owner: 'engine',
    detail: 'The vendor manages its own context.',
  },
  partialOutput: {
    state: 'none',
    detail:
      'Station stores messages the vendor has finished, not partial text.',
  },
  usage: {
    state: 'none',
    detail: "Usage is reported in the vendor's own unit, not as tokens.",
  },
};

export const UNKNOWN_ENGINE_DURABILITY: ProviderDurabilityProfile = {
  ...EXTERNAL_ENGINE_DURABILITY,
  compaction: {
    state: 'none',
    owner: 'unknown',
    detail:
      'Compaction ownership and recovery have not been established for this engine.',
  },
  contextCarriage: {
    state: 'none',
    detail: 'Context delivery has not been established for this engine.',
  },
  partialOutput: {
    state: 'none',
    detail:
      'Partial-output persistence has not been established for this engine.',
  },
  usage: {
    state: 'none',
    detail: 'Usage reporting has not been established for this engine.',
  },
};

export interface EngineCapabilityMatrix {
  engineId: EngineId;
  durability: ProviderDurabilityProfile;
  /** Independent native child from an external transcript, never control of its original process. */
  externalSessionContinuation?:
    | {
        state: 'native';
        basis: 'declared';
        boundary?: 'completed-turn';
        requiresSourceAffinity?: boolean;
      }
    | { state: 'unsupported'; reason: string };
  systemPrompt: CapabilityDelivery;
  /**
   * archive#895 wave C: the fallback for an authored prompt when
   * `systemPrompt` has no native channel this wave. NEVER labeled
   * `systemPrompt` — the engine receives nothing resembling a system-prompt
   * field; the authored prompt is prepended into the session's first turn as
   * ordinary text (`orchestration-service.ts`'s ambientContext choke point,
   * `session-agent-resolution.ts` stamps the pending receipt). A cell may be
   * `'session'` here only when `systemPrompt` above is NOT `'session'` for
   * the same engine — an engine with a native channel never needs the
   * fallback (see the module's own cross-check test). `'unsupported'` is the
   * correct answer for an engine with no ordinary turn-text channel at all,
   * not merely one that already has a better one.
   */
  instructionsInFirstTurn: CapabilityDelivery;
  toolServers: CapabilityDelivery;
  skills: CapabilityDelivery;
  commands: CapabilityDelivery;
  modelSelection: CapabilityDelivery & {
    /** Explicit false keeps an existing conversation's model picker closed. */
    overridePerTurn?: boolean;
  };
  /** The declared pre-tool blocking/grant boundary; see `ToolPolicyDelivery`. */
  toolPolicy: ToolPolicyDelivery;
  /** Whether a pasted image reaches the model; see `ImageInputDelivery`. */
  imageInput: ImageInputDelivery;
  /** Whether a running turn accepts additional user input through a real engine channel. */
  midTurnSteer: boolean;
  /** The engine's own built-in toolbox, as derived. */
  builtInTools: BuiltInToolsCell;
  /** Whether a per-tool disable path is WIRED today. */
  builtInToolControl: BuiltInToolControlCell;
  /** What the engine REPORTS about its own subagents; see `SubagentObservabilityCell`. */
  subagentObservability: SubagentObservabilityCell;
  /** Whether Station can ACT on one of those subagents today; see `SubagentControlCell`. */
  subagentControl: SubagentControlCell;
}

/**
 * The signals an engine emits about subagents it spawned itself. This is the
 * engine's report, not Station's rendering: a `declared` cell says the wire
 * carries these facts, never that a client shows them.
 *
 * - `lifecycle` — the subagent's start and terminal state.
 * - `progress` — a running status line while it works.
 * - `usage` — token/tool/duration accounting for the subagent alone.
 * - `result` — its returned output, or a handle to the full transcript.
 * - `nesting` — a depth or parent id distinguishing a child from a sibling.
 */
export type SubagentSignal =
  | 'lifecycle'
  | 'progress'
  | 'usage'
  | 'result'
  | 'nesting';

export type SubagentObservabilityCell =
  | { state: 'none'; reason: string }
  | {
      state: 'declared';
      signals: readonly SubagentSignal[];
      /** The observed wire facts backing the claim, named so it can be re-checked. */
      evidence: string;
      /** Adapter module that maps them, used by the conformance tripwire. */
      adapterModule: string;
      /**
       * Set when only some connections of this engine report (the adapter
       * decides per connection, at session start). A session this process
       * has not seen report then reads `not-reported` with this reason,
       * never "nothing running".
       */
      perConnection?: { unobservedReason: string };
    };

/**
 * How a subagent is INVOKED, which is the distinction a single boolean loses.
 *
 * `client-request` means Station can address the subagent directly and expect
 * the engine to act. `model-tool` means only the engine's own model can invoke
 * it — Station may put text in front of the model, but cannot make it happen,
 * so a control wired to `model-tool` would be a button that sometimes does
 * nothing.
 */
export type SubagentInvocation = 'client-request' | 'model-tool';

export type SubagentActionCell =
  | { state: 'unsupported'; reason: string }
  | {
      state: 'available';
      invocation: SubagentInvocation;
      /** Whether the action reaches one subagent, its turn, or the whole session. */
      scope: 'per-task' | 'turn' | 'session';
      evidence: string;
      /**
       * #2486: this action has no softer path — invoking it also ends the
       * reporting session's own active turn (the engine offers nothing that
       * stops one subagent while leaving the turn running). Absent/false
       * means the action is scoped exactly to what `scope` says. A client
       * rendering this control's copy reads this flag rather than assuming
       * every engine's stop behaves the same way.
       */
      endsParentTurn?: boolean;
    };

/**
 * Whether Station can act on an engine's subagent TODAY.
 *
 * Deliberately separate from `subagentObservability`, exactly as
 * `builtInToolControl` is separate from `builtInTools`: an engine offering a
 * stop mechanism is not the same claim as Station having wired one, and this
 * cell answers only the second. A `wired` cell is what a client may render a
 * control from — `none` gets no control, because a switch wired to nothing is
 * the label-without-derivation defect.
 */
export type SubagentControlCell =
  | { state: 'none'; reason: string }
  | {
      state: 'wired';
      stop: SubagentActionCell;
      resume: SubagentActionCell;
      /** Offer an addressed request to a writable parent when the child has no direct input. */
      askThroughParent?: true;
    };

/**
 * What the MODEL catalog says about the selected model's image input, as a
 * three-state answer rather than a boolean.
 *
 * `'unknown'` is the common case and must not be read as `'no'`: the catalog
 * behind it is the Bedrock `ListFoundationModels` projection served by
 * `GET /api/models/capabilities`, which is empty without AWS credentials and
 * has no entry at all for a Claude Code, Codex, ACP or Ollama model id.
 * Collapsing "no entry" into "cannot see images" is what made the composer
 * refuse every paste.
 */
export type ModelImageSupport = 'yes' | 'no' | 'unknown';

export interface ComposerImageSupport {
  attachable: boolean;
  /** Present exactly when `attachable` is false; safe to show a user. */
  refusal?: string;
  /**
   * Present only when `attachable` is true but nothing has CONFIRMED that the
   * image will be read: the connected engine has not reported its answer yet,
   * or it accepts images engine-wide while the selected model's own support
   * is unknown (an engine may then drop the image before the model sees it).
   * Safe to show a user at attach time; it states what is unknown, never a
   * guess in either direction.
   */
  caveat?: string;
}

export interface ComposerImageSupportInputs {
  /**
   * `AgentConnectionView.capabilities` for the session's bound engine
   * connection, when one exists — omit it entirely when the session has no
   * engine connection (an unbound Station agent). This is the server's
   * projection of the dispatching adapter's own
   * `metadata.capabilities`, the same declaration
   * `OrchestrationService`'s pre-dispatch gate reads, so when a connection
   * record is in hand it is the most precise answer available and outranks
   * the matrix cell. The matrix answers the case it cannot: a Station-engine
   * chat has no connection record to read.
   *
   * "Projection", not "the identical value": these views are assembled per
   * connection kind, and the ACP view is hand-built in
   * `connection-inspector.ts` rather than read off the adapter. That copy had
   * already lost `image-input` (archive#3344), which is why it now spreads
   * `ACP_ADAPTER_CAPABILITIES` — the adapter's own array — instead of a
   * second literal. A view that drifts from its adapter makes this input
   * lie, and it is pinned by a test for exactly that reason.
   */
  connectionCapabilities?: readonly string[];
  /**
   * The live handshake's answer for an engine whose `imageInput` cell has
   * `basis: 'runtime_observation'` — ACP's
   * `agentCapabilities.promptCapabilities.image`, carried on the connection
   * as `capabilityInventory.sessionSurfaces.promptImage`.
   *
   * This is what makes that basis a derivation rather than a label. `true`
   * and `false` are both statements the connected CLI made about itself;
   * `undefined` means Station has not completed a handshake with it (never
   * connected this boot, or the status has not loaded), and is deliberately
   * NOT read as `false` — refusing a capability because nobody has looked
   * yet is the exact defect class this whole derivation replaced. The
   * unobserved case attaches and lets `acp-adapter.ts`'s own send-time
   * refusal be the authority, which surfaces as a visible error rather than
   * a silent drop.
   */
  observedImagePrompt?: boolean;
  /** Names the connected CLI in an observation-backed refusal. */
  connectionLabel?: string;
  modelSupport?: ModelImageSupport;
  /** The selected model, named in a model-level refusal. */
  modelLabel?: string;
  /**
   * The connected engine routes to models from more than one provider, so an
   * engine-wide image "yes" says nothing about the selected model (OpenCode
   * swaps an image for an error text when its model lacks image input). Only
   * then does an unknown per-model answer earn an attach-time caveat.
   */
  modelSupportVaries?: boolean;
}

/**
 * The composer's paste-time answer, derived only from DECLARED sources: the
 * bound connection's adapter-declared capabilities, this module's per-engine
 * `imageInput` cell, and the model catalog's positive statement about the
 * selected model. Nothing here is inferred from a model id, a provider name,
 * or the absence of a catalog row.
 *
 * A model-level `'no'` outranks a capable engine: the Station engine can
 * carry an image to any model it runs, which does not mean the model can read
 * one, and attaching an image the model will discard is the fake attach this
 * derivation exists to prevent.
 */
export function resolveComposerImageSupport(
  matrix: EngineCapabilityMatrix,
  inputs: ComposerImageSupportInputs = {},
): ComposerImageSupport {
  const engineCarriesImages = inputs.connectionCapabilities
    ? inputs.connectionCapabilities.includes('image-input')
    : matrix.imageInput.state === 'session';
  if (!engineCarriesImages) {
    return {
      attachable: false,
      refusal:
        matrix.imageInput.state === 'unsupported'
          ? matrix.imageInput.reason
          : `${matrix.engineId === 'acp' ? 'This engine' : (engineDisplayLabel(matrix.engineId) ?? 'This engine')} cannot see images.`,
    };
  }
  // The cell said an observation is required. If one exists and says no, that
  // is the connected CLI's own answer about itself and it outranks the
  // engine-class declaration — this engine's ability to build image content
  // does not mean THIS command can accept it.
  if (
    matrix.imageInput.state === 'session' &&
    matrix.imageInput.basis === 'runtime_observation' &&
    inputs.observedImagePrompt === false
  ) {
    return {
      attachable: false,
      refusal: `${inputs.connectionLabel ?? 'This connected engine'} reported that it cannot accept images.`,
    };
  }
  if (inputs.modelSupport === 'no') {
    return {
      attachable: false,
      refusal: inputs.modelLabel
        ? `${inputs.modelLabel} cannot see images. Pick a model that accepts image input.`
        : 'This model cannot see images. Pick a model that accepts image input.',
    };
  }
  // An observation-backed engine is attachable before it has been observed
  // (see `observedImagePrompt`), and a live "yes" is the ENGINE's answer, not
  // the selected model's. Both are unknowns the user should see at attach
  // time rather than discover after sending.
  if (
    matrix.imageInput.state === 'session' &&
    matrix.imageInput.basis === 'runtime_observation'
  ) {
    const engine = inputs.connectionLabel ?? 'This engine';
    if (inputs.observedImagePrompt === undefined) {
      return {
        attachable: true,
        caveat: `${engine} has not reported whether it accepts images yet. Station checks when you send.`,
      };
    }
    if (inputs.modelSupportVaries && inputs.modelSupport !== 'yes') {
      return {
        attachable: true,
        caveat: `${engine} accepts images, but Station can't confirm ${inputs.modelLabel ?? 'the selected model'} can read them.`,
      };
    }
  }
  return { attachable: true };
}

/** A display-safe projection of a declared pre-tool blocking/grant cell. */
export function toolPolicyDeliveryLabel(
  delivery: ToolPolicyDelivery | undefined,
): string {
  if (!delivery) return 'Station approval coverage unknown';
  if (delivery.state === 'native') return 'Station approvals apply';
  if (delivery.state === 'partial') {
    return delivery.evidence === 'sharedStagedPolicy'
      ? 'Station approvals partly apply'
      : 'Station auto-approvals only';
  }
  if (delivery.boundToolPreview)
    return 'Station approvals depend on tool delivery';
  return 'Station approvals do not apply';
}

/**
 * The plain explanation paired with the label above: what Station's approval
 * rules do for this engine, without overclaiming coverage.
 */
export function toolPolicyDeliveryExplanation(
  delivery: ToolPolicyDelivery | undefined,
): string {
  if (!delivery) {
    return "Station can't tell whether its approval rules apply here.";
  }
  if (delivery.state === 'native') {
    return "Station's approval rules apply to every tool call.";
  }
  if (delivery.state === 'partial') {
    const limits = [
      "Station auto-approves what your rules allow; everything else follows this engine's own approvals.",
      delivery.coverageLimit,
      delivery.toolIdentity === 'self-reported'
        ? 'Tool names come from the engine.'
        : undefined,
    ].filter(Boolean);
    return limits.join(' ');
  }
  if (delivery.boundToolPreview) {
    return 'Codex handles its own approvals. With the Codex browser and device tools preview, Station checks rules on eligible bound tools.';
  }
  return "This engine handles its own approvals; Station's rules aren't used.";
}

/**
 * Every declared external adapter with a source file that must stay aligned to
 * the pre-tool delivery matrix. The tripwire is derived from this declaration,
 * so a declared adapter module cannot silently bypass it.
 */
export function externalToolPolicyAdapters(): Array<{
  provider: string;
  delivery: ExternalToolPolicyDelivery;
}> {
  return Object.entries(ENGINE_CAPABILITY_MATRICES).flatMap(
    ([provider, matrix]) => {
      const { toolPolicy } = matrix;
      if (!hasExternalToolPolicyAdapter(toolPolicy)) return [];
      return [{ provider, delivery: toolPolicy }];
    },
  );
}

/**
 * Keyed by the same canonical `EngineId` carried by each entry. 'station' is
 * editor-only: sessions never carry it as
 * a provider (Station's own engine has no session-delivery concept — it IS
 * the execution, not a delivered-to target).
 */
/**
 * ACP model selection is start-only. Shared with the adapter so the UI's
 * continuation picker cannot drift from the precise launch declaration.
 */
export const ACP_MODEL_OVERRIDE_PER_TURN = false;

/**
 * #3290: who decides which of an ACP engine's actions ask before they run.
 * ACP standardizes how a client answers `session/request_permission`, not
 * which calls must reach it; each engine decides that from its own
 * configuration.
 *
 * - `station`: Station launches the engine with its own permission rules set
 *   to ask before every action that is not a read, and answers each request
 *   by the chat's approval mode (Ask: a person decides; Auto: file edits are
 *   allowed; full access: every request is allowed). The approval control
 *   offers Station's approval modes.
 * - `requests`: Station's approval mode answers the ACP permission requests
 *   the engine sends. Its own tool rules still decide when it asks.
 * - `engine`: Station has no confirmed ACP connection to apply a mode to.
 */
export type AcpApprovalControl = 'station' | 'requests' | 'engine';

/** ACP engine identities with specific approval settings or descriptions. */
export type AcpStationApprovalEngine = 'opencode' | 'antigravity';

/**
 * Identifies an ACP engine with specific approval settings or descriptions.
 * Unrecognized executables can still send the standard ACP permission requests.
 */
export function acpStationApprovalEngine(
  command: string | null | undefined,
): AcpStationApprovalEngine | undefined {
  if (typeof command !== 'string') return undefined;
  const executable = command
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, '');
  if (executable === 'opencode') return 'opencode';
  if (executable === 'agy') return 'antigravity';
  return undefined;
}

/**
 * Whether a saved ACP connection runs OpenCode: the OpenCode descriptor's own
 * id, or a command whose executable is `opencode` launched as `opencode acp`.
 * The `opencode` engine runs exactly these records; a managed policy governs
 * them through its `acp` entry (R5′).
 */
export function isOpenCodeAcpConnection(
  config:
    | {
        readonly id?: string;
        readonly command?: string | null;
        readonly args?: readonly string[] | null;
      }
    | null
    | undefined,
): boolean {
  if (!config) return false;
  if (config.id === 'opencode') return true;
  return (
    acpStationApprovalEngine(config.command) === 'opencode' &&
    config.args?.[0] === 'acp'
  );
}

/** Who decides which of this ACP connection's actions ask (#3290). */
export function acpApprovalControl(
  command: string | null | undefined,
): AcpApprovalControl {
  if (acpStationApprovalEngine(command) === 'opencode') return 'station';
  return command?.trim() ? 'requests' : 'engine';
}

export const ENGINE_CAPABILITY_MATRICES: Record<
  string,
  EngineCapabilityMatrix
> = {
  station: {
    engineId: toEngineId('station'),
    // Of Station's two frameworks, VoltAgent applies an authored Agent's
    // maxSteps. Strands and the external engine rows use their own limits.
    durability: STATION_ENGINE_DURABILITY,
    systemPrompt: { state: 'native' },
    // Native systemPrompt already delivers the authored prompt; the
    // first-turn fallback is never reached.
    instructionsInFirstTurn: { state: 'unsupported' },
    toolServers: { state: 'native' },
    skills: { state: 'native' },
    commands: { state: 'native' },
    modelSelection: { state: 'native' },
    // `createAgentHooks().beforeToolCall` owns the complete Station chain.
    toolPolicy: { state: 'native', evidence: 'beforeToolCall' },
    // archive#1885: `station-agent-adapter.ts`'s `buildRelayInput` forwards
    // each attachment to /chat as an AI-SDK file part, which VoltAgent's
    // `convertToModelMessages` turns into the model's own image part. The
    // adapter declares `image-input` for exactly this reason.
    imageInput: {
      state: 'session',
      channel: 'relay-multipart',
      basis: 'declared',
    },
    // Station's loopback executes one /chat request at a time; it has abort but no additive input channel.
    midTurnSteer: false,
    // The Station engine HAS no built-in toolbox: an agent runs exactly the
    // tools its configuration supplies, which is also why the control cell
    // is station-owned — disabling a tool is editing the agent.
    subagentObservability: {
      state: 'none',
      reason: 'Station delegation is a task, not an engine subagent.',
    },
    subagentControl: {
      state: 'none',
      // A Station delegate is stopped and continued through `station delegate
      // interrupt`/`continue`, which are task APIs rather than an engine
      // subagent control.
      reason: 'Use the delegate task APIs.',
    },
    builtInTools: { state: 'station-configured' },
    builtInToolControl: { state: 'station-owned' },
  },
  claude: {
    engineId: toEngineId('claude'),
    durability: STEERING_ENGINE_DURABILITY,
    externalSessionContinuation: {
      state: 'native',
      basis: 'declared',
      requiresSourceAffinity: true,
    },
    // systemPrompt deliverable via a per-session flag.
    systemPrompt: { state: 'session', channel: 'flag' },
    // The native flag channel above already delivers the authored prompt;
    // the first-turn fallback is never reached.
    instructionsInFirstTurn: { state: 'unsupported' },
    // SDK mcpServers wired in claude-adapter.ts buildOptions —
    // stdio/sse/streamable-http tool servers, plus a station-control-only
    // token injection. Channel 'subprocess' (NOT 'wire' — see
    // DeliveryChannel's doc comment): the Claude Agent SDK spawns each MCP
    // server itself, inside Station's own process, so
    // session-agent-resolution.ts's resolver-stage secret-boundary-env
    // filter can safely exempt the canonical built-in station-control
    // server for this channel only (see claude-mcp-passthrough.ts's
    // header comment for the full rationale).
    toolServers: {
      state: 'session',
      channel: 'subprocess',
      builtinStationControlDelivery: { mechanism: 'env', basis: 'declared' },
    },
    skills: { state: 'session', channel: 'workspace-overlay' },
    // Station fills the command in and sends its text, so no engine needs to
    // know the feature. `dispatch-person-commands.test.ts` pins the finished
    // text for every engine; each adapter's own tests pin that a turn's text
    // reaches the engine unchanged. The same holds for the rows below.
    commands: { state: 'session', channel: 'message-text' },
    modelSelection: { state: 'session', channel: 'flag' },
    // PreToolUse runs Station's shared staged evaluator before Claude executes,
    // while canUseTool remains the single interactive approval authority.
    // This is intentionally partial until the entire native chain is proven.
    toolPolicy: {
      state: 'partial',
      permissionHook: 'canUseTool',
      preToolHook: 'PreToolUse',
      evidence: 'sharedStagedPolicy',
      adapterModule: 'claude-adapter',
    },
    // `claude-adapter.ts` builds Anthropic `{type:'image', source:{type:
    // 'base64', media_type, data}}` blocks from the decoded attachment.
    imageInput: {
      state: 'session',
      channel: 'native-content',
      basis: 'declared',
    },
    // Claude Agent SDK Query.streamInput writes another SDKUserMessage into the live streaming-input session.
    midTurnSteer: true,
    // Tool identity observed at the shared staged-policy seam this matrix's
    // own toolPolicy cell names: claude-adapter.test.ts pins permission
    // rules keyed on 'Bash' and exercises 'Read'. Categories name ONLY what
    // those tests observe — 'file-edit' is deliberately absent: no adapter
    // or policy test observes a Write/Edit
    // identity, and the generic toolName seam proves identities are
    // CARRIED, not that a specific tool exists. Add the category only with
    // a test that observes an editing-tool identity at this seam.
    subagentObservability: {
      state: 'declared',
      signals: ['lifecycle', 'progress', 'usage', 'result', 'nesting'],
      // `task_started`/`task_progress`/`task_updated`/`task_notification`
      // system messages, plus `background_tasks_changed`. `task_notification`
      // carries `output_file`, `summary` and optional `usage`; `task_started`
      // carries `spawn_depth`. `progress` requires the
      // `agentProgressSummaries` option, which Station sets. #2457: live
      // captures against claude 2.1.281 are committed as
      // `src-server/providers/__tests__/fixtures/claude-2.1.281-*.jsonl`.
      evidence: 'task_started/progress/updated/notification',
      adapterModule: 'claude-adapter-child-work.ts',
    },
    subagentControl: {
      state: 'wired',
      // #2457: `stopProviderTask` → `Query.stopTask(task_id)`, offered as
      // `controls.stop: 'provider-task-stop'` on every running child. The
      // live `stop-task` capture (claude 2.1.281) shows the engine honouring
      // it with `task_updated` `killed` + `task_notification` `stopped`,
      // which settles the child `cancelled`. claude-adapter.test.ts drives
      // the adapter's stop; claude-provider-turns.service.test.ts drives
      // route → service → adapter.
      stop: {
        state: 'available',
        invocation: 'client-request',
        scope: 'per-task',
        evidence:
          'Query.stopTask → task_notification stopped (claude-2.1.281-stop-task.jsonl; claude-adapter.test.ts)',
      },
      resume: {
        state: 'unsupported',
        reason:
          'No client request resumes a stopped subagent; only the model can re-invoke one.',
      },
    },
    builtInTools: {
      state: 'documented',
      categories: ['shell', 'file-read'],
      evidence:
        "tool identity at the PreToolUse/canUseTool policy seam (claude-adapter.test.ts pins 'Bash' rules and exercises 'Read')",
    },
    // No per-built-in-tool control is wired — see BuiltInToolControlCell's
    // audit note. No control may render for this engine until an adapter
    // wires and proves it.
    builtInToolControl: {
      state: 'none',
      note: 'claude-adapter passes SDK disallowedTools only for MCP tool selection and the Artifact setting',
    },
  },
  codex: {
    engineId: toEngineId('codex'),
    durability: STEERING_ENGINE_DURABILITY,
    externalSessionContinuation: {
      state: 'native',
      basis: 'declared',
      requiresSourceAffinity: true,
      boundary: 'completed-turn',
    },
    // Evidence gate (docs/design/agent-engine-unification.md
    // §4.1/§6.1): `codex app-server generate-json-schema` against the
    // installed codex-cli 0.145.0 CONFIRMS `developerInstructions` as a
    // wire param on `ThreadStartParams`/`ThreadResumeParams`/
    // `ThreadForkParams` — the systemPrompt wire channel is real. But
    // there is no server-side version or feature-negotiation signal
    // anywhere in the app-server protocol to gate sending it on, so
    // sending it unconditionally would be exactly the "accept and
    // quietly not deliver" behavior §5 forbids for an app-server that
    // predates the field. This stays `unsupported` — evidence-gated
    // DROP, not a silent gap: delivery ships once a genuine
    // version/capability signal exists to gate on.
    systemPrompt: { state: 'unsupported' },
    // archive#895 wave C: no version/capability signal exists to gate
    // `developerInstructions` on (see the systemPrompt cell above), but
    // ordinary turn text carries no such ambiguity — `codex-adapter.ts`
    // already sends `input.input` as `turn/start`'s text on every turn
    // (`text: input.input`), evidence-independent of any wire-schema
    // version. Station prepends the authored prompt into that same
    // first-turn text; codex sees ordinary user-turn input, nothing new.
    instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
    // `codex
    // app-server`'s `-c`/`--config` session-layer overrides (evidence:
    // `ConfigLayerSource`'s `sessionFlags` variant, confirmed against
    // codex-cli 0.145.0 — a `-c mcp_servers.<id>....` flag appended to the
    // `codex app-server` spawn argv registers a live, tool-call-capable MCP
    // connection for that one process, with NO disk write and no version-
    // skew ambiguity, unlike the systemPrompt cell above) lets Station
    // deliver an agent's authored `toolServers` to Codex. Channel 'wire'
    // (NOT 'subprocess'): unlike Claude's Agent SDK, `codex app-server` is
    // an external app-server process that manages its OWN outbound MCP
    // connections — Station spawns the codex app-server child, but codex
    // itself decides how to reach each configured MCP server, exactly the
    // "external, less-trusted process spawns its own MCP children"
    // property `DeliveryChannel`'s doc comment names for 'wire'. The
    // Built-in credentials travel in private thread JSON-RPC configuration;
    // authored third-party server definitions keep their existing overrides.
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'declared',
      },
    },
    skills: { state: 'unsupported' },
    commands: { state: 'session', channel: 'message-text' },
    modelSelection: { state: 'session', channel: 'flag' },
    toolPolicy: {
      state: 'unsupported',
      adapterModule: 'codex-adapter',
      boundToolPreview: {
        id: 'codex-bound-browser-device-tools',
        hook: 'approveBoundTool',
        coverageLimit:
          'Rules apply to eligible Station browser and Station Control tools, including devices.',
      },
    },
    // `codex-adapter.ts` sends `{type:'image', url:'data:...'}` entries in the
    // `turn/start` input array. Documents are separately refused there
    // (`rejectFileAttachments`), which is why only images are declared here.
    imageInput: {
      state: 'session',
      channel: 'native-content',
      basis: 'declared',
    },
    // Codex app-server `turn/steer` appends input to the in-flight turn.
    midTurnSteer: true,
    // Codex's core loop is command execution and patch application, and the
    // adapter's EVENT seam observes both identities: codex-adapter-events.ts
    // handles `item/commandExecution/requestApproval` and maps
    // `item/fileChange/requestApproval` to the `apply_patch` tool identity.
    subagentObservability: {
      state: 'declared',
      signals: ['lifecycle', 'usage', 'result', 'nesting'],
      // #2458, live captures against codex-cli 0.155.1 (committed as
      // `src-server/providers/__tests__/fixtures/codex-0.155.1-collab-*`).
      // There are NO `collabAgent/*` notifications: the parent thread
      // reports children as ThreadItems — v1 `collabAgentToolCall`
      // (`spawnAgent` receiverThreadIds, `wait` agentsStates) or v2
      // `subAgentActivity` (agentThreadId, agentPath) — and each child
      // streams its own `turn/completed` (status, durationMs, final
      // agentMessage) and `thread/tokenUsage/updated` on the parent's stdio.
      // Nesting is depth: agentPath segments (v2) or the spawning thread
      // (v1). No progress line is mapped.
      evidence:
        'collabAgentToolCall spawnAgent/wait and subAgentActivity ThreadItems; child-thread turn/completed and thread/tokenUsage/updated',
      adapterModule: 'codex-adapter-child-work.ts',
    },
    // #2486: a client `turn/interrupt {threadId: child, turnId}` stops a
    // child, but the parent is never told — its own `wait` collabAgentToolCall
    // takes 100s+ to notice, or never resolves within any bounded window
    // (live captures: codex-0.155.1-collab-v1-client-turn-interrupt.jsonl).
    // The only mechanism that unblocks the parent promptly is interrupting
    // the parent's OWN active turn too, proven live
    // (codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl: the
    // parent's turn/completed arrives ~4ms after its own interrupt request,
    // vs never within the capture window otherwise). Codex offers no softer
    // path, so `stopProviderTask` (codex-adapter.ts) always ends the
    // parent's turn too — `endsParentTurn: true` below. Resume has no wire
    // mechanism at all (no client method reactivates an interrupted child),
    // so it stays unsupported.
    subagentControl: {
      state: 'wired',
      // The parent can use send_message for a v2 child. Station delivers
      // only to the parent, who decides whether to pass the request on.
      askThroughParent: true,
      stop: {
        state: 'available',
        invocation: 'client-request',
        scope: 'per-task',
        endsParentTurn: true,
        evidence:
          'codex-adapter.ts stopProviderTask: turn/interrupt on the child, then on the parent (proven live in codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl and codex-0.155.1-collab-v1-parent-stop-cascades-children.jsonl)',
      },
      resume: {
        state: 'unsupported',
        reason: 'No client method reactivates an interrupted child.',
      },
    },
    builtInTools: {
      state: 'documented',
      categories: ['shell', 'file-edit'],
      evidence:
        'commandExecution and fileChange→apply_patch identities at the approval event seam (codex-adapter-events.ts)',
    },
    // approvalPolicy/sandbox are MODE-level gates over execution, not
    // per-tool disables — see BuiltInToolControlCell's audit note.
    builtInToolControl: {
      state: 'none',
      note: 'approval/sandbox modes gate execution but disable no individual tool',
    },
  },
  muse: {
    engineId: toEngineId('muse'),
    // Steering is native on `muse serve` (see `midTurnSteer` below); the
    // Station runtime runs every Muse session there unless its host cannot
    // be used, and that exec-fallback session refuses a steer itself.
    //
    // Continuity (`MuseAdapter.metadata.continuity`, not a matrix cell): a
    // serve session resumes after a Station restart. Its resume cursor is
    // the durable muse session id, re-attached on a fresh host with
    // `session/resume` (live 1.4.18 across two `muse serve` processes;
    // `muse-serve-1.4.18-resume-goal-fork`, which also captures the
    // `sessionNotFound` refusal Station reports as a dead binding). Exec
    // sessions do not resume. `session/fork` is captured there too, but
    // the conversation fork route is replay-only, so no native fork is
    // declared. Goals (`ProviderAdapterShape.goals`): read, `goal/pause`
    // and `goal/clear` on serve; `goal/set` and `goal/resume` start a goal
    // turn on an idle session (`muse-serve-1.4.18-goal-set-pause`) and are
    // not offered.
    //
    // Sign-in (#1942, not a matrix cell): credential profiles through the
    // generic app-home surface. A profile is an XDG config root
    // (`museAppHomeEnv`); `muse login` relays its device code
    // (live 1.4.18 through `DeviceCodeLoginManager`, cancelled before
    // approval; `app-home-muse.routes.test.ts`), and serve hosts and exec
    // turns spawn under the profile (`muse-serve-adapter.test.ts`,
    // `muse-adapter.test.ts`). API-key sign-in is not offered.
    //
    // MCP status (not a matrix cell): `muse mcp list --json` at session start
    // → `engine-mcp.status`, `scope: 'engine-config'`, enabled servers
    // `configured` (stable MSP reports no connection state and has no
    // reconnect, so none is declared; `muse-mcp-status.test.ts`).
    // `approval/reviewing` → `tool.progress` on the held call (schema-built
    // frame, no live capture; `muse-serve-adapter.test.ts`).
    //
    // Managed install: not offered. The release channel, manifest (sha256
    // and size per platform) and binary were fetchable without an account
    // on 2026-11-13, so a pin is possible, but the managed-install
    // abstraction is keyed on built-in ACP descriptors. Readiness and
    // sign-in probes run with `MUSE_NO_AUTO_UPDATE=1 MUSE_LOGIN=0`
    // (`MUSE_UNATTENDED_LAUNCHER_ENV`) so the launcher never downloads or
    // prompts during a probe.
    durability: STEERING_ENGINE_DURABILITY,
    // Adopting a muse session Station did not start needs an
    // attached-session source that lists them (`session/list`); none
    // exists for Muse, so nothing reaches `adoptSession`.
    externalSessionContinuation: {
      state: 'unsupported',
      reason:
        'Station lists no Muse sessions it did not start, so none can be continued here.',
    },
    // Slice 1 is deliberately narrow. `muse exec` is a one-prompt-per-process
    // headless runner; nothing in its flag surface or its observed JSONL
    // stream delivers an authored system prompt, MCP tool servers, skills, or
    // commands, so every one of those cells stays `unsupported` rather than
    // claiming a channel Station cannot demonstrate.
    systemPrompt: { state: 'unsupported' },
    // archive#895 wave C: `muse-adapter.ts` spawns `muse exec` with
    // `prompt: input.input` — the ordinary per-turn text argument, evidenced
    // exactly like the model flag below. Station prepends the authored
    // prompt into that same first-turn text; muse sees one longer prompt,
    // nothing resembling a system-prompt field.
    instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
    // #6067: a `muse serve` session takes MCP servers at `session/start` and
    // `session/resume` (`config.mcpServers`, a `streamableHttp` entry with
    // `headers`) from a host whose `initialize` granted `sessionMcp`, which
    // it grants only when asked (`requestedCapabilities`; stable schema
    // 1.4.20, and live against 1.5.1). Station passes one server there: the
    // session's default orchestration tools, on a header credential held to
    // that list (`station-default-tools-mcp.ts`). The grant is read per host
    // by `muse-serve-session.ts`; a host without it, and every `muse exec`
    // session, gets nothing and an `engine-capability-absent` receipt. An
    // Agent's own tool servers are not delivered (`scope`).
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'runtime_observation',
        observation: 'muse-session-mcp',
        scope: 'default-tools',
      },
    },
    // These two cells are about delivering Station-authored skills, which muse
    // has no channel for, and commands, which arrive as filled-in message
    // text. Muse's OWN commands are a separate surface: `getCommands` lists `/compact` on serve as an
    // `adapter-action` route that `MuseAdapter` sends as MSP
    // `session/compact` (live 1.4.18: refused `run_active` mid-turn and
    // `compaction_unavailable` on the account's default model;
    // `muse-serve-1.4.18-background-task-stop`). Muse's skills
    // (`skill/list`, per session) are not listed: `getCommands` is
    // adapter-wide and has no session to ask, and a short-lived discovery
    // host would have to start (and persist) a muse session to read them.
    skills: { state: 'unsupported' },
    commands: { state: 'session', channel: 'message-text' },
    // The one positively evidenced channel: `muse exec --model <ID>` is
    // validated by muse against its OWN catalog — an unknown id exits 1 with
    // "model `<id>` is not in the catalog" and emits no JSONL at all — so the
    // flag is demonstrably applied, not accepted-and-ignored. `muse-adapter.ts`
    // passes it on every turn.
    //
    // A matrix cell is a claim, not a delivery: both model gates must also
    // admit muse or this reads `session` while every model request is refused
    // upstream. They do, from one declaration —
    // `MUSE_MODEL_LAUNCH` (muse-adapter-types.ts), read by
    // `MuseAdapter.metadata.modelLaunch` and by `launchCapabilities()` in
    // `execution-target-resolver.ts`.
    //
    // On `muse serve` the same selector rides `session/start.modelId` and
    // `session/setModel` (refused by muse for an id outside its catalog;
    // live-capture: `session/started.modelId` echoes the applied model). The
    // catalog itself is listed through a session-less `model/list` (#2266),
    // which live against 1.4.18 answered `models: []` (`bundledCatalog`):
    // enumeration can be empty while selection still applies, so this cell
    // and the connection's `modelLaunch` say selection, never the catalog.
    // The channel stays `flag`: exec is the transport every Muse install
    // has. Reasoning effort (`modelOptions.effort`) rides
    // `turn/start.reasoningEffort` / `--reasoning-effort` (schema + live
    // `session/reasoningEffortChanged` for the session-level form); the
    // matrix has no cell for effort.
    modelSelection: { state: 'session', channel: 'flag' },
    toolPolicy: { state: 'unsupported', adapterModule: 'muse-adapter' },
    // Image bytes are validated and staged until the owned process exits;
    // each path is passed through the CLI's repeatable --image option.
    imageInput: {
      state: 'session',
      channel: 'native-content',
      basis: 'declared',
    },
    // #1952: `muse serve` (MSP) `turn/steer {expectedTurnId}` joins input to
    // the running turn. Live against Muse Code 1.4.18: a steer sent while a
    // turn ran a shell command was admitted (`{status:'accepted', turnId}`),
    // appeared as a `userMessage` item in that same turn, and changed its
    // final answer; with no running turn it is refused (`commandRejected`,
    // `missing_run`). `MuseAdapter.steerTurn` sends it; pinned by
    // `muse-serve-adapter.test.ts` (fixture `muse-serve-1.4.18-steer`). A
    // session on the `muse exec` fallback (one prompt per process) has no
    // such channel and refuses (`MuseAdapter.canSteerTurn`).
    midTurnSteer: true,
    // #2452, live `muse serve` (MSP) captures against Muse Code
    // 1.3.0-R3401.1 (committed as
    // `src-server/providers/__tests__/fixtures/muse-serve-1.3.0-*`). A
    // workflow's children appear ONLY as `children[]` on the parent's
    // `workflow` item, restated whole each revision: scheduled → started →
    // usage (token counts) → completed (durationMs, resultRef) → terminal.
    // The one result text is the workflow's reconciliation message
    // (`final_summary.summary`). There is no child item stream, so no
    // progress line or output; no depth either. Declared for serve: a
    // session on the `muse exec` fallback names no subagent and reports its
    // child work `not-reported`.
    //
    // Muse Code 1.4.18 (`muse-serve-1.4.18-workflow-child-steer`) also
    // emits a `subagent` item per workflow child (same id as its
    // `childId`), whose `result.summary` is the child's own reply; Station
    // takes the child's result from it. A native `subagent` item (no
    // `workflowRunId`) is mapped from the same fields, but no live native
    // spawn was capturable (the agent offered no spawn tool outside
    // workflows), so that path rests on the schema plus the workflow
    // child's live item shape. A tool call muse keeps running past its
    // completed turn (`task/list`: `executionMode: background`) is child
    // work too (`workKind: command`, `muse-serve-1.4.18-background-task-stop`).
    subagentObservability: {
      state: 'declared',
      signals: ['lifecycle', 'usage', 'result'],
      evidence:
        'workflow item children[] (scheduled/started/usage/completed/terminal), the 1.4.18 subagent item result.summary, and the workflow-launch-reconciled final_summary',
      adapterModule: 'muse-serve-child-work.ts',
    },
    subagentControl: {
      state: 'wired',
      // `subagent/stop {subagentId}` (a client request) cancelled the child
      // within ~35 ms in the capture `muse-serve-1.3.0-workflow-child-stop`;
      // `MuseAdapter.stopProviderTask` sends it and the child reads
      // stopped-unconfirmed until its own `terminal: cancelled`. A
      // background task is stopped with `task/stop {taskId}` instead (live
      // 1.4.18: the task's item completed `cancelled`; muse refuses
      // `task/stop` on a subagent id, `invalid_target`).
      //
      // Not a matrix cell, but wired: `steerChildWork` sends
      // `subagent/sendMessage` (live 1.4.18: queued, delivered, and the
      // child's reply carried it, sent after the launching turn ended;
      // `muse-serve-1.4.18-workflow-child-steer`). A workflow's turn ends at
      // launch, so the serve adapter declares `childSteerOutlivesParentTurn`
      // and orchestration admits the steer for a child still running under
      // its steer token. `subagent/interrupt` maps to no adapter seam and is
      // not sent.
      stop: {
        state: 'available',
        invocation: 'client-request',
        scope: 'per-task',
        evidence:
          'subagent/stop → workflow child terminal cancelled (muse-serve-1.3.0-workflow-child-stop)',
      },
      // MSP has `subagent/resume`, but no adapter seam or caller resumes a
      // provider subagent, so wiring it would add a method nothing calls.
      resume: {
        state: 'unsupported',
        reason: 'No subagent resume is wired.',
      },
    },
    builtInTools: { state: 'unenumerated' },
    builtInToolControl: { state: 'none' },
  },
  // GitHub Copilot through the Copilot SDK (Feature Preview
  // `copilot-sdk-engine`; docs/decisions/copilot-sdk-engine.md). Every cell is
  // declared from the pinned SDK's own types (`@github/copilot-sdk` 1.0.32);
  // no live Copilot session has been captured yet, so nothing here is an
  // observation.
  'copilot-sdk': {
    engineId: toEngineId('copilot-sdk'),
    // `send({ mode: 'immediate' })` joins a running turn (`steerTurn`).
    durability: STEERING_ENGINE_DURABILITY,
    // The SDK's `systemMessage` option is not bound yet.
    systemPrompt: { state: 'unsupported' },
    instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
    // #6067: `SessionConfig.mcpServers` takes an HTTP server with `headers`
    // at create and resume (SDK 1.0.34 types, `MCPHTTPServerConfig`). Station
    // passes one server there: the session's default orchestration tools, on
    // a header credential held to that list, and keeps it only when the
    // runtime then lists it as configured (`session.mcp.listConfigured`). A
    // runtime that does not gets nothing and an `engine-capability-absent`
    // receipt. An Agent's own tool servers are not delivered (`scope`); the
    // engine's own MCP servers report through `engine-mcp.status`.
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'runtime_observation',
        observation: 'copilot-session-mcp',
        scope: 'default-tools',
      },
    },
    skills: { state: 'unsupported' },
    commands: { state: 'session', channel: 'message-text' },
    // `SessionConfig.model` at create and resume, over the SDK's JSON-RPC.
    modelSelection: { state: 'session', channel: 'wire' },
    // Approvals are answered per request (`copilot-sdk-approval.ts`); the
    // staged pre-tool policy is not bound to the SDK's `onPreToolUse` yet.
    toolPolicy: { state: 'unsupported', adapterModule: 'copilot-sdk-adapter' },
    imageInput: {
      state: 'unsupported',
      reason: 'Attachments are not supported on the Copilot SDK engine yet.',
    },
    midTurnSteer: true,
    subagentObservability: {
      state: 'declared',
      signals: ['lifecycle', 'usage', 'result'],
      evidence:
        "SDK session events subagent.started (a snapshot of running children) / subagent.completed / subagent.failed (totalTokens, totalToolCalls, durationMs, error), and the task tool's tool.execution_complete as the reply (shared toolCallId); replayed by child-work-conformance",
      adapterModule: 'copilot-sdk-events.ts',
    },
    subagentControl: {
      state: 'none',
      reason:
        'The SDK has no per-subagent stop or resume; only the whole turn can be aborted.',
    },
    builtInTools: { state: 'unenumerated' },
    builtInToolControl: { state: 'none' },
  },
  acp: {
    engineId: toEngineId('acp'),
    durability: ACP_ENGINE_DURABILITY,
    // `AcpSessionListSource` lists sessions an ACP agent ran outside Station,
    // read-only and without history. Nothing shows that resuming one keeps
    // its conversation, so continuing one is not offered.
    externalSessionContinuation: {
      state: 'unsupported',
      reason:
        'Station lists these sessions read-only and has no evidence that resuming one keeps its history.',
    },
    systemPrompt: { state: 'unsupported' },
    // archive#895 wave C: `acp-adapter.ts` already builds an ordinary
    // `{type:'text', text: input.input}` prompt content block on every
    // `session/prompt` — declared, not observation-gated, because every ACP
    // CLI accepts prompt text by protocol definition (unlike the
    // capability-negotiated mechanisms below). Station prepends the
    // authored prompt into that same first-turn text; the connected agent
    // sees ordinary user-turn content, nothing ACP calls a system prompt.
    instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
    // archive#888/archive#895 (authored passthrough), archive#1684 (the built-in server).
    //
    // Mechanism 'http-header-token', runtime-observed rather than Codex's declared headers, even though
    // both are the same 'wire' channel: an ACP `session/new` payload is
    // itself the thing the external agent app receives and keeps, so a
    // token in a URL query string would be a credential written into a
    // field that app is free to log or echo. ACP designates a header list
    // on its `type: 'http'` MCP server entry for exactly this, so the
    // credential rides `Authorization: Bearer` and the URL stays bare
    // (`buildStationControlMcpHeaderUrl`). Env still never crosses: the
    // http branch in `acp-mcp-passthrough.ts` emits no `env` at all for
    // this server rather than filtering one.
    //
    // `basis: 'runtime_observation'`, NOT 'declared', because the property
    // this mechanism needs is not a property of the ACP engine CLASS. HTTP
    // MCP transport is optional in ACP and advertised per connection by the
    // connected CLI at `initialize`
    // (`agentCapabilities.mcpCapabilities.http`); Station's `acp` matrix
    // covers every command-backed CLI a user can point a connection at, and
    // those disagree with each other and with their own past versions. So
    // the honest static claim is the POLICY — a reviewed mechanism exists,
    // and using it requires a live observation of THIS subject — and the
    // evidence half lives on the connection
    // (`projectControlPlaneObservation` in
    // `connection-service-helpers.ts`), where `engineControlPlaneCapability`
    // combines the two.
    //
    // The live gate is NOT here and cannot be: this file is static data.
    // `acp-adapter.ts` reads the session's own `initResult` before minting
    // anything and fails closed when the capability is absent — no token
    // minted, no stdio transport, an `engine-capability-absent` receipt, and
    // the session starts anyway. This cell says the mechanism exists; that
    // gate says whether it applied.
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'runtime_observation',
        observation: 'acp-mcp-http',
      },
    },
    skills: { state: 'unsupported' },
    commands: { state: 'session', channel: 'message-text' },
    // The adapter applies start-time selection only when this session's fresh
    // catalog advertises the value: a model config option whose response
    // confirms the exact currentValue, else a `models` list switched with
    // session/set_model (#352). Resume/per-turn remain unsupported.
    modelSelection: {
      state: 'session',
      channel: 'wire',
      overridePerTurn: ACP_MODEL_OVERRIDE_PER_TURN,
    },
    // ACP enters the shared staged policy at requestPermission. Coverage is
    // still partial: ACP does not guarantee every tool call requests
    // permission, and the tool identity is reported by the external engine.
    toolPolicy: {
      state: 'partial',
      permissionHook: 'requestPermission',
      evidence: 'sharedStagedPolicy',
      toolIdentity: 'self-reported',
      coverageLimit:
        'Rules apply when the engine asks for approval and names the tool.',
      adapterModule: 'acp-adapter',
    },
    // `acp-adapter.ts` builds ACP image `ContentBlock`s — but only when THIS
    // connection's `initialize` handshake advertised
    // `agentCapabilities.promptCapabilities.image`; otherwise it refuses the
    // send. The engine class has the mechanism, the connection carries the
    // evidence, so the basis is an observation, not a declaration.
    imageInput: {
      state: 'session',
      channel: 'native-content',
      basis: 'runtime_observation',
    },
    // ACP has no protocol-level steer. The adapter still implements
    // steerTurn: `_session/steer` or `_x.ai/interject` when the live
    // handshake declares one or identifies an engine known to answer it
    // undeclared (Kiro, Grok), else a cancel + re-prompt fallback on the same
    // Station turn id.
    midTurnSteer: true,
    // A custom engine's toolbox is whatever the connected CLI brings; ACP
    // advertises protocol capabilities at initialize, not a tool inventory.
    // ACP 1.1.1 has no subagent concept, so this is a per-connection
    // observation, like `muse`'s serve/exec split: an engine whose handshake
    // identifies a reporter (`acp-child-work.ts`: kiro-cli's
    // `_kiro.dev/subagent/list_update` roster, Kiro's agent service's
    // `agent-subtask` tool calls, Grok Build's `_x.ai/*` background-task and
    // subagent notifications) has its children mapped; every other ACP
    // engine's session publishes `not-reported` at start, so its silence never
    // reads as nothing running. Signals are the union over reporters: Kiro's
    // wires carry lifecycle only, Grok's also progress, usage and result.
    subagentObservability: {
      state: 'declared',
      // No `nesting`: a Grok subagent's own subagents stream on the child's
      // session, which is not this session's, so depth is unobserved.
      signals: ['lifecycle', 'progress', 'usage', 'result'],
      evidence:
        'kiro-cli `_kiro.dev/subagent/list_update` subagents[{sessionId, status.type}] and Kiro agent service tool_call `_meta.kiro.kind: agent-subtask` with `agentSubtaskId` (kirocrew session_handle_native_children.py, test_kas_subagent_progress.py); grok 1.0.77 live capture (src-server/services/acp/__tests__/fixtures/grok-1.0.77-session-frames.jsonl): subagent_spawned / subagent_progress / subagent_finished, _x.ai/task_backgrounded, background_tasks, _x.ai/task_completed, _x.ai/monitor_event',
      adapterModule: 'acp-child-work.ts',
      perConnection: {
        unobservedReason:
          'Only some ACP engines report subagents, and this session has not reported since Station started.',
      },
    },
    subagentControl: {
      state: 'none',
      // No client request stops or resumes one engine subagent on ACP.
      reason: 'No ACP engine offers a per-subagent stop Station has wired.',
    },
    builtInTools: { state: 'unenumerated' },
    builtInToolControl: { state: 'none' },
  },
  // docs/decisions/remote-task-engines.md: a cloud coding agent working on
  // the vendor's machines. Station sends the person's message and nothing
  // else: no instructions, tools, skills or commands leave the host with it,
  // and no approval or confinement applies there. The model picker lists the
  // remote task connections; a chat runs on the one it picked.
  'remote-task': {
    engineId: toEngineId('remote-task'),
    durability: REMOTE_TASK_ENGINE_DURABILITY,
    subagentObservability: {
      state: 'none',
      reason: 'A remote task engine reports no subagents of its own.',
    },
    subagentControl: {
      state: 'none',
      reason: 'Station cannot act on work inside a remote task.',
    },
    systemPrompt: { state: 'unsupported' },
    instructionsInFirstTurn: { state: 'unsupported' },
    toolServers: { state: 'unsupported' },
    skills: { state: 'unsupported' },
    commands: { state: 'unsupported' },
    // The picker's "model" is the remote task connection, fixed at start.
    modelSelection: { state: 'session', channel: 'flag' },
    toolPolicy: { state: 'unsupported' },
    imageInput: {
      state: 'unsupported',
      reason: 'Station sends a remote task text only.',
    },
    // A follow-up reaches a running task only through the next turn.
    midTurnSteer: false,
    builtInTools: { state: 'unenumerated' },
    builtInToolControl: { state: 'none' },
  },
  // The `opencode` engine (`opencode-adapter.ts`, behind the
  // `opencode-native-engine` Feature Preview). A session runs over OpenCode
  // 2's own server (`opencode serve`) where Station verified its API, and
  // over ACP otherwise, and the transport is chosen per session at start.
  // The matrix has no per-transport cells, so each cell states what BOTH
  // transports deliver; where the ACP fallback could do more, the comment
  // says so and the cell stays at the native floor.
  opencode: {
    engineId: toEngineId('opencode'),
    durability: ACP_ENGINE_DURABILITY,
    // Neither transport has a system-prompt field: native `POST
    // /api/session/{id}/prompt` takes `{id, text}`, ACP takes a text block.
    systemPrompt: { state: 'unsupported' },
    // Both send the turn's text as the prompt (`opencode-serve-session.ts`
    // sendTurn; the inner ACP adapter's `session/prompt`), so the authored
    // prompt prepended to the first turn arrives as ordinary text.
    instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
    // Both transports deliver the servers the `acp` row does, resolved the
    // same way (`acp-mcp-passthrough.ts`). Native: each is added to the
    // session's own OpenCode server (`PUT /api/experimental/mcp/{name}`,
    // `opencode-native-mcp.ts`; fixture `opencode-serve-2.3.0-mcp-add.jsonl`),
    // a server no session with other tool servers shares; HTTP MCP is part
    // of the verified API. ACP: on `session/new`, behind the live
    // `mcpCapabilities.http` gate, as for `acp`.
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'runtime_observation',
        observation: 'acp-mcp-http',
      },
    },
    skills: { state: 'unsupported' },
    // A person's command arrives on either transport as filled-in message
    // text; OpenCode's own commands run through `engine-command-dispatch.ts`.
    commands: { state: 'session', channel: 'message-text' },
    // Native: `POST /api/session` carries `model: {providerID, id}`
    // after checking the model catalog; subsequent native turns switch with
    // `POST /api/session/{id}/model`. ACP fallback selects only at start.
    modelSelection: {
      state: 'session',
      channel: 'wire',
      overridePerTurn: true,
    },
    // Station's staged policy, for a session started as an Agent, on both
    // transports. ACP: at `requestPermission`, exactly as on the `acp` row
    // (the declared hook and module, which the tool-policy tripwire checks).
    // Native: on each OpenCode `permission.asked`, the session's or a
    // descendant's, in ACP's order, with the tool name OpenCode's ACP layer
    // reports (`OpenCodeNativeSession.decideAsk`; replay tests "a session
    // started as an Agent runs natively, and its Station tool policy's deny
    // ..." and siblings in `opencode-adapter.replay.test.ts`, and a live
    // 2.3.0 deny in `opencode-native.process.test.ts`). On either, only calls
    // OpenCode asks about and names a tool for are covered, and the engine
    // reports that name.
    toolPolicy: {
      state: 'partial',
      permissionHook: 'requestPermission',
      evidence: 'sharedStagedPolicy',
      toolIdentity: 'self-reported',
      coverageLimit:
        'Rules apply when OpenCode asks for approval and names the tool.',
      adapterModule: 'acp-adapter',
    },
    // Native: images go as `POST .../prompt` `files` (data URIs), as
    // OpenCode's own ACP layer sends them (fixture
    // `opencode-serve-2.3.0-attachment.jsonl`); other files are refused.
    // ACP: as the `acp` row, only when the connection's `initialize`
    // advertised `promptCapabilities.image`, so the basis is an observation.
    imageInput: {
      state: 'session',
      channel: 'native-content',
      basis: 'runtime_observation',
    },
    // Native: `POST .../prompt {delivery:'steer'}`, acknowledged by
    // `inbox.delivered` (fixture `opencode-serve-2.3.0-steer.jsonl`); ACP:
    // OpenCode's `_session/steering` row in `acp-steer.ts`.
    midTurnSteer: true,
    // Native only: a descendant session (`parentID` this session's id, or a
    // descendant's) becomes `child-work.updated` with its start and terminal status
    // (`opencode-serve-session.ts`; fixture
    // `opencode-serve-2.3.0-subagent.jsonl`). No progress, usage or result
    // is mapped. A session on the ACP fallback names no reporting engine and
    // states `not-reported` at start, as the `acp` row describes.
    subagentObservability: {
      state: 'declared',
      signals: ['lifecycle'],
      evidence:
        'opencode-serve-2.3.0-subagent.jsonl: session.created with parentID, then session.execution.started / succeeded on the child',
      adapterModule: 'opencode-serve-session.ts',
    },
    subagentControl: {
      state: 'none',
      reason: 'No OpenCode subagent stop or resume is wired.',
    },
    builtInTools: { state: 'unenumerated' },
    builtInToolControl: { state: 'none' },
  },
};

/**
 * The conservative matrix for an external engine connection whose type has
 * no dedicated entry in `ENGINE_CAPABILITY_MATRICES` — every authored
 * capability surface is `unsupported` (never guessed editable), including
 * model selection until an adapter positively declares an apply path.
 */
export const UNKNOWN_EXTERNAL_ENGINE_MATRIX: EngineCapabilityMatrix = {
  engineId: toEngineId('unknown'),
  durability: UNKNOWN_ENGINE_DURABILITY,
  // Never guessed for an unknown engine class: an engine Station has no
  // adapter for reports nothing it knows how to read, and controls nothing.
  subagentObservability: {
    state: 'none',
    // Unknown engine class: Station has no adapter mapping any subagent
    // signal for it.
    reason: 'Unknown engine class.',
  },
  subagentControl: {
    state: 'none',
    // Unknown engine class: no subagent control path exists.
    reason: 'Unknown engine class.',
  },
  systemPrompt: { state: 'unsupported' },
  // Never guessed for an unknown engine class, same as every other surface.
  instructionsInFirstTurn: { state: 'unsupported' },
  toolServers: { state: 'unsupported' },
  skills: { state: 'unsupported' },
  commands: { state: 'unsupported' },
  modelSelection: { state: 'unsupported' },
  toolPolicy: { state: 'unsupported' },
  imageInput: {
    state: 'unsupported',
    reason: 'Station cannot tell whether this engine can see images.',
  },
  // Unknown engines never inherit an unobserved control capability.
  midTurnSteer: false,
  builtInTools: { state: 'unenumerated' },
  builtInToolControl: { state: 'none' },
};

/**
 * Derives `session-agent-resolution.ts`'s per-provider delivery-channel map
 * from this module's matrices — the single-source guarantee: editor truth
 * and session-delivery truth cannot diverge because they read the same
 * cells. A provider absent from `ENGINE_CAPABILITY_MATRICES` (e.g.
 * 'bedrock', 'ollama') or that resolves to the station entry returns
 * `undefined`, matching the resolver's existing no-op-for-unmapped-provider
 * behavior exactly.
 */
export function sessionDeliveryChannels(
  provider: string,
): Record<'toolServers' | 'skills' | 'systemPrompt', boolean> | undefined {
  const matrix = ENGINE_CAPABILITY_MATRICES[provider];
  if (!matrix || matrix.engineId === 'station') return undefined;
  return {
    toolServers: matrix.toolServers.state === 'session',
    skills: matrix.skills.state === 'session',
    systemPrompt: matrix.systemPrompt.state === 'session',
  };
}

/**
 * Resolves the engine capability matrix for an agent's bound connection —
 * the single source of truth for engine identity (the parallel
 * `resolveAgentTypeFromRuntimeConnection` resolver is retired; acp is
 * still checked first so a stale
 * connection record carrying BOTH an acp type/id and a managed engine
 * identity resolves to `acp`, never letting the managed check shadow it).
 *
 *   explicit engineId 'opencode'                   -> opencode
 *   id/type 'acp'                                 -> acp
 *   explicit engineId (top-level or config-nested) -> that engine only when
 *                                                     its type is its exact
 *                                                     provider/native selector;
 *                                                     otherwise UNKNOWN_EXTERNAL_ENGINE_MATRIX
 *   otherwise (no id, no connection)               -> station
 */
export function resolveEngineCapabilityMatrix(
  agentConnectionId?: string | null,
  connection?: {
    type?: string;
    engineId?: EngineId | string;
    config?: { engineId?: unknown; executionClass?: unknown };
  } | null,
): EngineCapabilityMatrix {
  // A saved ACP connection that the `opencode` engine claims projects
  // `engineId: 'opencode'` (only while its Feature Preview is on); it reads
  // the `opencode` row, not the `acp` one its type would pick.
  const projectedEngineId =
    connection?.engineId ??
    (typeof connection?.config?.engineId === 'string'
      ? connection.config.engineId
      : undefined);
  if (projectedEngineId === 'opencode') {
    return ENGINE_CAPABILITY_MATRICES.opencode;
  }
  if (agentConnectionId === 'acp' || connection?.type === 'acp') {
    return ENGINE_CAPABILITY_MATRICES.acp;
  }
  // Phase B: engineId (top-level, e.g. server RuntimeConnectionSummary; or
  // config-nested, e.g. AgentConnectionView/ConnectionConfig) is the
  // canonical engine identity is authoritative
  // read-compat fields below when present.
  const rawExplicitEngineId =
    connection?.engineId ??
    (typeof connection?.config?.engineId === 'string'
      ? connection.config.engineId
      : undefined);
  if (rawExplicitEngineId !== undefined) {
    const explicitEngineId = parseEngineId(rawExplicitEngineId);
    if (!explicitEngineId) return UNKNOWN_EXTERNAL_ENGINE_MATRIX;
    if (explicitEngineId === 'station') {
      return ENGINE_CAPABILITY_MATRICES.station;
    }
    const nativeMatrix = ENGINE_CAPABILITY_MATRICES[explicitEngineId];
    if (nativeMatrix) return nativeMatrix;
    // A canonical engine id is authoritative. Do not fall through to a
    // provider-type matrix when the two disagree: that would let a malformed
    // projection borrow a capability (including declared control delivery)
    // from a different engine.
    return UNKNOWN_EXTERNAL_ENGINE_MATRIX;
  }
  // A stored `executionClass: 'connected'` still names an external engine even
  // when no connection id reached this call. Collapsing the binaries removed
  // the branch that read it, which sent those connections to the final
  // `station` return below -- Station's capabilities, including declared
  // control delivery, attributed to an engine Station does not run. The
  // deprecated field is not authoritative for WHICH engine, so it resolves
  // through the same external path as a connection id rather than a matrix of
  // its own.
  if (agentConnectionId || connection?.config?.executionClass === 'connected') {
    const type = connection?.type;
    if (type && ENGINE_CAPABILITY_MATRICES[type]) {
      return ENGINE_CAPABILITY_MATRICES[type];
    }
    return UNKNOWN_EXTERNAL_ENGINE_MATRIX;
  }
  return ENGINE_CAPABILITY_MATRICES.station;
}

/**
 * The per-connection evidence half of the capability
 * derivation below — one live `initialize` handshake's answer to "does THIS
 * connected CLI advertise MCP over HTTP". Held in memory per connection
 * (the ACP probe cache), never persisted: a durable "yes" would have to be
 * identity-bound to the CLI's fingerprint and invalidated on version change
 * to avoid trusting a stale answer across an upgrade, and ACP readiness
 * already implies a fresh live probe every process lifetime, so persistence
 * would buy seconds and cost that machinery. If the bootstrap window ever
 * matters, the follow-up is spec'd: key on the execution-identity
 * fingerprint, add a version-change staleness trigger.
 *
 * A stored observation is a claim about the PAST and is therefore never the
 * delivery gate — the wire path reads the live session's own
 * handshake. Staleness here can only make the picker conservative or produce
 * a truthful skip-with-receipt; it can never cause a wrong grant.
 */
export interface ControlPlaneObservation {
  /** `initialize.agentCapabilities.mcpCapabilities.http === true`. */
  mcpHttp: boolean;
  /** ISO-8601 instant of the handshake that produced this evidence. */
  observedAt: string;
}

/**
 * Can this
 * engine host Station's own built-in `station-control` control-plane server
 * FOR THIS SUBJECT? Derived GENERICALLY from the matrix's `toolServers` cell
 * plus (when the cell's mechanism requires it) a per-connection runtime
 * observation — never a per-engine-id branch, so an engine gains or loses
 * this the moment its matrix entry changes or its evidence arrives, with no
 * picker code change.
 *
 * - "full" ⟺ station-control is actually deliverable to this subject now:
 *   Station's own engine (`native`); a `basis: 'declared'` mechanism (Claude
 *   Code's `'env'` over its subprocess channel; Codex's `'http-header-token'`
 *   over its wire channel), which is statically true of the engine
 *   class and ignores the observation entirely; or a
 *   `basis: 'runtime_observation'` mechanism whose observation says yes.
 * - "chat-only" — the engine can carry a chat turn but cannot be handed the
 *   control-plane server: `unsupported`, a session channel with no delivery
 *   mechanism, or an observed NO.
 * - "observation-required" — a reviewed mechanism exists for this engine
 *   class, but this specific subject has never been observed. NOT capable:
 *   an unprobed connection is never optimistically bindable.
 *
 * ## Doc-contract change — READ THIS BEFORE FLAGGING DRIFT
 *
 * This predicate and `session-agent-resolution.ts`'s secret-boundary
 * exemption used to be documented as the SAME predicate ("the same cell, the
 * same `!== undefined` check — so what the picker offers and what the
 * resolver will deliver cannot diverge"). They are now INTENTIONALLY
 * different, and that is the design, not drift:
 *
 * - The resolver exemption asks a static, engine-class question — "does a
 *   reviewed non-secret-crossing mechanism exist for this engine?" — and
 *   keeps its `!== undefined` shape unchanged.
 * - This predicate asks the subject-scoped question — "does a mechanism
 *   exist AND is it verified for THIS connection?"
 *
 * They coincided in effect only while every shipped cell was
 * `basis: 'declared'` — a declared mechanism ignores the observation
 * entirely. That is no longer the case: the `acp` cell (~180 lines below)
 * carries `basis: 'runtime_observation'`, so the two now genuinely
 * diverge on every ACP connection.
 *
 * Concretely, for an ACP connection with no observation yet, or one whose
 * observation says no: the resolver exemption answers YES (a reviewed
 * mechanism exists for the engine class), while this predicate answers
 * `'observation-required'` / `'chat-only'` and the picker offers nothing.
 * Neither answer is wrong; they are answers to different questions. The
 * per-subject truth belongs to neither static check — it belongs to the
 * delivering adapter's LIVE gate (`acp-adapter.ts` reads the session's own
 * `initResult`, never a stored observation) plus its undelivered receipt.
 * The picker being conservative while the resolver exempts is safe in
 * exactly one direction: nothing is offered that cannot be delivered, and a
 * resolver exemption that reaches an incapable session delivers nothing and
 * says so.
 *
 * Key this on the delivery field, never on `channel === 'subprocess'`:
 * the field the delivery path reads is the truth, and the channel name is
 * only ever a proxy for it.
 */
export type EngineControlPlaneCapability =
  | 'full'
  | 'chat-only'
  | 'observation-required';

export function engineControlPlaneCapability(
  matrix: Pick<EngineCapabilityMatrix, 'toolServers'>,
  observation?: ControlPlaneObservation,
): EngineControlPlaneCapability {
  const toolServers = matrix.toolServers;
  if (toolServers.state === 'native') return 'full';
  if (toolServers.state !== 'session') return 'chat-only';
  const delivery = toolServers.builtinStationControlDelivery;
  if (delivery === undefined) return 'chat-only';
  // #6067: a bounded default set is not the control plane. No observation
  // makes such an engine able to host the whole server.
  if ('scope' in delivery) return 'chat-only';
  if (delivery.basis === 'declared') return 'full';
  // `basis: 'runtime_observation'` — the cell declares a policy, not an
  // outcome. No evidence yet is NOT a no (that would be a lie about a
  // connection Station has simply never met) and NOT a yes (that would
  // offer a capability Station cannot know it has).
  if (!observation) return 'observation-required';
  return observation.mcpHttp ? 'full' : 'chat-only';
}

/**
 * Whether Station delivers tool servers to this engine beyond a chat's
 * default orchestration tools: the ones an Agent, a Project or a connection
 * names, and the ones Station adds for a coordinator. A `session` cell
 * usually means yes; one whose only delivery is the default set (#6067,
 * `scope: 'default-tools'`) means no, exactly as `unsupported` does. Read
 * this, not `toolServers.state`, wherever that is the question.
 */
export function deliversAuthoredToolServers(
  matrix: Pick<EngineCapabilityMatrix, 'toolServers'>,
): boolean {
  const cell = matrix.toolServers;
  if (cell.state !== 'session') return cell.state === 'native';
  const delivery = cell.builtinStationControlDelivery;
  return delivery === undefined || !('scope' in delivery);
}

/**
 * The engines that can host `station-control` today, named — DERIVED from
 * the matrices by the same predicate that filters what the picker offers, so
 * a surface explaining "these are the engines that can run the built-in
 * assistant" cannot drift from what the resolver will actually accept. When
 * an engine's cell gains a `builtinStationControlDelivery` mechanism (as
 * Codex's does with `'http-header-token'`) its name appears here on the
 * same commit, with no copy change anywhere.
 *
 * An engine the canonical label function cannot name is omitted rather than
 * named by its id: only the live connection can name an unknown command-backed
 * engine, and this list is about engines rather than one connection.
 *
 * This is a statement about ENGINES, so it deliberately passes
 * no observation — a `runtime_observation` cell therefore derives
 * `observation-required`, which is not `full`, and stays out of the sentence.
 * That is correct: "engines that can run it today" cannot honestly name an
 * engine class whose answer is per-connection. The sentence for those is a
 * separate one ("Station checks each one when it connects"), owned by the
 * surface that has a connection in hand.
 * `engine-capability-matrix.test.ts` pins that every CAPABLE entry does carry
 * a name, so a capable engine can never silently drop out of this sentence.
 *
 * A FUNCTION, not a module-level computed const, deliberately: a const whose
 * initializer walks `ENGINE_CAPABILITY_MATRICES` runs at import time, so
 * every bundle chunk importing anything at all from this module has to retain
 * the whole matrix — measured at +489 gzip bytes on the UI entry chunk, for a
 * sentence only the lazily-loaded engine picker ever renders. As a function
 * the cost lands in the chunk that actually calls it.
 */
export function controlPlaneCapableEngineNames(): string[] {
  return Object.values(ENGINE_CAPABILITY_MATRICES)
    .filter((matrix) => engineControlPlaneCapability(matrix) === 'full')
    .map((matrix) => engineDisplayLabel(matrix.engineId))
    .filter((name): name is string => name !== null);
}

/** One ready, engine-runtime-capable connection, as seen by the built-in
 * agent engine binding resolver below — the minimal shape both the server
 * bootstrap and the onboarding picker need. */
export interface ReadyEngineConnection {
  connectionId: EngineConnectionId;
  matrix: EngineCapabilityMatrix;
  /**
   * This connection's own runtime evidence, when Station has
   * observed it. Threaded PER CONNECTION (never projected from a
   * first-connection collapse) so the binding resolver, the server bootstrap
   * and the picker all call `engineControlPlaneCapability` with the same two
   * inputs and cannot disagree. Absent for every engine whose cell carries a
   * `declared` mechanism — the derivation ignores it there.
   */
  controlPlaneObservation?: ControlPlaneObservation;
}

/**
 * The built-in agents' (Station's own default agent,
 * `station-voice`) engine binding — `null` means Station's own engine (the
 * historical, byte-identical default), matching every other engine-identity
 * resolution in this module (`resolveEngineCapabilityMatrix`'s own "no id, no
 * connection -> station" default). A resolved non-null value always names a
 * connection the caller passed in — this function never returns a dangling id.
 */
export interface BuiltinAgentEngineBinding {
  connectionId: EngineConnectionId;
  matrix: EngineCapabilityMatrix;
  /**
   * The evidence this binding was resolved
   * ON, carried forward rather than discarded. Without it a consumer that
   * re-derives the capability from the matrix alone — the bootstrap's own
   * "bound to an external engine" log did exactly this — would report a
   * connection bound PRECISELY BECAUSE its observation said yes as
   * `observation-required`, i.e. not capable. A binding that cannot state
   * why it exists is how a receipt starts lying.
   */
  controlPlaneObservation?: ControlPlaneObservation;
}

/**
 * The single source of truth for both "idempotent, no clobber-back" (AC2)
 * and "sensible default when unchosen" (AC3):
 *
 * - `explicitConnectionId` is the persisted `AppConfig.builtinAgentEngineConnectionId`
 *   verbatim — `undefined` means "the user has never chosen" (the picker was
 *   dismissed or never acted on), `null` means "explicitly chose Station",
 *   and a string names an explicitly chosen connection. Once EITHER of the
 *   latter two is recorded, this function returns it deterministically on
 *   every call — nothing here ever recomputes a "smarter" answer over an
 *   explicit choice, which is exactly what makes re-running bootstrap
 *   idempotent: the same persisted input always resolves to the same
 *   binding, never drifting back to Station on its own.
 * - Only when nothing has ever been explicitly chosen does the sensible
 *   default apply: Station if a model connection is chat-ready, else the
 *   single ready external engine (ambiguous — two or more ready external
 *   engines with no Station model — safely defaults to Station rather than
 *   guessing which one the user meant).
 * - An explicit choice that is connected and turned on, but not ready now
 *   (`unreadyExternalEngines`: signed out, not answering, its program
 *   missing), keeps the binding. Readiness decides whether the Agent can
 *   start, which every reader asks for itself, so it says what is missing and
 *   works again as soon as the engine does. Dropping the binding instead took
 *   the Agent away until the next restart, and new chats went to another one.
 * - An explicit choice that is turned off or removed fails safe to Station for
 *   THIS resolution only; the persisted choice itself is untouched, and the
 *   connection resolves again once it is back.
 * - Only control-plane-capable engines can carry the binding (offer only
 *   capable engines, keyed off
 *   capability). The built-in default agent's whole identity is "assistant
 *   that manages Station through `station-control`"; on an engine whose
 *   `toolServers` delivery cannot carry that server, it registers, responds,
 *   and cannot do the one thing it exists for. An incapable engine is
 *   therefore treated exactly like an unready one, on BOTH branches: never
 *   auto-defaulted onto (a machine whose only ready engine cannot carry the
 *   server resolves to null rather than silently binding a decorative
 *   assistant), and an explicit choice of one fails safe for THIS resolution
 *   with the persisted choice untouched — so when an engine's matrix cell
 *   gains a `builtinStationControlDelivery` mechanism (as Codex's does with
 *   `'url-token'`), the same persisted choice starts resolving
 *   with no user action, which is the payoff of keying off the capability
 *   cell instead of an engine list. The same payoff extends to
 *   EVIDENCE arrival: for a `runtime_observation` cell the same persisted
 *   choice starts resolving the moment the connection's observation says
 *   yes, with no code change and no user action.
 */
export function resolveBuiltinAgentEngineBinding(input: {
  explicitConnectionId: EngineConnectionId | null | undefined;
  stationChatReady: boolean;
  readyExternalEngines: ReadyEngineConnection[];
  /** Connected and turned on, but not ready. Only a chosen one is ever used. */
  unreadyExternalEngines?: ReadyEngineConnection[];
}): BuiltinAgentEngineBinding | null {
  const capableEngines = input.readyExternalEngines.filter(
    // `=== 'full'` deliberately, not `!== 'chat-only'` — an
    // `observation-required` connection is one Station has never met, and
    // binding it optimistically would produce exactly the decorative
    // assistant this filter exists to prevent.
    (engine) =>
      engineControlPlaneCapability(
        engine.matrix,
        engine.controlPlaneObservation,
      ) === 'full',
  );
  if (input.explicitConnectionId !== undefined) {
    if (input.explicitConnectionId === null) return null;
    return (
      capableEngines.find(
        (engine) => engine.connectionId === input.explicitConnectionId,
      ) ??
      // Not met yet since the start, so `observation-required` is no verdict
      // here; it was capable when it was chosen.
      input.unreadyExternalEngines?.find(
        (engine) =>
          engine.connectionId === input.explicitConnectionId &&
          engineControlPlaneCapability(
            engine.matrix,
            engine.controlPlaneObservation,
          ) !== 'chat-only',
      ) ??
      null
    );
  }
  if (input.stationChatReady) return null;
  if (capableEngines.length === 1) {
    return capableEngines[0];
  }
  return null;
}

/** A declaration is product support, not permission or proof of current source readiness. */
export function externalSessionContinuationSupport(provider: string):
  | {
      state: 'native';
      basis: 'declared';
      boundary?: 'completed-turn';
      requiresSourceAffinity?: boolean;
    }
  | { state: 'unsupported' | 'unknown'; reason: string } {
  return (
    ENGINE_CAPABILITY_MATRICES[provider]?.externalSessionContinuation ?? {
      state: 'unknown',
      reason:
        'Station has not established independent continuation support for this engine.',
    }
  );
}

/** Product availability only; the command owner revalidates source authority. */
export function externalSessionContinuationAvailability(
  provider: string,
  source?: AttachedSessionSourceMetadata,
): { enabled: boolean; reason?: string } {
  const support = externalSessionContinuationSupport(provider);
  if (support.state !== 'native')
    return { enabled: false, reason: support.reason };
  if (
    support.requiresSourceAffinity &&
    (!source?.affinity?.kind || !source.affinity.ref)
  ) {
    return {
      enabled: false,
      reason: 'Waiting for the source configuration to be verified.',
    };
  }
  if (
    support.boundary === 'completed-turn' &&
    source?.completedBoundary?.kind !== 'completed-turn'
  ) {
    return {
      enabled: false,
      reason: 'No completed source turn is available for continuation.',
    };
  }
  return { enabled: true };
}
