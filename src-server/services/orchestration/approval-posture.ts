import type { ClientOriginActor } from '@kontourai/station-contracts/client-origin';
import type { AcpApprovalControl } from '@kontourai/station-contracts/engine-capability-matrix';
import type { ExecutionConfinementRecord } from '@kontourai/station-contracts/execution-confinement';
import {
  type ApprovalMode,
  approvalModeBreadth,
  type EngineId,
  isApprovalMode,
  PROVIDER_ACP,
  PROVIDER_CLAUDE,
  PROVIDER_CODEX,
  PROVIDER_MODEL_OPTION_SUPPORT,
  type StationConfinement,
} from '@kontourai/station-contracts/provider';
import { isFullAccessGrant } from '../../security/coding-authority.js';
import {
  clampToManagedCeiling,
  ManagedApprovalCeilingRefusedError,
  managedApprovalCeilingInForce,
  managedCeilingRefuses,
} from '../../security/managed-approval-ceiling.js';

/**
 * #2436: the conversation's approval posture as the SERVER orders it. See
 * docs/design/approval-posture-server-ordered.md.
 *
 * A decision is a `session.approval-mode-set` event; the latest one across
 * the conversation's sessions (by global sequence) is what every session
 * start and turn start applies, whatever path sent it. `modelOptions.
 * approvalMode` carried by a start or turn is the DEFAULT channel (the UI's
 * Station/connection default at session start, the CLI's `--approval-mode`):
 * it applies only while nothing is recorded, and is never recorded itself.
 */

/**
 * Whether this engine's adapter maps `approvalMode` to a native knob.
 *
 * Station can configure OpenCode at launch and answer standard permission
 * requests from other ACP engines.
 */
export function approvalKnobSupported(
  provider: EngineId,
  acpControl?: AcpApprovalControl,
): boolean {
  if (provider === PROVIDER_ACP)
    return acpControl === 'station' || acpControl === 'requests';
  return (
    PROVIDER_MODEL_OPTION_SUPPORT[provider]?.includes('approvalMode') === true
  );
}

/**
 * #2493/#2494: whether this engine runs `never` confined to the workspace.
 *
 * - Codex: always, with its own sandbox (`workspace-write`).
 * - Claude: inside a sandbox Station applies around the engine (a Seatbelt
 *   profile on macOS, bubblewrap on Linux).
 *   At a START the request passes through: the start resolves its
 *   confinement (a plan, or a refusal where no mechanism exists), and the
 *   adapter applies full access only once the provider has observed the
 *   profile applied, else Auto with the reason recorded. At a TURN it is
 *   lifted only for a session whose latest start recorded an observed
 *   `confined` posture (`observedConfined`), never from configuration.
 * - Every other engine (ACP): never; a confined session applies `auto`.
 */
function confinesFullAccess(
  provider: EngineId,
  phase: 'start' | 'turn',
  observedConfined: () => boolean,
): boolean {
  if (provider === PROVIDER_CODEX) return true;
  if (provider === PROVIDER_CLAUDE)
    return phase === 'start' || observedConfined();
  return false;
}

/** #2493: the mode an engine can apply for `mode` under `confinement`. */
function applicableMode(
  mode: ApprovalMode,
  provider: EngineId,
  confinement: StationConfinement,
  phase: 'start' | 'turn',
  observedConfined: () => boolean,
): ApprovalMode {
  return mode === 'never' &&
    confinement !== 'host' &&
    !confinesFullAccess(provider, phase, observedConfined)
    ? 'auto'
    : mode;
}

/**
 * #2494: whether `record` (a session's latest start record) says its engine
 * runs inside an observed confinement of at least `os-profile`.
 */
function observedConfined(
  record: ExecutionConfinementRecord | undefined,
): boolean {
  return record?.posture === 'confined' && record.level !== 'host';
}

/**
 * #5869: what a provider is about to run under, as `resolve` settled it for
 * one start or turn. These are the values handed to the adapter, not the
 * ones a rule or a person declared.
 */
export interface EffectiveApprovalPosture {
  threadId: string;
  phase: 'start' | 'turn';
  /**
   * The approval mode the engine runs under after this start or turn: the
   * mode passed with it, or, at a turn that passes none, the one this
   * process last passed that engine. Absent while the engine's own settings
   * decide.
   */
  approvalMode?: ApprovalMode;
  /** The confinement passed with this start or turn. */
  confinement: StationConfinement;
  /**
   * False when this process cannot say what the engine runs under: a turn
   * that passes no mode to an engine this process has resolved no start for.
   */
  established: boolean;
}

export interface ApprovalPostureStore {
  latestApprovalModeDecision(threadIds: readonly string[]):
    | {
        threadId: string;
        approvalMode: unknown;
        globalSequence: number;
        actor?: unknown;
        source?: unknown;
      }
    | undefined;
  conversationForSession(
    sessionId: string,
  ): { conversationId: string } | undefined;
  conversationSessions(
    conversationId: string,
  ): readonly { sessionId: string }[];
  /** #3290: an engine on these threads reported a Station-applied mode. */
  engineReportedApprovalMode?(threadIds: readonly string[]): boolean;
}

export interface ApprovalPostureDecision {
  approvalMode: ApprovalMode;
  /** The recorded event's server global sequence. */
  sequence: number;
  /** #1796: the thread the decision was recorded on. */
  threadId: string;
  /**
   * #1796: who recorded it, from the event's server-derived
   * `clientOrigin.actor`; `undefined` on events from before it existed.
   */
  actor?: ClientOriginActor;
  /**
   * #4518: `personal-default` when the decision records a person's saved
   * default rather than a pick. It is applied as a default: lowered to the
   * managed ceiling in force, never refused for being above it.
   */
  source?: 'personal-default';
}

function parseActor(value: unknown): ClientOriginActor | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const actor = value as { kind?: unknown; deviceId?: unknown };
  if (actor.kind === 'device')
    return typeof actor.deviceId === 'string' && actor.deviceId
      ? { kind: 'device', deviceId: actor.deviceId }
      : undefined;
  if (
    actor.kind === 'operator' ||
    actor.kind === 'internal' ||
    actor.kind === 'unknown'
  )
    return { kind: actor.kind };
  return undefined;
}

function concrete(mode: unknown): ApprovalMode | undefined {
  return isApprovalMode(mode) && mode !== 'connection-default'
    ? mode
    : undefined;
}

/**
 * #4518: a default's posture, lowered to the managed approval ceiling. A
 * default is never refused for being above it: a new thread whose default is
 * broader starts at the ceiling instead.
 */
function concreteWithinCeiling(mode: unknown): ApprovalMode | undefined {
  const posture = concrete(mode);
  return posture ? clampToManagedCeiling(posture) : undefined;
}

/**
 * #4518: whether the managed ceiling rules out full access. Then no session
 * runs `host`: a grant cannot be minted (`mayGrantFullAccess`), and a `host`
 * stamp or a `never` recorded before the policy was installed lets Claude
 * spawn holding the bypass grant, which nothing under the ceiling may use.
 */
function ceilingRulesOutFullAccess(): boolean {
  return managedCeilingRefuses('never');
}

/**
 * The default posture below a decision: the Agent's own, then this
 * Station's (#2436 §4.9). `ApprovalPosture` applies it at a start and for a
 * Default pick; an Agent write reads it to see what the write leaves in
 * force (#2377 slice C1).
 */
export function effectiveDefaultPosture(
  agentDefault: unknown,
  stationDefault: unknown,
): ApprovalMode | undefined {
  return concrete(agentDefault) ?? concrete(stationDefault);
}

/**
 * Whether `pick` is at least as strict as `standing` in a way that cannot
 * change later. A Default (`connection-default`) is never ranked, on either
 * side: what it resolves to depends on the Agent and Station defaults, which
 * can be edited after the pick is recorded, so a ranking made at record time
 * could go stale. Ask is at least as strict as any posture, a Default
 * included; Auto only against a concrete `auto` or `never`.
 */
function atLeastAsStrict(pick: ApprovalMode, standing: ApprovalMode): boolean {
  if (pick === 'ask') return true;
  if (pick === 'connection-default' || standing === 'connection-default')
    return false;
  return approvalModeBreadth(pick) <= approvalModeBreadth(standing);
}

/** The facts a start's Project approval layer is resolved from. */
export interface ApprovalPostureProjectStart {
  projectSlug: string;
  userId?: string;
  /** A person's interactive chat (`isPersonChatStart`): may inherit `last-used`. */
  lastUsedApplies: boolean;
  mayGrantFullAccess: boolean;
}

export class ApprovalPosture {
  /**
   * Threads to which Station itself passed a concrete posture (a start or a
   * turn it resolved). A Default pick on such a thread must move the engine
   * off what Station set; on a thread Station never set, the engine's own
   * configuration is already the default (#1950). Cleared when the session
   * exits, so a respawned engine starts clean.
   *
   * #2898: each entry also keeps the mode Station last passed and the
   * confinement the engine was started under (`undefined` when this
   * process did not start it), which `reconfinedMode` compares a turn's
   * confinement against.
   */
  private readonly stationApplied = new Map<
    string,
    { mode: ApprovalMode; startConfinement?: StationConfinement }
  >();

  /**
   * #5869: the mode each engine runs under as this process last settled it
   * (`undefined`: its own settings), set at every resolved start and at every
   * turn that passes a mode. A thread with no entry has had no start resolved
   * by this process, so what its engine runs under is not known here.
   */
  private readonly effectiveModes = new Map<string, ApprovalMode | undefined>();

  constructor(
    private readonly deps: {
      store?: ApprovalPostureStore;
      /** This Station's `AppConfig.defaultApprovalMode`. Loaded per call. */
      resolveStationDefault?: () => Promise<ApprovalMode | undefined>;
      /** The Agent's own default (`AgentSpec.execution.approvalMode`). */
      resolveAgentDefault?: (
        agentSlug: string,
      ) => Promise<ApprovalMode | undefined>;
      /**
       * The start's Project layer, below the Agent's default and above the
       * Station's (`ProjectChatDefaultsService.approvalDefault`). Read per
       * start, like the Station default.
       */
      resolveProjectDefault?: (
        project: ApprovalPostureProjectStart,
      ) => Promise<ApprovalMode | undefined> | ApprovalMode | undefined;
      /**
       * #2494: the confinement record of the thread's latest start, as its
       * engine's adapter observed it. Absent: no session counts as confined.
       */
      observedConfinement?: (
        threadId: string,
      ) => ExecutionConfinementRecord | undefined;
      /**
       * #5869: told what each start or turn is about to run under, after it
       * is settled and before anything is recorded or reaches the adapter.
       * Throws to refuse that start or turn.
       */
      admitEffective?: (effective: EffectiveApprovalPosture) => void;
    },
  ) {}

  /** The thread's conversation's sessions (the thread itself at least). */
  private conversationThreads(threadId: string): string[] {
    const store = this.deps.store;
    const lineage = store?.conversationForSession(threadId);
    if (!store || !lineage) return [threadId];
    return [
      threadId,
      ...store
        .conversationSessions(lineage.conversationId)
        .map((session) => session.sessionId),
    ];
  }

  /** The latest recorded decision for the thread's conversation. */
  decision(threadId: string): ApprovalPostureDecision | undefined {
    const latest = this.deps.store?.latestApprovalModeDecision(
      this.conversationThreads(threadId),
    );
    if (!latest || !isApprovalMode(latest.approvalMode)) return undefined;
    const actor = parseActor(latest.actor);
    return {
      approvalMode: latest.approvalMode,
      sequence: latest.globalSequence,
      threadId: latest.threadId,
      ...(actor ? { actor } : {}),
      ...(latest.source === 'personal-default'
        ? { source: 'personal-default' as const }
        : {}),
    };
  }

  /**
   * #1796: which default, if any, puts `agentSlug`'s sessions at `never`:
   * the Agent's own, else this Station's. A revocation lists, and never
   * changes, a session whose full access comes from a default.
   */
  async fullAccessDefaultSource(
    agentSlug: string | undefined,
  ): Promise<'agent-default' | 'station-default' | undefined> {
    const agent = agentSlug
      ? concreteWithinCeiling(await this.deps.resolveAgentDefault?.(agentSlug))
      : undefined;
    if (agent) return agent === 'never' ? 'agent-default' : undefined;
    return concreteWithinCeiling(await this.deps.resolveStationDefault?.()) ===
      'never'
      ? 'station-default'
      : undefined;
  }

  /**
   * #2493: whether the conversation's latest recorded decision is a concrete
   * `never`. Every writer of a decision is a route that refuses `never`
   * unless `mayGrantFullAccess` holds (`/commands` `setApprovalMode`, and a
   * pick carried on `/chat`, `/chat/:id/continue` or a handoff): the operator
   * in person or a device holding `approval:full-access`, never Station's
   * internal principal, marked as an agent's tool or not. So a recorded
   * `never` is itself a grant of `host`.
   */
  private recordedFullAccess(threadId: string): boolean {
    return this.decision(threadId)?.approvalMode === 'never';
  }

  /**
   * #2493: the confinement a session START runs in. `host` only when the
   * start's caller proved it may grant full access (`grant`, minted from the
   * request by `fullAccessGrantFor` and checked by `instanceof`, so nothing
   * parsed from JSON satisfies it), or the conversation's recorded decision
   * is a concrete `never`. Everything else is `workspace`.
   */
  startConfinement(threadId: string, grant: unknown): StationConfinement {
    if (ceilingRulesOutFullAccess()) return 'workspace';
    return isFullAccessGrant(grant) || this.recordedFullAccess(threadId)
      ? 'host'
      : 'workspace';
  }

  /**
   * #2493: the confinement of a session that already started: a turn, a
   * dormant respawn, a credential-profile restart or recovery replay. `stamp`
   * is the server's start stamp (`STATION_CONFINEMENT_METADATA_KEY`); a
   * missing or unknown stamp (a session from before #2493) counts as
   * `workspace`. Never derived from an approval mode a turn or replay
   * carries: that is exactly the value a confined caller controls.
   *
   * #2493 review F2, closed for new picks by #2377 slice C1: a Default pick
   * resolves to the Agent's and Station's defaults, even when that is
   * `never`, and on a `host`-stamped session that `never` runs unconfined.
   * Recording such a Default now needs the full-access grant
   * (`pickReachesFullAccess`). Still accepted: a default edited to `never`
   * AFTER a Default pick was recorded reaches that session without a new
   * pick.
   */
  standingConfinement(threadId: string, stamp: unknown): StationConfinement {
    if (ceilingRulesOutFullAccess()) return 'workspace';
    return stamp === 'host' || this.recordedFullAccess(threadId)
      ? 'host'
      : 'workspace';
  }

  /**
   * Compare-and-set (#2436 MEDIUM-1, narrowed by the orchestrator's decisions
   * of 2026-09-23): the decision that stands against a pick made having seen
   * `basedOnSequence` (`null`: having seen none), or `undefined` when the pick
   * may be recorded.
   *
   * Only a pick that is not provably at least as strict as the standing
   * decision is held to the basis (`atLeastAsStrict`). Ask is always
   * recorded, so a second device's Ask on a full-access session is never
   * refused for not having seen that session's history. A Default pick is
   * always held to its basis: it is ranked by nothing, because what it
   * resolves to can change after it is recorded.
   */
  supersedingDecision(
    threadId: string,
    pick: ApprovalMode,
    basedOnSequence: number | null,
  ): ApprovalPostureDecision | undefined {
    const standing = this.decision(threadId);
    if (!standing) return undefined;
    if (basedOnSequence !== null && standing.sequence <= basedOnSequence)
      return undefined;
    return atLeastAsStrict(pick, standing.approvalMode) ? undefined : standing;
  }

  /**
   * The defaults below a decision at a session START: a delegated Session's
   * inherited level (`inherited`, the delegating chat's `effectiveLevel`),
   * then the Agent's own, then the start's Project's, then this Station's.
   * An engine connection's `config.approvalMode` is not a layer here: no
   * writer persists it (`sanitizeRuntimeConfig` keeps only named keys).
   *
   * The inherited and Project layers are start-only on purpose: a recorded
   * Default pick (`resolveDefaultPick`) and the full-access checks over it
   * keep reading the Agent and Station defaults, so neither widens anything
   * they decide. The inherited level is a default like the others: never a
   * decision, so it grants no `host` confinement (`startConfinement`), and
   * it is lowered to the managed ceiling.
   */
  private async defaultPosture(input: {
    inherited?: ApprovalMode;
    agentSlug?: string;
    capturedAgent?: { approvalMode?: ApprovalMode };
    project?: Omit<ApprovalPostureProjectStart, 'mayGrantFullAccess'>;
    confinement?: StationConfinement;
  }): Promise<ApprovalMode | undefined> {
    const inherited = concreteWithinCeiling(input.inherited);
    if (inherited) return inherited;
    // A foreground invocation admission captured the Agent's definition when
    // it was admitted; the start must consume that, never reread the store
    // (a reread could see a definition the admission did not). A read that
    // fails is not "no default": it propagates and fails the start, like the
    // credential-profile pin read beside it.
    // Both sources are the Agent's EFFECTIVE default: for a plugin-owned
    // Agent, the operator's override, else the plugin's own value short of
    // full access (`agent-approval-overrides.ts`, applied at the read seam).
    // #4518: every layer here is a default, lowered to the managed ceiling.
    const agent = input.capturedAgent
      ? concreteWithinCeiling(input.capturedAgent.approvalMode)
      : input.agentSlug
        ? concreteWithinCeiling(
            await this.deps.resolveAgentDefault?.(input.agentSlug),
          )
        : undefined;
    if (agent) return agent;
    // A recorded full access is re-applied only to a start that may grant it
    // itself: at a start with no recorded decision, `host` confinement is
    // exactly the caller's minted grant (`startConfinement`).
    const project =
      input.project && input.confinement
        ? concreteWithinCeiling(
            await this.deps.resolveProjectDefault?.({
              ...input.project,
              mayGrantFullAccess: input.confinement === 'host',
            }),
          )
        : undefined;
    if (project) return project;
    return concreteWithinCeiling(
      effectiveDefaultPosture(
        undefined,
        await this.deps.resolveStationDefault?.(),
      ),
    );
  }

  /**
   * Whether a layer above a person's personal per-engine default decides a
   * new chat's posture: the Agent's own default, then the start's Project
   * layer. Only when neither does is the personal default recorded
   * (`OrchestrationService.recordPersonalApprovalDefault`), so the order is
   * explicit pick, Agent, Project, personal default, Station.
   */
  async decidesAbovePersonalDefault(input: {
    agentSlug?: string;
    project?: Omit<ApprovalPostureProjectStart, 'mayGrantFullAccess'>;
    mayGrantFullAccess: boolean;
  }): Promise<boolean> {
    if (
      input.agentSlug &&
      concrete(await this.deps.resolveAgentDefault?.(input.agentSlug))
    )
      return true;
    if (!input.project) return false;
    return (
      concrete(
        await this.deps.resolveProjectDefault?.({
          ...input.project,
          mayGrantFullAccess: input.mayGrantFullAccess,
        }),
      ) !== undefined
    );
  }

  /**
   * The `modelOptions` a start or turn on `threadId` must carry to the
   * adapter. An engine with no knob gets its options untouched: a posture is
   * a request nothing there can honour, and sending it would be refused as an
   * unsupported option.
   *
   * - A recorded decision wins. A recorded Default resolves through
   *   `resolveDefaultPick`.
   * - Otherwise a posture the start or turn carries (`station chat
   *   --approval-mode`, an older remote client) applies as sent.
   * - Otherwise, at a session START only, the defaults apply (Agent, then
   *   Station). A turn on a live session sends nothing: a default is the
   *   posture a session starts in, and re-requesting it would let an edit of
   *   the setting reconfigure a running chat (#2144 slice 6).
   * - #2898 (owner decision 2026-09-27), the one exception to that: while
   *   the session's confinement is not the one its engine was started under
   *   (a device's full access was revoked, so its `host` stamp now applies
   *   as `workspace`), the turn re-sends the mode Station last passed that
   *   engine, applied under the confinement that holds now. It is the mode
   *   the engine already runs, never a re-read default, so an edited default
   *   still reconfigures nothing, and an ordinary turn still sends nothing.
   *
   * #2493: on an engine with no confinement for it, `never` in a
   * `workspace` session is applied as `auto`, so the engine is never spawned
   * or turned with its permission checks bypassed on a caller's say-so.
   * Codex keeps `never` and confines it with its sandbox
   * (codex-approval-mode.ts); Claude keeps it as `confinesFullAccess` says.
   */
  async resolve(input: {
    threadId: string;
    provider: EngineId;
    phase: 'start' | 'turn';
    agentSlug?: string;
    /** The Agent execution config a foreground admission captured. */
    capturedAgent?: { approvalMode?: ApprovalMode };
    /** The start's Project, for its approval layer; see `defaultPosture`. */
    project?: Omit<ApprovalPostureProjectStart, 'mayGrantFullAccess'>;
    /**
     * A delegated Session's inherited start level, from server state only
     * (`OrchestrationService.delegationApprovalDefault`); see
     * `defaultPosture`. Read at a START only.
     */
    inherited?: ApprovalMode;
    modelOptions?: Record<string, unknown>;
    /** `startConfinement` or `standingConfinement`; required so every caller states it. */
    confinement: StationConfinement;
    /** #3290: an ACP thread's connection answer (`acpApprovalControl`). */
    acpControl?: AcpApprovalControl;
  }): Promise<Record<string, unknown> | undefined> {
    if (!approvalKnobSupported(input.provider, input.acpControl)) {
      // No knob: the engine's own settings decide, at every start and turn.
      this.settle(input, undefined);
      return input.modelOptions;
    }
    const decision = this.decision(input.threadId);
    // #4518, the turn-start gate: a thread whose recorded pick is above the
    // managed ceiling starts no turn, and no (re)start, until someone lowers
    // its mode. Its engine keeps whatever it ran; nothing reaches it. A
    // recorded personal default is not a pick: it is lowered below instead,
    // so it follows the ceiling in force now, whatever it was when recorded.
    if (
      decision &&
      decision.source !== 'personal-default' &&
      managedCeilingRefuses(decision.approvalMode)
    )
      throw new ManagedApprovalCeilingRefusedError();
    const { approvalMode: carried, ...rest } = input.modelOptions ?? {};
    let mode: ApprovalMode | undefined;
    if (decision) {
      mode = await this.decidedMode(decision, {
        ...input,
        durableTakeover:
          input.provider === PROVIDER_ACP && input.acpControl === 'station',
      });
    } else {
      // #4518: a carried posture is the default channel (a client's default,
      // an automation's or a webhook's), so it is lowered, not refused.
      mode =
        concreteWithinCeiling(carried) ??
        (input.phase === 'start'
          ? await this.defaultPosture(input)
          : this.reconfinedMode(input.threadId, input.confinement));
    }
    // #4518: under a managed ceiling Station never leaves the posture to the
    // engine's own settings, which can be broader (a Claude settings
    // `defaultMode`, a Codex `approval_policy`). Where nothing above decides
    // it sends Ask, which is at or below any ceiling: at every start (a new
    // engine process keeps nothing Station applied to the one before), and
    // at a turn on an engine this process has applied nothing to (one a
    // previous process started). Ask, not the ceiling: the engine's own
    // default may be stricter, and Station must not widen it.
    if (
      !mode &&
      managedApprovalCeilingInForce() !== undefined &&
      (input.phase === 'start' || !this.stationApplied.has(input.threadId))
    )
      mode = 'ask';
    if (!mode) {
      this.settle(input, undefined);
      return Object.keys(rest).length > 0 ? rest : undefined;
    }
    const applied = applicableMode(
      mode,
      input.provider,
      input.confinement,
      input.phase,
      () => observedConfined(this.deps.observedConfinement?.(input.threadId)),
    );
    this.settle(input, applied);
    const startConfinement =
      input.phase === 'start'
        ? input.confinement
        : this.stationApplied.get(input.threadId)?.startConfinement;
    this.stationApplied.set(input.threadId, {
      mode,
      ...(startConfinement ? { startConfinement } : {}),
    });
    return { ...rest, approvalMode: applied };
  }

  /**
   * #5869: the one point every start and turn passes with the values its
   * engine is about to run under. `passed` is the mode handed to the adapter
   * with this start or turn, or `undefined` when none is. A turn that passes
   * none leaves the engine on what this process last settled for it. The
   * observer (`admitEffective`) may throw to refuse; nothing is recorded
   * then.
   */
  private settle(
    input: {
      threadId: string;
      phase: 'start' | 'turn';
      confinement: StationConfinement;
    },
    passed: ApprovalMode | undefined,
  ): void {
    const keeps = input.phase === 'turn' && passed === undefined;
    const known = this.effectiveModes.has(input.threadId);
    const approvalMode = keeps
      ? this.effectiveModes.get(input.threadId)
      : passed;
    this.deps.admitEffective?.({
      threadId: input.threadId,
      phase: input.phase,
      ...(approvalMode ? { approvalMode } : {}),
      confinement: input.confinement,
      established: !keeps || known,
    });
    if (!keeps) this.effectiveModes.set(input.threadId, passed);
  }

  /**
   * The posture a recorded decision stands for: a Default through
   * `resolveDefaultPick`, a personal default lowered to the ceiling in
   * force, a pick as recorded. `resolve` applies it; `effectiveLevel`
   * reports it.
   */
  private async decidedMode(
    decision: ApprovalPostureDecision,
    input: {
      threadId: string;
      agentSlug?: string;
      capturedAgent?: { approvalMode?: ApprovalMode };
      durableTakeover?: boolean;
    },
  ): Promise<ApprovalMode | undefined> {
    if (decision.approvalMode === 'connection-default')
      return this.resolveDefaultPick(input);
    return decision.source === 'personal-default'
      ? clampToManagedCeiling(decision.approvalMode)
      : decision.approvalMode;
  }

  /**
   * The approval level `threadId`'s chat runs at, as Station decided it, before
   * any confinement mapping (`applicableMode`): its conversation's recorded
   * decision (a Default resolved for `agentSlug`), else the mode Station last
   * passed its engine, else `undefined` (the engine's own settings decide, or
   * this process never started it). The one derivation of "the parent's
   * level" a delegated Session starts at
   * (`OrchestrationService.delegationApprovalDefault`).
   */
  async effectiveLevel(input: {
    threadId: string;
    agentSlug?: string;
  }): Promise<ApprovalMode | undefined> {
    const decision = this.decision(input.threadId);
    const mode = decision
      ? await this.decidedMode(decision, input)
      : this.stationApplied.get(input.threadId)?.mode;
    return concrete(mode);
  }

  /**
   * #2377 slice C1: whether recording `pick` on `threadId` would run an
   * engine at `never` unconfined, which is what full access means here.
   *
   * - `never` itself: recording it makes the conversation `host`
   *   (`recordedFullAccess`).
   * - A Default: a decision governs every session of the conversation
   *   (`decision` reads the whole lineage), so each is checked, not only the
   *   one the pick names. Once recorded, each session's confinement is its
   *   start `stamp` again, and the Default resolves for it as `resolve`
   *   applies it (its own Agent, `resolveDefaultPick`). Full access when any
   *   `host`-stamped session resolves to `never`. On `workspace` sessions the
   *   same Default runs confined, which the owner decided a member may pick
   *   without a grant (2026-09-23, fork 1). A session added later starts in
   *   its own starter's confinement (`startConfinement`), and a Default is
   *   not a recorded `never`, so it inherits no `host`.
   * - Ask and Auto: never.
   *
   * `startOf` reads a session's start stamp and Agent; `agentSlug` stands in
   * for a named thread that has no session yet.
   */
  async pickReachesFullAccess(input: {
    threadId: string;
    pick: ApprovalMode;
    agentSlug?: string;
    startOf: (threadId: string) => { stamp: unknown; agentSlug?: string };
  }): Promise<boolean> {
    if (input.pick === 'never') return true;
    if (input.pick !== 'connection-default') return false;
    for (const threadId of new Set(this.conversationThreads(input.threadId))) {
      const start = input.startOf(threadId);
      if (start.stamp !== 'host') continue;
      const agentSlug =
        start.agentSlug ??
        (threadId === input.threadId ? input.agentSlug : undefined);
      const resolved = await this.resolveDefaultPick({
        threadId,
        ...(agentSlug ? { agentSlug } : {}),
      });
      if (resolved === 'never') return true;
    }
    return false;
  }

  /**
   * #2409: a Default pick resolved to something the engine will actually
   * apply. An absent mode is a no-op for both adapters (Claude calls no
   * `setPermissionMode`; Codex omits its knobs and keeps the previous pair),
   * so sending nothing would leave a session Station put at full access
   * there, while the chat claimed Default.
   *
   * 1. The Agent's own default, then this Station's default.
   * 2. Else, on a thread Station set a posture on: `ask`, each engine's own
   *    standard mode (Claude `default`; Codex `untrusted`/`workspace-write`).
   *    The engine's configured default cannot be observed once Station has
   *    overridden it at spawn, and `ask` is at least as strict as any
   *    posture, so it can never be the looser choice. The applied report
   *    then names it, so the chip does not claim more than happened.
   * 3. Else nothing: the engine's own configuration IS the default.
   */
  private async resolveDefaultPick(input: {
    threadId: string;
    agentSlug?: string;
    capturedAgent?: { approvalMode?: ApprovalMode };
    /**
     * #3290: whether Station's takeover must outlive this process's memory.
     * A Station-governed ACP engine (OpenCode) relaunches on its own
     * settings when nothing is sent, so after a respawn a Default pick would
     * silently hand it back while the chip still reads Ask. The engine's own
     * durable report that it ran a Station mode decides instead.
     */
    durableTakeover?: boolean;
  }): Promise<ApprovalMode | undefined> {
    // Agent and Station only, never the start's Project layer (see
    // `defaultPosture`): `resolve` spreads its whole start input in here.
    const configured = await this.defaultPosture({
      ...(input.agentSlug ? { agentSlug: input.agentSlug } : {}),
      ...(input.capturedAgent ? { capturedAgent: input.capturedAgent } : {}),
    });
    if (configured) return configured;
    if (this.stationApplied.has(input.threadId)) return 'ask';
    return input.durableTakeover &&
      this.deps.store?.engineReportedApprovalMode?.(
        this.conversationThreads(input.threadId),
      )
      ? 'ask'
      : undefined;
  }

  /**
   * #2898: the mode a turn with nothing recorded or carried re-applies: the
   * one Station last passed the engine, while the session's confinement
   * differs from the one the engine started under. Otherwise `undefined`
   * (#2144 slice 6).
   *
   * Sent on every such turn rather than once, so a turn that fails before
   * its engine takes it cannot leave the engine at its start posture; both
   * adapters treat a repeated mode as no change (Claude calls
   * `setPermissionMode` only when the mode differs, Codex sends a sandbox
   * policy only when it differs). Re-granting the scope makes the
   * confinement match again: nothing is sent, and the engine stays at the
   * confined mode until it restarts, which is never looser.
   */
  private reconfinedMode(
    threadId: string,
    confinement: StationConfinement,
  ): ApprovalMode | undefined {
    const applied = this.stationApplied.get(threadId);
    return applied?.startConfinement && applied.startConfinement !== confinement
      ? applied.mode
      : undefined;
  }

  /**
   * #3290: what Station last applied on `threadId`, and putting it back.
   * `resolve` records a mode before the engine takes it; an engine that
   * refuses the mode (an OpenCode whose own rules would override it) still
   * runs what it ran before, and a Default pick must resolve against that,
   * not against the mode that never applied.
   */
  appliedOf(
    threadId: string,
  ): { mode: ApprovalMode; startConfinement?: StationConfinement } | undefined {
    return this.stationApplied.get(threadId);
  }

  restoreApplied(
    threadId: string,
    prior:
      | { mode: ApprovalMode; startConfinement?: StationConfinement }
      | undefined,
  ): void {
    if (prior) this.stationApplied.set(threadId, prior);
    else this.stationApplied.delete(threadId);
    // The engine refused the mode `resolve` settled, so it still runs what
    // it ran before.
    if (this.effectiveModes.has(threadId))
      this.effectiveModes.set(threadId, prior?.mode);
  }

  /**
   * #3290: why a Default pick on a Station-governed ACP thread would still
   * request a mode, or `undefined` when it requests nothing (the engine's
   * own settings). Read by the governance refusal, so its advice about
   * Default is true for this chat.
   */
  async defaultPickRequest(input: {
    threadId: string;
    agentSlug?: string;
    capturedAgent?: { approvalMode?: ApprovalMode };
  }): Promise<'configured' | 'takeover' | undefined> {
    if (await this.defaultPosture(input)) return 'configured';
    return (await this.resolveDefaultPick({ ...input, durableTakeover: true }))
      ? 'takeover'
      : undefined;
  }

  forgetThread(threadId: string): void {
    this.effectiveModes.delete(threadId);
    this.stationApplied.delete(threadId);
  }
}
