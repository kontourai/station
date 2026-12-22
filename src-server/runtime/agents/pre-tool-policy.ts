import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  externalMcpToolApprovalIdentity,
  mcpToolApprovalKey,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import { toolRequestChangesAuthority } from '@kontourai/station-shared/tool-request-preview';
import { readMemoryPitfall } from '../../knowledge-store/memory-pitfall.js';
import {
  type DestructiveCommandVerdict,
  destructiveCommandVerdict,
} from '../../security/destructive-commands.js';
import { managedCeilingRefuses } from '../../security/managed-approval-ceiling.js';
import type { AgentPolicyService } from '../../services/agents/agent-policy-service.js';
import type { ApprovalGuardianService } from '../../services/approvals/approval-guardian.js';
import {
  type GuardianDenialLedger,
  sharedGuardianDenialLedger,
} from '../../services/approvals/guardian-conversation.js';
import { recordPersonApprovedExternalTool } from '../../services/plugins/mediated-untrusted-content-gate.js';
import {
  isPersistenceRelevantTool,
  shellToolCommand,
  untrustedPersistenceTarget,
} from '../../services/plugins/untrusted-persistence-protection.js';
import { approvalGuardianOps, toolDenials } from '../../telemetry/metrics.js';
import { errorMessage } from '../../utils/error-message.js';
import type { MCPToolNameMappingEntry } from '../tools/mcp-tool-names.js';
import type {
  InvocationContext,
  ToolCallContext,
  ToolCallDenial,
  UnattendedGrantResolution,
} from '../types.js';
import { isDelegatedToolAllowed } from './delegation.js';
import {
  approvalGuardianReason,
  type QuotedDenialText,
  stationDenial,
} from './denial-message.js';

type ToolDenialReason =
  | 'stale_generation'
  | 'delegated_tool_blocked'
  | 'policy_config_protection'
  | 'guardian_denied'
  | 'guardian_deferred_unattended'
  | 'delegation_deny_approvals'
  | 'unattended_grant_denied'
  | 'no_approval_channel'
  | 'policy_evaluation_failed'
  | 'project_tool_policy'
  | 'untrusted_content_denied'
  | 'untrusted_persistence_protection'
  | 'pull_request_watch_refusal'
  | 'destructive_command';

/**
 * `defer` means "Station's policy is not deciding this call; the engine's own
 * permission flow owns it". An engine adapter must NEVER translate it into
 * Claude's `PreToolUse` `permissionDecision: 'defer'`, which is a different
 * contract entirely — that value asks the engine to hand the call back to the
 * SDK host to execute, and the engine ends the turn unresolved when nobody
 * does (#1536 finding B1). Translate it to whatever the engine's own flow is,
 * or to no opinion at all.
 */
export type PreToolPolicyDecision =
  | {
      behavior: 'allow';
      /**
       * #2933: the allow came from a tool-level grant (`isGranted`: the
       * agent's `tools.autoApprove` patterns or an intrinsic grant). Such a
       * grant covers plain calls to the tool, never an escalation or a plan
       * exit, and it is decided from the tool name alone, before the engine
       * has said whether this call escalates. An external adapter must
       * therefore not let it answer a request the engine marks as one; see
       * the Claude and ACP adapters.
       *
       * #2947: the same limit holds for an allow without this marker, which
       * on the external path is the approval guardian's. The marker only
       * tells the Claude adapter which allow it re-derives from the agent's
       * patterns in `canUseTool` and which it must carry there itself.
       */
      toolGrant?: true;
    }
  | {
      behavior: 'deny';
      denial: ToolCallDenial;
      staleGeneration?: true;
      /** A change is still being applied: the text says to retry. */
      generationSettling?: true;
    }
  | {
      behavior: 'ask';
      required?: true;
      guardianReason?: string;
      /** Station's own words for why this call asks. */
      reason?: string;
      /** The answer is for this call alone: no session grant covers it. */
      singleCall?: true;
    }
  | { behavior: 'defer' };

/**
 * An external adapter supplies derived names for matching only. The original
 * tool context remains authoritative for grants, display, and receipts.
 */
export interface PreToolPolicyToolIdentity {
  delegationToolName: string;
  configProtectionToolName: string;
}

export type StagedPreToolPolicyEvaluator = (
  tool: ToolCallContext,
  invocation: InvocationContext,
  options: {
    /** Claude has an SDK-owned interactive permission callback. */
    interaction: 'managed' | 'external';
    /** True only when managed hooks can actually ask a current requester. */
    hasInteractiveApproval?: boolean;
    identity?: PreToolPolicyToolIdentity;
    /**
     * The engine is running at full access (Claude `bypassPermissions`):
     * an untrusted-content ask is not raised. Refusals still apply.
     */
    fullAccess?: boolean;
    /** The folder a shell command starts in, where the engine reports one. */
    cwd?: string;
    /**
     * An operator-signed Autopilot grant is active for this session or its
     * ancestor conversation tree. Hard security denies still run first;
     * non-hard-deny approvals (including delegated child `denyApprovals`)
     * auto-allow without prompting.
     */
    autopilotActive?: boolean;
    /** The adapter can answer a proved workspace read after Station's policy checks. */
    engineWorkspaceRead?: true;
  },
) => Promise<PreToolPolicyDecision>;

/**
 * #5066: what a watching Task's agent may not do. `deny` refuses the call;
 * `ask` puts it to a person as a required question. Undefined: no opinion.
 */
export type PullRequestWatchPolicy = (input: {
  /** The engine's conversation for the call (a Session id on an external engine). */
  conversationId: string | undefined;
  toolName: string;
  /** The operation's own name, as the persistence check reads it. */
  operationName: string;
  toolArgs: unknown;
}) => { decision: 'deny' | 'ask'; predicate: string } | undefined;

interface StagedPreToolPolicyDeps {
  /** #5066: refusals for a watching Task's agent; see {@link PullRequestWatchPolicy}. */
  pullRequestWatchPolicy?: PullRequestWatchPolicy;
  projectToolPolicy?: (
    invocation: InvocationContext,
    tool: ToolCallContext,
  ) => void;
  spec: AgentSpec;
  agentPolicyService?: AgentPolicyService;
  approvalGuardian?: ApprovalGuardianService;
  /** #4827: defaults to the ledger shared by every Agent's evaluator. */
  guardianDenialLedger?: GuardianDenialLedger;
  /**
   * Whether the hooks deciding this call belong to the Agent generation in
   * force now. `'settling'`: a configuration change is being applied or
   * re-read, so the same call may pass shortly. `false`: what this session
   * was launched with was replaced, and only a restarted engine session runs
   * under the new configuration.
   */
  isCurrentRuntimeGeneration?: () => boolean | 'settling';
  resolveUnattendedGrant?: (
    tool: ToolCallContext,
    invocation: InvocationContext,
  ) => Promise<UnattendedGrantResolution>;
  toolNameMapping: Map<string, MCPToolNameMappingEntry>;
  toolApprovalRules?(tool: ToolCallContext): AgentSpec['tools'];
  isGranted(tool: ToolCallContext): boolean;
  /**
   * #2613: the agent's explicit `tools.unattendedAutoApprove` opt-in. Asked
   * only for a Station-engine call nobody can consent to — no interactive
   * requester, or a delegated child that may not grant approvals — and only
   * after the approval guardian: in enforce mode a guardian deny or defer
   * both refuse the call before this is asked. Absent ⇒ no opt-in.
   */
  isUnattendedGranted?(tool: ToolCallContext): boolean;
  /**
   * #3483: the person's untrusted-content permission for this call, or
   * `undefined` when the turn has read no untrusted content or the tool is
   * declared read-only. `ask` is answered like an authored ask-before-use;
   * `allow` leaves the decision to the stages below.
   */
  untrustedContentPermission?(
    tool: ToolCallContext,
    invocation: InvocationContext,
  ): Promise<'ask' | 'allow' | 'deny' | undefined>;
  /**
   * #4828: whether this conversation has read content written by others
   * (an untrusted integration's result or an engine-native web read). After
   * that, writes to known agent-instruction and git-hook or git
   * configuration locations are denied by path, and a shell command naming
   * one asks the person (`untrusted-persistence-protection.ts`). This is a
   * best-effort early check; it does not contain git hook execution
   * (#4860). Absent: no check.
   */
  untrustedContentRead?(invocation: InvocationContext): Promise<boolean>;
  /**
   * Whether an active, operator-signed Autopilot grant covers `invocation`.
   * Evaluated live after all hard security denies.
   */
  autopilotActive?: (invocation: InvocationContext) => boolean;
  /**
   * #256: keeps a refused destructive command where the operator can read it
   * (the security audit log). The refusal stands whether or not it is kept.
   */
  recordDestructiveRefusal?: (refusal: {
    verdict: DestructiveCommandVerdict;
    tool: ToolCallContext;
    invocation: InvocationContext;
  }) => void;
  logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
    info(message: string, meta?: Record<string, unknown>): void;
  };
}

/**
 * Every denial this evaluator produces, composed in one place.
 *
 * archive#3210: the tool name is passed SEPARATELY from the prose and is
 * interpolated only inside `denial-message.ts`, so a new stage added below
 * cannot accidentally put an unbounded, newline-carrying tool name into
 * Station's own sentence — the signature does not offer a way to. Foreign
 * text (an LLM guardian's verdict, an external hook's output) has its own
 * parameter, and is bounded, quoted and attributed rather than being spliced
 * into the sentence as if Station had said it.
 */
function deny(
  reason: ToolDenialReason,
  toolName: string,
  predicate: string,
  quoted?: QuotedDenialText,
): Extract<PreToolPolicyDecision, { behavior: 'deny' }> {
  toolDenials.add(1, { reason });
  return {
    behavior: 'deny',
    // archive#3091: `policyDenied` marks this as an evaluator-produced
    // denial (as opposed to a human declining via an approval requester,
    // which agent-hooks.ts constructs without this flag) — the client's
    // policy-denied badge derives from this field, never inferred.
    // archive#3210: `stationDenial` additionally stamps
    // `stationComposedReason`, which is the separate signal that gates
    // verbatim rendering. The badge's derivation is unchanged.
    denial: stationDenial({
      toolName,
      predicate,
      ...(quoted ? { quoted } : {}),
      policyDenied: true,
    }),
  };
}

/**
 * #2613: what an unattended denial tells the user to do. `tools.autoApprove`
 * is not the remedy: a pattern written against the original MCP name
 * (`station-control_*`) matches only in attended chat, so pointing there sent
 * users to an edit that changes nothing here. The message names the explicit
 * unattended opt-in instead.
 */
const UNATTENDED_REMEDY =
  "Patterns in tools.autoApprove are for attended chat; to allow this tool with nobody present, add it to this agent's tools.unattendedAutoApprove list.";

const CHILD_REMEDY =
  "To allow it here, add it to this agent's tools.unattendedAutoApprove list.";

/**
 * The narrower remedy a scheduled job also has: the operator's standing
 * grant for that one job (`/api/agents/unattended-grants`, consulted by
 * `resolveUnattendedGrant`), which does not widen the agent everywhere.
 */
const SCHEDULED_JOB_REMEDY =
  'To allow it for this scheduled job alone, an operator can instead record an unattended tool grant for the job through /api/agents/unattended-grants, keyed by the exact tool name above.';

/** The per-job remedy is moot when the grant store itself cannot be read. */
const SCHEDULED_JOB_STORE_UNAVAILABLE =
  'The unattended grant store could not be read, so no per-job grant was checked.';

/** An Automation rule has the same narrower, per-principal standing grant. */
const AUTOMATION_RULE_REMEDY =
  'To allow it for this automation rule alone, an operator can instead record an unattended tool grant for the rule through /api/agents/unattended-grants, keyed by the exact tool name above.';

const AUTOMATION_RULE_STORE_UNAVAILABLE =
  'The unattended grant store could not be read, so no per-rule grant was checked.';

/**
 * The opt-in is honoured on Station's engine only, so an external (ACP or
 * Claude) child is not sent to an edit that changes nothing there.
 */
/**
 * The denial a delegated child that may not grant approvals
 * (`delegation.denyApprovals`) gets for a call that would ask a person. One
 * composition for the staged evaluator and for an external adapter whose
 * engine asks after a tool-level grant let the call through (#2933): nobody
 * can answer the child's request, so it fails fast instead of waiting.
 */
export function delegatedApprovalDenial(
  toolName: string,
  interaction: 'managed' | 'external',
): Extract<PreToolPolicyDecision, { behavior: 'deny' }> {
  return deny(
    'delegation_deny_approvals',
    toolName,
    childDenialPredicate(interaction),
  );
}

function childDenialPredicate(interaction: 'managed' | 'external'): string {
  const predicate =
    'requires approval, and delegated child sessions cannot grant approvals.';
  return interaction === 'managed' ? `${predicate} ${CHILD_REMEDY}` : predicate;
}

function unattendedGrantDenialPredicate(
  invocation: InvocationContext,
  resolution: UnattendedGrantResolution,
): string {
  const predicate = `was denied for this unattended run. ${UNATTENDED_REMEDY}`;
  const principal = invocation.unattendedPrincipal;
  if (!principal) return predicate;
  const unavailable = resolution === 'store-unavailable';
  // Only principals with a stable, operator-grantable identity are offered
  // the narrower standing grant; voice and delegated-child are not.
  switch (principal.kind) {
    case 'scheduled-job':
      return `${predicate} ${unavailable ? SCHEDULED_JOB_STORE_UNAVAILABLE : SCHEDULED_JOB_REMEDY}`;
    case 'automation-rule':
      return `${predicate} ${unavailable ? AUTOMATION_RULE_STORE_UNAVAILABLE : AUTOMATION_RULE_REMEDY}`;
    case 'voice':
    case 'delegated-child':
      return predicate;
    default: {
      const unhandled: never = principal;
      return unhandled;
    }
  }
}

/** Station refuses this in every approval mode; no answer allows it. */
export function destructiveRefusalPredicate(
  verdict: DestructiveCommandVerdict,
): string {
  return `was refused: it ${verdict.why}. Station refuses this in every approval mode. Name the exact folder to delete instead.`;
}

export function destructiveAskReason(
  verdict: DestructiveCommandVerdict,
): string {
  return `This command ${verdict.why}.`;
}

/** Station's own half of a config-protection denial, always present. */
const CONFIG_PROTECTION_PREDICATE =
  'was blocked by the config-protection policy.';

/**
 * How a config-protection verdict's `reason` should be rendered, derived from
 * the authorship the policy service declared for it (archive#3210).
 *
 * `station` text continues Station's own sentence, because Station wrote it:
 * either the pure-TypeScript guard's remediation prose or the `native`
 * engine's own fallback literal. `external-hook` text is the hook process's
 * raw `stderr`/`stdout` and is bounded, quoted and attributed instead.
 *
 * An undeclared author renders as `external-hook`. That is the fail-closed
 * direction: quoting Station's own words costs a slightly stilted sentence,
 * whereas speaking a hook's words in Station's voice is the defect itself.
 */
function policyReasonRendering(verdict: {
  reason?: string;
  reasonAuthor?: 'station' | 'external-hook';
}): { author: 'station' | 'external-hook'; text: string } {
  return {
    author: verdict.reasonAuthor === 'station' ? 'station' : 'external-hook',
    text: verdict.reason?.trim() ?? '',
  };
}

function policyBlockPredicate(verdict: {
  reason?: string;
  reasonAuthor?: 'station' | 'external-hook';
}): string {
  const rendering = policyReasonRendering(verdict);
  if (rendering.author !== 'station' || rendering.text.length === 0) {
    return CONFIG_PROTECTION_PREDICATE;
  }
  // Station prose completing a Station sentence — deliberately not bounded or
  // quoted, which is what `denial-message.ts`'s guarantee (1) covers. It is a
  // constant in `agent-policy-service.ts`; the only interpolation it carries
  // is a basename drawn from that file's closed PROTECTED_FILES set.
  return `${CONFIG_PROTECTION_PREDICATE} ${rendering.text}`;
}

function policyBlockQuotation(verdict: {
  reason?: string;
  reasonAuthor?: 'station' | 'external-hook';
}): QuotedDenialText | undefined {
  const rendering = policyReasonRendering(verdict);
  if (rendering.author === 'station' || rendering.text.length === 0) {
    return undefined;
  }
  return { source: 'config-protection hook', text: rendering.text };
}

/**
 * #2613: a Station-engine call nobody can consent to — no interactive
 * requester, or a delegated child that may not grant approvals. Only such a
 * call reaches the unattended stages: the explicit `tools.unattendedAutoApprove`
 * opt-in (matched in attended chat's form, since `tools.autoApprove` is matched
 * on this path against the runtime name only) and the per-job standing grant.
 * Attended calls never do (they `ask`), and neither do external engines, whose
 * unattended chain is undelivered (see the KNOWN GAP in the evaluator).
 */
function nobodyPresent(
  invocation: InvocationContext,
  options: Parameters<StagedPreToolPolicyEvaluator>[2],
): boolean {
  if (options.interaction !== 'managed') return false;
  return (
    invocation.delegation?.denyApprovals === true ||
    !options.hasInteractiveApproval
  );
}

/**
 * Whether a question about this call reaches a person. An external engine
 * says nothing about it, so Station's record of who sent the turn decides; a
 * delegated Session's requests reach its parent's person.
 */
function personIsPresent(
  deps: StagedPreToolPolicyDeps,
  invocation: InvocationContext,
  options: Parameters<StagedPreToolPolicyEvaluator>[2],
): boolean {
  if (invocation.unattendedPrincipal) return false;
  if (invocation.delegation) return !invocation.delegation.denyApprovals;
  if (options.interaction === 'managed')
    return options.hasInteractiveApproval === true;
  return (
    !deps.approvalGuardian ||
    deps.approvalGuardian.readConversation(invocation.conversationId)
      .currentTurnInteractive
  );
}

function guardianDeferralDenial(toolName: string, reason: string) {
  return deny(
    'guardian_deferred_unattended',
    toolName,
    'was not run: the approval guardian did not approve it, and nobody is present to decide.',
    { source: 'approval guardian', text: reason },
  );
}

type GuardianOutcome =
  | { kind: 'decided'; decision: PreToolPolicyDecision }
  | { kind: 'undecided'; enforceDeferral?: string };

/**
 * #4827: whether a refused call can be put to a person instead. A managed
 * call needs a live requester; an external engine asks through its own flow,
 * which reaches a person only when one sent the turn (an unattended external
 * run would otherwise wait on a request nobody answers: the KNOWN GAP in the
 * evaluator). A delegated child that may not grant approvals never can.
 */
function personCanDecide(
  invocation: InvocationContext,
  options: Parameters<StagedPreToolPolicyEvaluator>[2],
  currentTurnInteractive: boolean,
): boolean {
  if (invocation.delegation?.denyApprovals === true) return false;
  if (options.interaction === 'managed')
    return options.hasInteractiveApproval === true;
  return currentTurnInteractive;
}

/**
 * The approval guardian's verdict. An enforce-mode deny blocks; an allow
 * allows, in either mode. The guardian is shown what the person typed in this
 * conversation (#4827: Station's record of their own turns, never a tool
 * result or a reply), the agent, the tool's name, the call's arguments and a
 * description where the adapter passes one (ACP passes the call's title;
 * Claude passes none), and nothing else of the session: not its working
 * directories, its permission mode, or why an engine would ask.
 * Its allow therefore speaks for the call as written. On an external engine
 * it answers plain calls only and never an escalation or a plan exit
 * (#2947; see the Claude and ACP adapters). Anything else leaves the call undecided — and in enforce mode that
 * undecided verdict (a `defer`, including the guardian's own error and
 * parse-failure fallbacks) is carried forward so an unattended call can treat
 * it as a refusal (#2613). No verdict is ever an allow.
 *
 * #4827 escalation: once the guardian has refused
 * `GUARDIAN_ESCALATE_AFTER_CONSECUTIVE` calls in a row, or
 * `GUARDIAN_ESCALATE_AFTER_TOTAL` in the conversation, its next refusal is a
 * required question for the person, through the same approval inbox every
 * other ask uses, rather than another automatic deny. With no person to ask
 * it stays a deny, as before.
 */
async function reviewWithGuardian(
  deps: StagedPreToolPolicyDeps,
  tool: ToolCallContext,
  invocation: InvocationContext,
  options: Parameters<StagedPreToolPolicyEvaluator>[2],
): Promise<GuardianOutcome> {
  const guardian = deps.approvalGuardian;
  if (!guardian?.isEnabled()) return { kind: 'undecided' };
  const ledger = deps.guardianDenialLedger ?? sharedGuardianDenialLedger;
  const conversation = guardian.readConversation(invocation.conversationId);
  // #4827: count by the conversation, not the Session, so a successor
  // Session does not start the run again. Routing still uses the Session.
  const ledgerKey = invocation.conversationId
    ? (conversation.conversationKey ?? invocation.conversationId)
    : undefined;
  const review = await guardian.reviewToolCall({
    agentName: deps.spec.name,
    agentSlug: invocation.agentSlug,
    conversationId: invocation.conversationId,
    conversation,
    toolName: tool.toolName,
    toolDescription: tool.toolDescription,
    toolArgs: tool.toolArgs,
  });
  if (review.decision === 'allow') {
    if (ledgerKey) ledger.recordAllow(ledgerKey);
    deps.logger.info('Approval guardian allowed tool execution', {
      toolName: tool.toolName,
      agentSlug: invocation.agentSlug,
      reason: review.reason,
    });
    return { kind: 'decided', decision: { behavior: 'allow' } };
  }
  if (guardian.getMode() !== 'enforce') return { kind: 'undecided' };
  if (review.decision === 'deny') {
    const escalate =
      ledgerKey !== undefined &&
      ledger.recordDenial(ledgerKey).escalate &&
      personCanDecide(invocation, options, conversation.currentTurnInteractive);
    if (escalate) {
      ledger.recordEscalation(ledgerKey!);
      approvalGuardianOps.add(1, { action: 'escalated' });
      deps.logger.warn(
        'Approval guardian kept refusing; asking the person instead',
        {
          toolName: tool.toolName,
          agentSlug: invocation.agentSlug,
          conversationId: invocation.conversationId,
          reason: review.reason,
        },
      );
      const guardianReason = approvalGuardianReason(review.reason);
      return {
        kind: 'decided',
        decision: {
          behavior: 'ask',
          required: true,
          ...(guardianReason ? { guardianReason } : {}),
        },
      };
    }
    deps.logger.warn('Approval guardian denied tool execution', {
      toolName: tool.toolName,
      agentSlug: invocation.agentSlug,
      reason: review.reason,
    });
    // archive#3210: `review.reason` is LLM-authored, from a prompt that
    // embeds the tool's own MCP-server-supplied description and its
    // arguments. It is genuinely useful to the user, so it is preserved —
    // but bounded and attributed, never presented as Station's verdict.
    return {
      kind: 'decided',
      decision: deny(
        'guardian_denied',
        tool.toolName,
        'was denied by the approval guardian.',
        { source: 'approval guardian', text: review.reason ?? '' },
      ),
    };
  }
  if (
    options.interaction === 'external' &&
    !personCanDecide(invocation, options, conversation.currentTurnInteractive)
  ) {
    return {
      kind: 'decided',
      decision: guardianDeferralDenial(tool.toolName, review.reason ?? ''),
    };
  }
  return { kind: 'undecided', enforceDeferral: review.reason ?? '' };
}

/**
 * The one Station-owned sequence of pre-tool blocking and grant stages.
 * Engine adapters only translate its final decision into their native hook
 * contract; they must not reproduce a policy stage.
 */
export function createStagedPreToolPolicyEvaluator(
  deps: StagedPreToolPolicyDeps,
): StagedPreToolPolicyEvaluator {
  const evaluate: StagedPreToolPolicyEvaluator = async (
    tool: ToolCallContext,
    invocation: InvocationContext,
    options: Parameters<StagedPreToolPolicyEvaluator>[2],
  ) => {
    const identity = options.identity ?? {
      delegationToolName: tool.toolName,
      configProtectionToolName: tool.toolName,
    };
    // #256: first, so no mode, grant, guardian or Autopilot is asked about a
    // command that wipes the filesystem root or the home folder.
    const destructive = destructiveCommandVerdict(tool.toolArgs, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    if (destructive?.action === 'refuse') {
      deps.logger.warn('Destructive command refused', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
        rule: destructive.ruleId,
      });
      try {
        deps.recordDestructiveRefusal?.({
          verdict: destructive,
          tool,
          invocation,
        });
      } catch (error) {
        deps.logger.warn('Destructive command refusal was not recorded', {
          error: errorMessage(error),
        });
      }
      return deny(
        'destructive_command',
        tool.toolName,
        destructiveRefusalPredicate(destructive),
      );
    }

    const generation = deps.isCurrentRuntimeGeneration?.() ?? true;
    if (generation !== true) {
      deps.logger.warn('Stale agent generation blocked tool execution', {
        toolName: identity.delegationToolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
        generation: generation === 'settling' ? 'settling' : 'replaced',
      });
      // The text tells the model what will work. A replaced Agent is never
      // re-bound inside the running turn, so retrying there only repeats the
      // refusal; the next message runs under the current configuration (a
      // restarted or successor engine session for an external engine, the
      // rebuilt Agent here). `staleGeneration` lets an adapter end the turn
      // there (ACP); a change still being applied is retried instead.
      const denial = deny(
        'stale_generation',
        tool.toolName,
        generation === 'settling'
          ? "was blocked while Station re-reads this agent's configuration after a change. Retry it in a moment."
          : "was blocked because this agent's configuration changed after this session started. Retrying in this turn will be refused again: stop, and tell the person that the agent's configuration changed. Their next message continues the conversation under the current configuration.",
      );
      return generation === 'settling'
        ? { ...denial, generationSettling: true }
        : { ...denial, staleGeneration: true };
    }

    if (
      !isDelegatedToolAllowed({
        toolName: identity.delegationToolName,
        delegation: invocation.delegation,
        toolNameMapping: deps.toolNameMapping,
      })
    ) {
      deps.logger.warn('Delegated child agent blocked tool execution', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
      });
      return deny(
        'delegated_tool_blocked',
        tool.toolName,
        'is not allowed in this delegated child session.',
      );
    }

    if (deps.agentPolicyService) {
      const verdict = deps.agentPolicyService.checkToolCall(
        identity.configProtectionToolName,
        tool.toolArgs,
        { runtimeKind: 'managed' },
      );
      if (verdict.decision === 'block') {
        deps.logger.warn('Policy blocked tool execution (config-protection)', {
          toolName: tool.toolName,
          agentSlug: invocation.agentSlug,
          conversationId: invocation.conversationId,
          reason: verdict.reason,
          engine: verdict.engine,
          reasonAuthor: policyReasonRendering(verdict).author,
        });
        // archive#3210: `verdict.reason` has two possible authors and the
        // attribution is DERIVED from the one the policy service declared,
        // never hardcoded. Hardcoding "quoted from the config-protection
        // hook" is the same defect this issue is about, pointed the other
        // way: two of the reachable block paths — the pure-TypeScript guard
        // used when the hook module cannot be loaded, and the `native`
        // engine's empty-output fallback — carry Station's OWN remediation
        // prose, and telling the user Station's instructions are "not
        // Station's wording" credits a process that never ran.
        //
        // `verdict.engine` is deliberately NOT the discriminator: `native`
        // produces both authors, so it would still misattribute the fallback.
        return deny(
          'policy_config_protection',
          tool.toolName,
          policyBlockPredicate(verdict),
          policyBlockQuotation(verdict),
        );
      }
    }

    try {
      deps.projectToolPolicy?.(invocation, tool);
    } catch {
      return deny(
        'project_tool_policy',
        tool.toolName,
        'is no longer permitted by this Project.',
      );
    }

    // A required question. An enforce-mode guardian may still refuse it, but
    // nothing below (a tool grant, a guardian allow, an unattended opt-in)
    // can answer it instead of a person.
    const requiredAsk = async (
      reviewed?: GuardianOutcome,
      noChannelPredicate = 'requires a person to approve this call.',
    ): Promise<PreToolPolicyDecision> => {
      const review =
        reviewed ?? (await reviewWithGuardian(deps, tool, invocation, options));
      if (
        review.kind === 'decided' &&
        (review.decision.behavior === 'deny' ||
          review.decision.behavior === 'ask')
      )
        return review.decision;
      if (invocation.delegation?.denyApprovals)
        return delegatedApprovalDenial(tool.toolName, options.interaction);
      if (options.interaction === 'managed' && !options.hasInteractiveApproval)
        return deny('no_approval_channel', tool.toolName, noChannelPredicate);
      return { behavior: 'ask', required: true };
    };

    // #4828: a best-effort early check, by path, against an injection
    // persisting itself past this conversation. It does not contain git hook
    // execution (#4860).
    // The operation is the tool's own name: on the Station engine the
    // loader's provenance (an MCP tool's original name), never the display
    // name the loader composed; on an external engine its own leaf name.
    // Only a write or shell tool waits on the ledger, and only a marked
    // conversation's call has its targets read.
    const operationName =
      options.interaction === 'external'
        ? identity.configProtectionToolName
        : (tool.mcp?.provenance?.originalToolName ??
          deps.toolNameMapping.get(tool.toolName)?.provenance
            ?.originalToolName ??
          deps.toolNameMapping.get(tool.toolName)?.tool ??
          tool.toolName);
    // #5066: a watching Task's agent never merges, arms auto-merge or
    // force-pushes, and changes CI configuration only when a person
    // approves. Before every grant below, so no pattern, session grant or
    // full access answers it.
    let watchVerdict: ReturnType<PullRequestWatchPolicy>;
    try {
      watchVerdict = deps.pullRequestWatchPolicy?.({
        conversationId: invocation.conversationId ?? invocation.sessionId,
        toolName: tool.toolName,
        operationName,
        toolArgs: tool.toolArgs,
      });
    } catch (error) {
      deps.logger.warn('Pull request watch policy failed', {
        toolName: tool.toolName,
        conversationId: invocation.conversationId,
        error: errorMessage(error),
      });
    }
    if (watchVerdict?.decision === 'deny')
      return deny(
        'pull_request_watch_refusal',
        tool.toolName,
        watchVerdict.predicate,
      );
    if (watchVerdict?.decision === 'ask')
      return requiredAsk(undefined, watchVerdict.predicate);

    // #256: an irreversible cloud delete is a question for a person, unless
    // the person chose not to be asked or nobody is there to answer.
    if (
      destructive?.action === 'ask' &&
      !options.fullAccess &&
      !(
        !managedCeilingRefuses('never') &&
        (options.autopilotActive === true ||
          deps.autopilotActive?.(invocation) === true)
      ) &&
      personIsPresent(deps, invocation, options)
    ) {
      const decision = await requiredAsk();
      return decision.behavior === 'ask'
        ? {
            ...decision,
            reason: destructiveAskReason(destructive),
            singleCall: true,
          }
        : decision;
    }

    const persistence =
      deps.untrustedContentRead &&
      isPersistenceRelevantTool(operationName) &&
      (await deps.untrustedContentRead(invocation))
        ? untrustedPersistenceTarget(operationName, tool.toolArgs)
        : undefined;
    if (persistence) {
      deps.logger.warn('Untrusted-content persistence protection applied', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
        kind: persistence.kind,
      });
      if (persistence.kind === 'shell') return requiredAsk();
      return deny(
        'untrusted_persistence_protection',
        tool.toolName,
        "was refused: this conversation read content written by others, so it may not change agent instructions or repository hooks and configuration. Make this change yourself, or clear the conversation's untrusted-content mark first.",
      );
    }

    // Owner decision (2026-11-16): a built-in tool that changes who or what
    // holds authority asks a person on every call, full access included.
    // Matched on the name the engine called and, on the Station engine, on
    // the loader's provenance, so neither naming form slips past.
    const provenance =
      tool.mcp?.provenance ??
      deps.toolNameMapping.get(tool.toolName)?.provenance;
    if (
      toolRequestChangesAuthority(tool.toolName) ||
      (provenance !== undefined &&
        toolRequestChangesAuthority(
          `${provenance.integrationId}_${provenance.originalToolName}`,
        ))
    ) {
      // No pattern, session grant or full access answers it. On Station's
      // own engine (voice and other unattended runs included) an approval
      // guardian the operator enabled still may, as it may any mutation
      // there (archive#2016: one approval mechanism on every surface). An
      // external engine at full access would run a guardian-allowed call
      // unasked, so there a person is always asked.
      const review = await reviewWithGuardian(deps, tool, invocation, options);
      if (
        options.interaction === 'managed' &&
        review.kind === 'decided' &&
        review.decision.behavior === 'allow'
      )
        return review.decision;
      return requiredAsk(
        review,
        'changes who or what holds authority in Station, so a person must approve it, but this run has no approval channel to ask (unattended runs — scheduled jobs, /invoke, CLI — have no one to consent).',
      );
    }

    const untrusted = await deps.untrustedContentPermission?.(tool, invocation);
    if (untrusted === 'deny') {
      deps.logger.warn('Untrusted-content permission refused tool execution', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
      });
      return deny(
        'untrusted_content_denied',
        tool.toolName,
        "was refused: this turn read content written by others, and this tool is set to refuse after that. Change it in the tool's untrusted-content permission.",
      );
    }
    // Unattended non-delegated runs (scheduled jobs, webhooks, /invoke) never
    // receive interactive Autopilot grants. Delegated children spawned from a
    // covered operator chat tree remain eligible because `invocation.delegation`
    // is present and lineage/owner are verified by `deps.autopilotActive`.
    const unattendedNonDelegated =
      nobodyPresent(invocation, options) && !invocation.delegation;
    const isAutopilotActiveNow = (): boolean =>
      !managedCeilingRefuses('never') &&
      !unattendedNonDelegated &&
      (options.autopilotActive === true ||
        deps.autopilotActive?.(invocation) === true);
    const autopilotActiveBeforeGuardian = isAutopilotActiveNow();

    // Owner decision (2026-11-16): under full access or Autopilot the person
    // has already said not to be asked, so the untrusted-content ASK is not
    // raised. Configured refusals and persistence protection above still apply.
    // For Autopilot we defer recording the external approval receipt until
    // AFTER guardian review + a live grant recheck so a guardian denial or
    // mid-review revocation never leaves behind a consumable receipt.
    if (untrusted === 'ask') {
      if (!options.fullAccess && !autopilotActiveBeforeGuardian) {
        return requiredAsk();
      }
      if (
        options.fullAccess &&
        options.interaction === 'external' &&
        invocation.conversationId
      ) {
        recordPersonApprovedExternalTool(
          invocation.conversationId,
          tool.toolName,
        );
      }
    }

    const approvalName = options.identity?.delegationToolName ?? tool.toolName;
    const mapping = deps.toolNameMapping.get(approvalName);
    const external =
      options.interaction === 'external'
        ? externalMcpToolApprovalIdentity(tool.toolName)
        : { ambiguous: false, key: undefined };
    const sourceKey =
      options.interaction === 'external'
        ? external.key
        : mapping?.provenance
          ? mcpToolApprovalKey(
              mapping.provenance.integrationId,
              mapping.provenance.originalToolName,
            )
          : external.key;
    const toolRules = deps.toolApprovalRules?.(tool) ?? deps.spec.tools;
    const explicitAsk =
      (external.ambiguous && !!toolRules?.askBeforeUse?.length) ||
      resolveAuthoredToolApproval(
        [tool.toolName, approvalName, mapping?.original ?? approvalName],
        toolRules?.autoApprove,
        toolRules?.askBeforeUse,
        sourceKey,
      ) === 'ask';
    if (explicitAsk && !autopilotActiveBeforeGuardian) return requiredAsk();

    if (deps.isGranted(tool)) return { behavior: 'allow', toolGrant: true };

    const guardian = await reviewWithGuardian(deps, tool, invocation, options);
    if (guardian.kind === 'decided') return guardian.decision;

    if (nobodyPresent(invocation, options)) {
      // #2613, owner decision "unattended stricter": with nobody present to
      // resolve it, an enforce-mode guardian that did not approve refuses the
      // call. This precedes BOTH unattended grants — the opt-in here and the
      // per-job standing grant below — and Autopilot, so none can override it.
      if (guardian.enforceDeferral !== undefined) {
        deps.logger.warn('Approval guardian deferred an unattended tool call', {
          toolName: tool.toolName,
          agentSlug: invocation.agentSlug,
          conversationId: invocation.conversationId,
        });
        return guardianDeferralDenial(tool.toolName, guardian.enforceDeferral);
      }
      if (deps.isUnattendedGranted?.(tool) === true) {
        deps.logger.info('Unattended auto-approval allowed tool execution', {
          toolName: tool.toolName,
          agentSlug: invocation.agentSlug,
          conversationId: invocation.conversationId,
        });
        return { behavior: 'allow' };
      }
    }

    // Bounded Autopilot grant: re-evaluated live AFTER guardian review so a
    // grant revoked while guardian ran cannot still allow the call, and only
    // after all hard security denies, Keystone/config protection, PR watch
    // rules, untrusted persistence and authority-change guards, explicit
    // untrusted-content denies, guardian enforcement, and unattended
    // non-delegated exclusions.
    if (isAutopilotActiveNow()) {
      if (
        untrusted === 'ask' &&
        !options.fullAccess &&
        options.interaction === 'external' &&
        invocation.conversationId
      ) {
        recordPersonApprovedExternalTool(
          invocation.conversationId,
          tool.toolName,
        );
      }
      return { behavior: 'allow' };
    }
    if (untrusted === 'ask' && !options.fullAccess) {
      return requiredAsk(guardian);
    }
    if (explicitAsk) {
      return requiredAsk(guardian);
    }

    if (options.interaction === 'external' && options.engineWorkspaceRead)
      return { behavior: 'defer' };

    if (invocation.delegation?.denyApprovals) {
      deps.logger.warn('Delegated child agent denied approval-bound tool', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
      });
      return delegatedApprovalDenial(tool.toolName, options.interaction);
    }

    // The Claude SDK's canUseTool remains its interactive authority. Defer so
    // it asks exactly once rather than creating a second Station request here.
    // `defer` is Station declining to decide — see `PreToolPolicyDecision`: it
    // is never Claude's `permissionDecision: 'defer'`.
    //
    // Enforce-mode guardian deferrals with no person were denied above.
    // General external unattended grants remain a separate gap (#1536).
    //
    // What blocks a straight reorder is not that the signal is unavailable —
    // it exists and has three writers (`strands-adapter.ts`,
    // `voltagent-adapter.ts` via `currentUnattendedPrincipal()`, and
    // `voice-session.ts`'s `kind: 'voice'`), and the scheduler establishes it
    // at the route boundary through `runWithUnattendedPrincipal`'s
    // AsyncLocalStorage (`unattended-principal-context.ts`;
    // `runtime-route-support.ts`). The blocker is WHERE the external hook
    // runs: the Claude `PreToolUse` hook fires from the SDK message loop, on a
    // long-lived stream task outside any request scope, so an ALS read there
    // finds nothing. The principal has to be CAPTURED into the session record
    // at `startSession`/`sendTurn` — while the request scope still exists —
    // and threaded into this `InvocationContext`.
    //
    // Until it is, reordering is unsafe rather than merely incomplete:
    // `resolveUnattendedGrant` returns `false` whenever
    // `invocation.unattendedPrincipal` is absent, so moving the stages up
    // would take every ATTENDED external call down the
    // `unattended_grant_denied` path.
    if (options.interaction === 'external') return { behavior: 'defer' };
    if (options.hasInteractiveApproval) return { behavior: 'ask' };

    if (deps.resolveUnattendedGrant) {
      const resolution = await deps.resolveUnattendedGrant(tool, invocation);
      if (resolution === true) return { behavior: 'allow' };
      deps.logger.warn('Unattended grant denied tool execution', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
      });
      return deny(
        'unattended_grant_denied',
        tool.toolName,
        unattendedGrantDenialPredicate(invocation, resolution),
      );
    }
    deps.logger.warn('No approval channel; denied tool execution', {
      toolName: tool.toolName,
      agentSlug: invocation.agentSlug,
      conversationId: invocation.conversationId,
      reason: 'no_approval_channel',
    });
    return deny(
      'no_approval_channel',
      tool.toolName,
      `requires approval, but this run has no approval channel to ask (unattended runs — scheduled jobs, /invoke, CLI — have no one to consent). ${UNATTENDED_REMEDY}`,
    );
  };
  return async (tool, invocation, options) => {
    try {
      const decision = await evaluate(tool, invocation, options);
      if (
        decision.behavior === 'deny' ||
        invocation.delegation ||
        invocation.unattendedPrincipal
      )
        return decision;
      const toolName =
        options.identity?.configProtectionToolName ??
        tool.mcp?.provenance.originalToolName ??
        deps.toolNameMapping.get(tool.toolName)?.provenance?.originalToolName ??
        tool.toolName;
      const command = shellToolCommand(toolName, tool.toolArgs)?.trim();
      const pitfall = await readMemoryPitfall(
        invocation.sessionId ?? invocation.conversationId,
        { toolName, command },
      );
      return pitfall
        ? {
            behavior: 'deny',
            denial: stationDenial({
              toolName,
              predicate:
                'matches a confirmed Private Memory pitfall. Verify the workspace, then retry if appropriate.',
            }),
          }
        : decision;
    } catch (error) {
      deps.logger.warn('Pre-tool policy evaluation failed closed', {
        toolName: tool.toolName,
        agentSlug: invocation.agentSlug,
        conversationId: invocation.conversationId,
        error: errorMessage(error),
      });
      return deny(
        'policy_evaluation_failed',
        tool.toolName,
        'was denied because the pre-tool policy could not be evaluated.',
      );
    }
  };
}
