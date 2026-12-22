import type { AcpApprovalControl } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  type ToolPolicyDelivery,
  toolPolicyDeliveryExplanation,
  toolPolicyDeliveryLabel,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  clampApprovalModeToCeiling,
  managedApprovalCeiling,
} from '@kontourai/station-contracts/managed-policy-controls';
import type { ProjectChatApprovalDefault } from '@kontourai/station-contracts/project-chat-defaults';
import {
  type EngineApprovalReviewer,
  isApprovalMode,
} from '@kontourai/station-contracts/provider';
import { useEffect } from 'react';
import { registerChatPermissionCommand } from '../components/command-palette-chat';
import { useOptionalConversationConnection } from '../components/conversation/ConversationConnectionContext';
import { useAccountPreferences } from '../contexts/AccountPreferencesContext';
import { useManagedPolicySummary } from '../contexts/ManagedPolicyContext';
import { useUiMessages } from '../i18n/UiMessages';
import { personalApprovalMode } from '../lib/account-preference-values';
import {
  approvalChoiceIndicators,
  approvalModeChipLabel,
  approvalModeKnobSupported,
  approvalModeLabel,
  approvalModeSourceNote,
  resolveEffectiveApprovalMode,
} from '../utils/approvalMode';

export interface ApprovalModeControlOptions {
  paletteChatId?: string;
  /** The session's clean engine-connection identity (for example `codex`). */
  engineConnectionId?: string | null;
  acpControl?: AcpApprovalControl;
  isNewSession?: boolean;
  /**
   * Resolved from the bound connection's authoritative engine capability
   * matrix. Undefined is intentionally distinct from `unsupported`: this
   * surface must not invent coverage when its caller has no engine context.
   */
  toolPolicyDelivery?: ToolPolicyDelivery;
  /** Raw session override value, typically `providerOptions.approvalMode`. */
  sessionOverride?: unknown;
  /**
   * The session's Agent's own default (#2436,
   * `AgentSpec.execution.approvalMode`), which the server applies below the
   * session's pick and above the Station default.
   */
  agentDefault?: unknown;
  /** A new chat's Project layer; see `resolveEffectiveApprovalMode`. */
  projectDefault?: ProjectChatApprovalDefault;
  /** That layer could not be read; see `resolveEffectiveApprovalMode`. */
  projectDefaultUnavailable?: boolean;
  /**
   * This Station's `AppConfig.defaultApprovalMode` (#2144 slice 6) — the
   * layer below the connection's own default. Absent leaves resolution
   * exactly where it was.
   */
  stationDefault?: unknown;
  /**
   * The mode the adapter last confirmed as actually applied (from
   * `session.configured` / `turn.started` metadata — see
   * ChatUIState.lastAppliedApprovalMode). With no session override it is the
   * displayed mode (station#1950). A session override outranks it, because
   * that override is the next turn's request (station#1933); against a 'never'
   * override it only detects "confirmed client-side but not yet applied
   * server-side" (archive#727).
   */
  lastAppliedApprovalMode?: unknown;
  reportedApprovalReviewer?: EngineApprovalReviewer;
  /**
   * How far the engine has shown `sessionOverride` applied (#2436,
   * `SessionApprovalOverride.state`). Absent keeps the pre-#2334 behaviour.
   */
  sessionOverrideState?: 'requested' | 'refused' | 'confirmed' | 'not-applied';
  openPermissions: () => void;
}

export function useApprovalModeControl({
  paletteChatId,
  engineConnectionId,
  acpControl,
  isNewSession = false,
  toolPolicyDelivery,
  sessionOverride,
  agentDefault,
  projectDefault,
  projectDefaultUnavailable,
  stationDefault,
  lastAppliedApprovalMode,
  reportedApprovalReviewer,
  sessionOverrideState,
  openPermissions,
}: ApprovalModeControlOptions) {
  const text = useUiMessages();
  const account = useAccountPreferences();
  const target = useOptionalConversationConnection();
  const policySummary = useManagedPolicySummary();
  const supported = approvalModeKnobSupported(engineConnectionId, acpControl);
  const policyLabel = text(toolPolicyDeliveryLabel(toolPolicyDelivery));
  // The sheet states the explanation alone: the label above it only
  // restated the same fact in Station's internal terms.
  const policyExplanation = text(
    toolPolicyDeliveryExplanation(toolPolicyDelivery),
  );
  // Where Station's approvals do not fully govern this engine, that boundary
  // is safety copy: it stays on the chip itself, not only in the sheet.
  const policyBoundary =
    toolPolicyDelivery?.state === 'native' ? '' : ` ${policyLabel}.`;

  // #3290: the engine could not be moved onto the rules the pick needs, so
  // it runs what it ran before (its own settings, or the mode it reports).
  // The chip shows that, never the pick or a default that did not apply.
  const notApplied = sessionOverrideState === 'not-applied';
  const effective = resolveEffectiveApprovalMode({
    engineConnectionId,
    acpControl,
    sessionOverride: notApplied ? undefined : sessionOverride,
    agentDefault: notApplied ? undefined : agentDefault,
    projectDefault: !notApplied && isNewSession ? projectDefault : undefined,
    projectDefaultUnavailable:
      (!target?.station ||
        target.station.capabilities.personalDefaults.state === 'allowed') &&
      !notApplied &&
      isNewSession &&
      projectDefaultUnavailable === true,
    stationDefault: notApplied ? undefined : stationDefault,
    personalDefault:
      !notApplied &&
      isNewSession &&
      (!target?.station ||
        target.station.capabilities.personalDefaults.state === 'allowed')
        ? personalApprovalMode(account.data?.values, engineConnectionId)
        : undefined,
  });
  const appliedMode = isApprovalMode(lastAppliedApprovalMode)
    ? lastAppliedApprovalMode
    : undefined;
  const isOverride = effective.source === 'session override';
  // A Station override is the next-turn request: the chip and picker follow
  // it, because showing the receipt over a newer pick made the control look
  // dead after session.configured (station#1933). Without an override, the
  // adapter's durable receipt is the authority — do not invent Ask/Never;
  // inherit the engine config (station#1950).
  // #4518: an inherited default above the machine's managed ceiling starts
  // the chat at the ceiling, so that is what the chip shows. A pick is shown
  // as picked: one above the ceiling is refused by the server, never lowered.
  const displayedMode = isOverride
    ? effective.mode
    : (appliedMode ??
      clampApprovalModeToCeiling(
        effective.mode,
        managedApprovalCeiling(policySummary),
      ));
  const reviewerNote =
    engineConnectionId === 'codex' &&
    (reportedApprovalReviewer ||
      displayedMode === 'ask' ||
      displayedMode === 'auto')
      ? text`Codex approval reviewer: ${reportedApprovalReviewer === 'user' ? text('You.') : reportedApprovalReviewer === 'automatic' ? text('Automatic.') : text('Unknown. Sandbox escalations may be reviewed automatically.')}`
      : undefined;
  const reviewerDisclosure = reviewerNote ? ` ${reviewerNote}` : '';
  // #2436: the server applies the recorded posture at every turn start, on
  // every send path, so "takes effect next turn" is true of any requested
  // pick. The exception is a full access Claude refused because the session
  // was not spawned with it: that needs a session restart, and "next turn"
  // would promise an escalation that is not going to happen.
  const isRefused = isOverride && sessionOverrideState === 'refused';
  // #2436: the Agent's own default is named as such, so a member using an
  // Agent set to full access sees it before sending. Only while the engine
  // has reported nothing else: a session that started before the default
  // changed runs what it reports.
  const agentDefaultShown =
    !isOverride &&
    effective.source === 'agent default' &&
    (appliedMode === undefined || appliedMode === effective.mode);
  const isPendingApply =
    isOverride &&
    !isRefused &&
    effective.mode === 'never' &&
    appliedMode !== 'never';
  // The reverse gap (#2334): a stricter pick is requested while the engine
  // still reports full access. Decision recorded against the #1933 pin: ONLY
  // this requested case gets a visible "· pending", because a bare "Ask"
  // there would overclaim in the dangerous direction. Every other requested
  // pick (e.g. a requested Ask against an applied `auto`) keeps the plain
  // visible label #1933 pins; its accessible name still says it is not
  // confirmed (`pendingNote` below).
  const isPendingRestrict =
    isOverride &&
    sessionOverrideState === 'requested' &&
    effective.mode !== 'never' &&
    appliedMode === 'never';
  const pendingNote = isPendingRestrict
    ? text('the engine still reports full access; takes effect next turn')
    : isRefused
      ? text(
          'the engine refused it because this session did not start with full access; it applies when the session restarts',
        )
      : isOverride && sessionOverrideState === 'requested' && !isPendingApply
        ? text('requested; takes effect next turn')
        : undefined;

  // Full text for assistive tech and hover; the pill itself shows the short
  // form so it stops clipping at 390px (archive#1010).
  const selectedLabel = isPendingApply
    ? text`${text(approvalModeLabel('never'))} — full access requested for the next turn`
    : pendingNote
      ? `${text(effective.label)} — ${pendingNote}`
      : !isOverride && appliedMode
        ? text(approvalModeLabel(appliedMode))
        : // #3290: before Station takes over, OpenCode's own rules decide.
          // Codex likewise runs its own configuration until a pick.
          effective.mode === 'connection-default' &&
            engineConnectionId === 'opencode'
          ? text("OpenCode's own settings")
          : effective.mode === 'connection-default' &&
              engineConnectionId === 'codex'
            ? text("Codex's own settings")
            : displayedMode === effective.mode
              ? text(effective.label)
              : text(approvalModeLabel(displayedMode));
  const chipText = isPendingApply
    ? text`${text(approvalModeChipLabel('never'))} · pending`
    : isPendingRestrict || isRefused
      ? `${text(approvalModeChipLabel(displayedMode))} · ${isRefused ? text('needs restart') : text('pending')}`
      : isOverride
        ? text(approvalModeChipLabel(displayedMode))
        : notApplied
          ? // #3290: visibly not the chip a mode Station applied shows.
            appliedMode
            ? text`${text(approvalModeChipLabel(appliedMode))} · kept`
            : text('Own settings')
          : agentDefaultShown
            ? text`${text(approvalModeChipLabel(displayedMode))} (agent default)`
            : text(approvalModeChipLabel(displayedMode));
  const notAppliedNote =
    notApplied && isApprovalMode(sessionOverride)
      ? text` — ${text(approvalModeLabel(sessionOverride))} was not applied: Station couldn't switch the engine to its approval rules`
      : '';
  const accessibleLabel = `${
    isOverride
      ? selectedLabel
      : agentDefaultShown
        ? // Full access has one name, so it is not announced twice.
          text(approvalModeLabel(displayedMode)) ===
          text(approvalModeChipLabel(displayedMode))
          ? chipText
          : `${chipText} — ${text(approvalModeLabel(displayedMode))}`
        : (notApplied && appliedMode) || chipText === selectedLabel
          ? // #4390: the inherited mode's short and full names are both
            // "Default"; never announce "Default — Default".
            selectedLabel
          : `${chipText} — ${selectedLabel}`
  }${notAppliedNote}`;
  // Shown when the engine has not reported a mode; a reported one is the
  // sheet's "In effect" line instead. An existing chat says so plainly, so a
  // pick or default is never read as the mode that is running.
  const sourceNote = isOverride
    ? isNewSession
      ? undefined
      : text('In effect: not reported by the engine yet')
    : effective.mode === 'connection-default'
      ? text(
          'In effect: the engine’s own settings; it hasn’t reported which mode',
        )
      : `${text(approvalModeSourceNote(effective.source))}${
          isNewSession ? '' : text(' · not confirmed by the engine yet')
        }`;

  useEffect(() => {
    if (!paletteChatId || !supported) return;
    return registerChatPermissionCommand({
      chatId: paletteChatId,
      modeLabel: selectedLabel,
      open: openPermissions,
    });
  }, [paletteChatId, supported, selectedLabel, openPermissions]);

  const indicators = approvalChoiceIndicators({
    mode: displayedMode,
    override: isOverride,
    refused: isRefused,
    pending: isPendingApply || isPendingRestrict || notApplied,
  });
  const hasPendingState =
    isPendingApply || isPendingRestrict || isRefused || notApplied;
  const approvalLabel = text`Approval mode: ${
    isPendingApply
      ? text`${chipText} — takes effect next turn`
      : isPendingRestrict || isRefused
        ? `${chipText} — ${pendingNote}`
        : accessibleLabel
  }.${policyBoundary}${reviewerDisclosure} Approval ${chipText}`;
  const title = text`Approval: ${selectedLabel}.${policyBoundary}`;
  const appliedModeLabel = appliedMode
    ? text(approvalModeLabel(appliedMode))
    : undefined;
  return {
    supported,
    displayedMode,
    isOverride,
    sourceNote,
    policyExplanation,
    reviewerNote,
    pendingNote,
    appliedModeLabel,
    chipText,
    approvalLabel,
    title,
    indicators,
    hasPendingState,
  };
}
