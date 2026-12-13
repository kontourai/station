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
import { useContext, useEffect, useRef, useState } from 'react';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useManagedPolicySummary } from '../../contexts/ManagedPolicyContext';
import { personalApprovalMode } from '../../lib/account-preference-values';
import {
  type ApprovalMode,
  approvalChoiceIndicators,
  approvalModeChipLabel,
  approvalModeKnobSupported,
  approvalModeLabel,
  approvalModeSourceNote,
  resolveEffectiveApprovalMode,
} from '../../utils/approvalMode';
import { ComposerChoice } from '../ComposerChoice';
import {
  ComposerRunSetupClose,
  ComposerRunSetupTrigger,
} from '../ComposerChoiceSummary';
import { registerChatPermissionCommand } from '../command-palette-chat';
import {
  ConversationManagedPolicyProvider,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { ShieldGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import '../chat/chat.css';
import '../control-surfaces.css';

/**
 * The picker is an overlay behind a tap — nothing about first paint needs it, so
 * it stays out of the entry chunk (the same reason App.tsx lazy-loads its own
 * overlays). The entry bundle is held to a tight budget by
 * scripts/ui-bundle-budget.mjs, whose last change *reclaimed* headroom rather
 * than granting it.
 */
const loadComposerModeSheet = () =>
  import('./ComposerModeSheet').then((module) => ({
    default: module.ComposerModeSheet,
  }));

interface ApprovalModeChipProps {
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
  onChange: (mode: ApprovalMode) => void;
}

/**
 * Composer control for a session's approval posture (archive#727). Shows the
 * EFFECTIVE mode — a session override wins over the connection's default,
 * which wins over the adapter's own built-in default.
 *
 * For an engine whose adapter exposes no native knob (ACP, Muse, and any
 * plugin-contributed connected runtime) this component renders nothing.
 * A long inert "Set by engine" pill crowded the mobile composer without
 * giving the user a control (station#1933). Claiming a resolved mode there
 * was worse (archive#1010); omitting the chip is the remaining honest
 * option until that engine grows a mapping. ChatInputArea also skips the
 * mount for `executionMode !== 'external'`.
 *
 * The pill shows a SHORT label (`approvalModeChipLabel`); the full descriptive
 * label lives on `aria-label`/`title` (archive#1010).
 *
 * Escalating TO 'never' (full access) requires a second confirming click
 * (archive#727) — backing out of that confirm, or dismissing the sheet,
 * leaves the session's mode untouched. Downgrades and every other selection
 * apply immediately. The confirm step now lives inside `ComposerModeSheet`.
 *
 * Once confirmed, the override applies optimistically client-side — the
 * chip and picker follow the requested/effective mode immediately so a
 * pick is not indistinguishable from a no-op (station#1933) — but the
 * live adapter only evaluates it starting with the next turn (and Claude's
 * 'never' may even be rejected outright if the process wasn't spawned with
 * the required flag — see claude-adapter.ts). While the override says
 * 'never' but the adapter hasn't confirmed it yet, the chip shows
 * "Full access · pending" rather than the prior receipt (archive#727).
 * Render callers MUST remount this component (e.g. `key={sessionId}`)
 * when the active session changes — its local confirm state is not reset by
 * prop changes alone (archive#727).
 */
function ApprovalModeChipContent({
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
  onChange,
}: ApprovalModeChipProps) {
  const account = useAccountPreferences();
  const closeRunSetup = useContext(ComposerRunSetupClose);
  const runSetupTrigger = useContext(ComposerRunSetupTrigger);
  const target = useOptionalConversationConnection();
  const policySummary = useManagedPolicySummary();
  const [sheetOpener, setSheetOpener] = useState<'chip' | 'palette' | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const supported = approvalModeKnobSupported(engineConnectionId, acpControl);
  const policyLabel = toolPolicyDeliveryLabel(toolPolicyDelivery);
  // The sheet states the explanation alone: the label above it only
  // restated the same fact in Station's internal terms.
  const policyExplanation = toolPolicyDeliveryExplanation(toolPolicyDelivery);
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
      ? `Codex approval reviewer: ${reportedApprovalReviewer === 'user' ? 'You.' : reportedApprovalReviewer === 'automatic' ? 'Automatic.' : 'Unknown. Sandbox escalations may be reviewed automatically.'}`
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
    ? 'the engine still reports full access; takes effect next turn'
    : isRefused
      ? 'the engine refused it because this session did not start with full access; it applies when the session restarts'
      : isOverride && sessionOverrideState === 'requested' && !isPendingApply
        ? 'requested; takes effect next turn'
        : undefined;

  // Full text for assistive tech and hover; the pill itself shows the short
  // form so it stops clipping at 390px (archive#1010).
  const selectedLabel = isPendingApply
    ? `${approvalModeLabel('never')} — full access requested for the next turn`
    : pendingNote
      ? `${effective.label} — ${pendingNote}`
      : !isOverride && appliedMode
        ? approvalModeLabel(appliedMode)
        : // #3290: before Station takes over, OpenCode's own rules decide.
          // Codex likewise runs its own configuration until a pick.
          effective.mode === 'connection-default' &&
            engineConnectionId === 'opencode'
          ? "OpenCode's own settings"
          : effective.mode === 'connection-default' &&
              engineConnectionId === 'codex'
            ? "Codex's own settings"
            : displayedMode === effective.mode
              ? effective.label
              : approvalModeLabel(displayedMode);
  const chipText = isPendingApply
    ? `${approvalModeChipLabel('never')} · pending`
    : isPendingRestrict || isRefused
      ? `${approvalModeChipLabel(displayedMode)} · ${isRefused ? 'needs restart' : 'pending'}`
      : isOverride
        ? approvalModeChipLabel(displayedMode)
        : notApplied
          ? // #3290: visibly not the chip a mode Station applied shows.
            appliedMode
            ? `${approvalModeChipLabel(appliedMode)} · kept`
            : 'Own settings'
          : agentDefaultShown
            ? `${approvalModeChipLabel(displayedMode)} (agent default)`
            : approvalModeChipLabel(displayedMode);
  const notAppliedNote =
    notApplied && isApprovalMode(sessionOverride)
      ? ` — ${approvalModeLabel(sessionOverride)} was not applied: Station couldn't switch the engine to its approval rules`
      : '';
  const accessibleLabel = `${
    isOverride
      ? selectedLabel
      : agentDefaultShown
        ? // Full access has one name, so it is not announced twice.
          approvalModeLabel(displayedMode) ===
          approvalModeChipLabel(displayedMode)
          ? chipText
          : `${chipText} — ${approvalModeLabel(displayedMode)}`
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
      : 'In effect: not reported by the engine yet'
    : effective.mode === 'connection-default'
      ? 'In effect: the engine’s own settings; it hasn’t reported which mode'
      : `${approvalModeSourceNote(effective.source)}${
          isNewSession ? '' : ' · not confirmed by the engine yet'
        }`;

  useEffect(() => {
    if (!paletteChatId || !supported) return;
    return registerChatPermissionCommand({
      chatId: paletteChatId,
      modeLabel: selectedLabel,
      open: () => setSheetOpener('palette'),
    });
  }, [paletteChatId, supported, selectedLabel]);

  if (!supported) return null;

  return (
    <>
      <ComposerChoice
        ref={triggerRef}
        {...approvalChoiceIndicators({
          mode: displayedMode,
          override: isOverride,
          refused: isRefused,
          pending: isPendingApply || isPendingRestrict || notApplied,
        })}
        className={`chat-input__approval-chip ${
          isPendingApply || isPendingRestrict || isRefused || notApplied
            ? 'chat-input__approval-chip--pending'
            : isOverride
              ? 'chat-input__approval-chip--override'
              : 'chat-input__approval-chip--default'
        }`}
        aria-haspopup="dialog"
        aria-expanded={sheetOpener !== null}
        /* The visible chip text must be contained in the accessible name
           (WCAG 2.5.3 Label in Name) or a speech-input user cannot activate it
           by what they see. The pending state's short form ("Full access ·
           pending") is not a substring of the long form, so it is composed in
           explicitly rather than replaced. */
        aria-label={`Approval mode: ${
          isPendingApply
            ? `${chipText} — takes effect next turn`
            : isPendingRestrict || isRefused
              ? `${chipText} — ${pendingNote}`
              : accessibleLabel
        }.${policyBoundary}${reviewerDisclosure} Approval ${chipText}`}
        title={`Approval: ${selectedLabel}.${policyBoundary}`}
        onClick={() => setSheetOpener((open) => (open ? null : 'chip'))}
        caption="Approval"
        icon={<ShieldGlyph />}
        value={chipText}
        valueClassName="chat-input__approval-chip-label"
      />
      {sheetOpener && (
        <LazyBoundary
          load={loadComposerModeSheet}
          componentProps={{
            triggerRef:
              sheetOpener === 'palette'
                ? (runSetupTrigger ?? triggerRef)
                : triggerRef,
            effectiveMode: displayedMode,
            engineConnectionId,
            onClose: () => setSheetOpener(null),
            onSelect: (mode) => {
              if (mode === 'never') closeRunSetup?.();
              onChange(mode);
            },
            sourceNote,
            policyNote: policyExplanation,
            reviewerNote,
            pendingNote,
            chatOverride: isOverride,
            activeMode: appliedMode
              ? approvalModeLabel(appliedMode)
              : undefined,
            isNewSession,
          }}
          pending={null}
        />
      )}
    </>
  );
}

export function ApprovalModeChip(props: ApprovalModeChipProps) {
  return (
    <ConversationManagedPolicyProvider>
      <ApprovalModeChipContent {...props} />
    </ConversationManagedPolicyProvider>
  );
}
