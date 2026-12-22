import type { ProjectChatApprovalDefault } from '@kontourai/station-contracts/project-chat-defaults';
import { useRef, useState } from 'react';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { type AgentData, useAgents } from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useUiMessages } from '../../i18n/UiMessages';
import { personalApprovalMode } from '../../lib/account-preference-values';
import {
  type ApprovalMode,
  acpApprovalFor,
  approvalChoiceIndicators,
  approvalModeChipLabel,
  approvalModeKnobSupported,
  approvalModeLabel,
  approvalModeSourceNote,
  CODEX_DEFAULT_APPROVAL_DESCRIPTION,
  nonAcpApprovalEngine,
  resolveEffectiveApprovalMode,
} from '../../utils/approvalMode';
import { ComposerChoice } from '../ComposerChoice';
import { ShieldGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';

/** The chat composer's own picker, loaded only when opened (ApprovalModeChip). */
const loadComposerModeSheet = () =>
  import('../badges/ComposerModeSheet').then((module) => ({
    default: module.ComposerModeSheet,
  }));

export type ApprovalSources = {
  acpConnections?: readonly {
    id: string;
    command?: string | null;
    stationApprovalRequests?: true;
  }[];
  projectDefault?: ProjectChatApprovalDefault;
  projectDefaultUnavailable?: boolean;
  pick?: ApprovalMode;
};

export function startApprovalControl(
  agent: AgentData | undefined,
  acpConnections: ApprovalSources['acpConnections'],
) {
  const connectionId = agent?.execution?.agentConnectionId;
  const acp = acpApprovalFor(
    acpConnections?.find((connection) => connection.id === connectionId),
  );
  const engine = acp ? acp.engineId : nonAcpApprovalEngine(connectionId);
  return {
    engine,
    acpControl: acp?.control,
    supported: approvalModeKnobSupported(engine, acp?.control),
  };
}

export function useStartApproval(
  {
    acpConnections,
    projectDefault,
    projectDefaultUnavailable = false,
    pick,
  }: ApprovalSources,
  agents: readonly AgentData[],
) {
  const account = useAccountPreferences();
  const managed = useManagedApprovalCeiling();
  const config = useConfig();
  return (agentSlug: string) => {
    const actual = agents.find((entry) => entry.slug === agentSlug);
    const { engine, acpControl, supported } = startApprovalControl(
      actual,
      acpConnections,
    );
    const resolved = resolveEffectiveApprovalMode({
      engineConnectionId: engine ?? undefined,
      acpControl,
      sessionOverride: pick,
      agentDefault: actual?.execution?.approvalMode,
      projectDefault,
      projectDefaultUnavailable,
      personalDefault: personalApprovalMode(account.data?.values, engine),
      stationDefault: config?.defaultApprovalMode,
    });
    // Station clamps inherited permissions. An explicit pick is shown as picked.
    const startMode =
      resolved.source === 'session override'
        ? resolved.mode
        : managed.clamp(resolved.mode);
    const label =
      resolved.source === 'project unavailable'
        ? 'Set at start'
        : approvalModeChipLabel(startMode);
    return {
      engine,
      resolved,
      startMode,
      label,
      managed,
      supported,
    };
  };
}

/**
 * Startup intent; a running session's chip separately reports engine
 * confirmation. With `onPick`, the chip opens the chat composer's approval
 * picker, and the pick is this start's own (it outranks every default, as a
 * pick in a running chat does).
 */
export function StartApprovalSummary({
  agent,
  executionAgentId,
  acpConnections,
  projectDefault,
  projectDefaultUnavailable = false,
  pick,
  onPick,
  autopilot,
}: {
  agent: AgentData;
  executionAgentId?: string;
  onPick?: (mode: ApprovalMode) => void;
  autopilot?: { seconds?: number; onPick: (seconds?: number) => void };
} & ApprovalSources) {
  const text = useUiMessages();
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const agents = useAgents();
  const {
    engine,
    resolved,
    startMode,
    label: modeLabel,
    managed,
    supported,
  } = useStartApproval(
    { acpConnections, projectDefault, projectDefaultUnavailable, pick },
    agents,
  )(executionAgentId ?? agent.slug);
  if (!supported) return null;
  const label = text(modeLabel);
  const lowered = startMode !== resolved.mode;
  const title = `${
    resolved.source === 'session override'
      ? text('Chosen for this chat.')
      : resolved.source === 'project unavailable'
        ? text(
            "This project's new-chat settings could not be read here; Station applies them when the chat starts.",
          )
        : resolved.mode === 'connection-default'
          ? engine === 'codex'
            ? text(CODEX_DEFAULT_APPROVAL_DESCRIPTION)
            : text('The engine has not reported its active approval mode yet.')
          : lowered && managed.summary
            ? text`Requested at startup, from ${text(resolved.source)}, lowered by ${managed.summary.organization}'s policy.`
            : text`Requested at startup, from ${text(resolved.source)}.`
  }${
    resolved.source !== 'session override' &&
    projectDefault?.fallback === 'no-history'
      ? text(
          ' No chat in this project has been recorded yet, so the last-used mode is not available.',
        )
      : resolved.source !== 'session override' &&
          projectDefault?.fallback === 'full-access-not-granted'
        ? text(
            ' Your last chat here ran with full access, which is only reused when you can grant it.',
          )
        : ''
  }`;
  const fullLabel =
    resolved.source === 'project unavailable'
      ? label
      : text(approvalModeLabel(startMode));
  const autopilotNote = autopilot?.seconds
    ? text` Autopilot for ${autopilot.seconds / 3600}h when the chat starts.`
    : '';
  const tooltip =
    (fullLabel === label ? title : `${fullLabel}. ${title}`) + autopilotNote;
  const accessibleName = text`Permissions: ${fullLabel}. ${title}${autopilotNote}`;
  if (!onPick)
    return (
      <ComposerChoice
        className="start-composer__chip"
        {...approvalChoiceIndicators({
          mode: startMode,
          override: resolved.source === 'session override',
        })}
        caption="Permissions"
        icon={<ShieldGlyph />}
        value={label}
        aria-label={accessibleName}
        title={tooltip}
        disabled
      />
    );
  return (
    <>
      <ComposerChoice
        ref={triggerRef}
        className="start-composer__chip start-composer__chip--approval"
        aria-haspopup="dialog"
        aria-expanded={isSheetOpen}
        aria-label={accessibleName}
        title={tooltip}
        onClick={() => setIsSheetOpen((open) => !open)}
        {...approvalChoiceIndicators({
          mode: startMode,
          override: resolved.source === 'session override',
        })}
        caption="Permissions"
        icon={<ShieldGlyph />}
        value={
          autopilot?.seconds
            ? text`Autopilot · ${autopilot.seconds / 3600}h`
            : label
        }
      />
      {isSheetOpen && (
        <LazyBoundary
          load={loadComposerModeSheet}
          componentProps={{
            triggerRef,
            effectiveMode: startMode,
            engineConnectionId: engine ?? undefined,
            onClose: () => setIsSheetOpen(false),
            onSelect: onPick,
            sourceNote:
              resolved.mode === 'connection-default' &&
              resolved.source !== 'session override'
                ? text(
                    'Uses the engine’s saved permissions; confirmed after startup.',
                  )
                : text(approvalModeSourceNote(resolved.source)),
            isNewSession: true,
            draftAutopilot: autopilot,
          }}
          pending={null}
        />
      )}
    </>
  );
}
