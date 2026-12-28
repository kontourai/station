import { type EngineId } from '@kontourai/station-contracts/agent-identity';
import { modelLabelParts } from '@kontourai/station-shared/model-label';
import {
  type CSSProperties,
  cloneElement,
  isValidElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { namedModelLabel, shortModelLabel } from '../utils/modelCapabilities';
import { ComposerChoice } from './ComposerChoice';
import {
  ComposerChoiceSummary,
  ComposerRunSetupClose,
  ComposerRunSetupTrigger,
  ComposerTextarea,
} from './ComposerChoiceSummary';
import { AgentIcon, agentIconEngineId } from './icons/AgentIcon';
import {
  BrandIcon,
  hasBundledEngineMark,
  resolveBrandKey,
} from './icons/BrandIcon';
import { AgentGlyph, WarningGlyph } from './icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';
import { Skeleton } from './state';
import { useAgentAlone } from './useAgentAlone';
import './ComposerRunControl.css';

// Measure against the space the row offers. Watching the button itself
// would measure its shortened width and keep it short when the row grows.
function fitModelFamily(family: HTMLSpanElement | null) {
  const model = family?.parentElement;
  const row = family?.closest('.composer-choices');
  if (!family || !model || !row || typeof ResizeObserver === 'undefined')
    return;
  const fit = () => {
    family.hidden = false;
    family.hidden = model.scrollWidth > model.clientWidth;
  };
  const observer = new ResizeObserver(fit);
  observer.observe(row);
  return () => observer.disconnect();
}

/** One setup entry point for replies and every start surface. Picker owners stay mounted. */
export function ComposerRunControl({
  label,
  agentLabel,
  agentFirst = false,
  initials = false,
  modelLabel,
  offeredModels,
  effort,
  icon,
  engineId,
  children,
  loadingLabel,
  notice,
  description,
  autopilotActive = false,
  closeHandle,
  textareaRef,
  triggerRef,
}: {
  label: string;
  agentLabel?: string;
  /** A new chat names its Agent first, and the model gives way to it. */
  agentFirst?: boolean;
  /** An Agent someone made has its own initials and colour for a mark. */
  initials?: boolean;
  modelLabel?: string;
  /**
   * Every model label the current list offers, so a `route/model` label keeps
   * its route when another offered model has the same name.
   */
  offeredModels?: readonly string[];
  /** The requested reasoning effort, shown after the model; absent when the engine default applies. */
  effort?: string;
  icon: ReactNode;
  engineId?: EngineId | null;
  children: ReactNode;
  loadingLabel?: string;
  /** A short fact the closed trigger states beside its label, which gives way first. */
  notice?: string;
  /** The trigger's accessible description: the sentence behind `notice`. */
  description?: string;
  /** Active Autopilot badge when Autopilot is hosted inside this panel on phones. */
  autopilotActive?: boolean;
  /**
   * Receives the panel's close, for a picker rendered outside the panel whose
   * choice opens a dialog that should replace it (an engine switch on a phone).
   */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  closeHandle?: { current: (() => void) | null };
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const agent =
    isValidElement<React.ComponentProps<typeof AgentIcon>>(icon) &&
    icon.type === AgentIcon
      ? icon.props.agent
      : undefined;
  const agentEngine = agent && agentIconEngineId(agent);
  // Explicit artwork wins over the engine's default mark, just as in BrandIcon.
  const agentBrand = agent?.icon?.startsWith('brand:')
    ? agent.icon.slice(6)
    : agent && !agent.icon && !agent.iconUrl && agentEngine
      ? resolveBrandKey(agentEngine)
      : undefined;
  const engineBrand = engineId && resolveBrandKey(engineId);
  const mark =
    agent && isValidElement<React.ComponentProps<typeof AgentIcon>>(icon)
      ? cloneElement(icon, { fallbackGlyph: !initials })
      : icon || <AgentGlyph />;
  const separator = label.lastIndexOf(' · ');
  const displayedModel =
    modelLabel ?? (separator < 0 ? undefined : label.slice(separator + 3));
  const displayedAgent = modelLabel ? agentLabel : label.slice(0, separator);
  const namesAgent = agentFirst && Boolean(displayedAgent);
  // The trigger reads a `route/model` label as its model; the accessible
  // name, the tooltip and the panel keep the route.
  const shortModel =
    displayedModel && shortModelLabel(displayedModel, offeredModels);
  const shownModel =
    shortModel && namesAgent ? namedModelLabel(shortModel) : shortModel;
  const parts =
    engineId === 'claude' && shownModel
      ? modelLabelParts(shownModel)
      : undefined;
  // Effort qualifies a Model, so it is shown only beside one.
  const shownEffort = displayedModel ? effort : undefined;
  const labelRef = useRef<HTMLSpanElement>(null);
  useAgentAlone(
    labelRef,
    namesAgent
      ? [displayedAgent, shownModel, shownEffort].join(' · ')
      : undefined,
  );
  const contentId = useId();
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!closeHandle) return;
    closeHandle.current = close;
    return () => {
      closeHandle.current = null;
    };
  }, [closeHandle, close]);
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const [summaries, setSummaries] = useState<
    Record<string, { label: string; safety?: string; changed?: boolean }>
  >({});
  const publish = useCallback(
    (
      id: string,
      label: string | undefined,
      safety?: string,
      changed?: boolean,
    ) => {
      setSummaries((current) => {
        if (
          current[id]?.label === label &&
          current[id]?.safety === safety &&
          current[id]?.changed === changed
        )
          return current;
        const next = { ...current };
        if (label === undefined) delete next[id];
        else next[id] = { label, safety, changed };
        return next;
      });
    },
    [],
  );
  const choices = Object.values(summaries);
  const details = choices
    .filter(
      ({ label }) =>
        /^(Approval|Permissions|Session mode):/.test(label) ||
        /^Approval mode:/.test(label),
    )
    .map(({ label }) =>
      label
        .replace(/^[^:]+:\s*/, '')
        .split(/[.—]/)[0]
        .trim(),
    );
  const safety = [
    ...new Set(
      choices.flatMap(({ safety }) => (safety ? safety.split('; ') : [])),
    ),
  ];
  const changed = choices.some((choice) => choice.changed);
  const summary = [
    ...new Set([
      shownEffort ? `${label} · ${shownEffort}` : label,
      ...details,
      ...safety,
      ...(changed ? ['changed for this conversation'] : []),
      ...(notice ? [notice] : []),
    ]),
  ].join('; ');
  return (
    <>
      {loadingLabel ? (
        <span role="status" aria-label={loadingLabel}>
          <Skeleton variant="line" width="9rem" />
        </span>
      ) : (
        <ComposerChoice
          ref={trigger}
          className="composer-run-control"
          caption={null}
          value={
            !displayedModel ? (
              label
            ) : (
              <span
                ref={labelRef}
                className={`composer-run-control__label${namesAgent ? ' composer-run-control__label--agent-first' : ''}`}
              >
                {/* A new chat leads with who will answer. In a reply the mark
                    says it, so the scarce text goes to the Model. The
                    accessible name keeps the full label. */}
                {(namesAgent || !icon) && displayedAgent && (
                  <span className="composer-run-control__agent">
                    {displayedAgent}
                    {!namesAgent && ' · '}
                  </span>
                )}
                <span className="composer-run-control__model">
                  {/* Leaves with the model, so no name ends in a dot. */}
                  {namesAgent && ' · '}
                  {parts?.family ? (
                    <>
                      <span key={shownModel} ref={fitModelFamily}>
                        {parts.family}
                      </span>
                      {parts.rest}
                    </>
                  ) : (
                    shownModel
                  )}
                </span>
                {shownEffort && (
                  <span className="composer-run-control__effort">
                    {' · '}
                    {shownEffort}
                  </span>
                )}
              </span>
            )
          }
          icon={
            <span className="composer-run-control__marks">
              <span className="composer-run-control__agent-mark">{mark}</span>
              {engineId &&
                hasBundledEngineMark(engineId) &&
                agentBrand !== engineBrand && (
                  <span className="composer-run-control__engine-mark">
                    <BrandIcon name="" engineId={engineId} size={16} />
                  </span>
                )}
              {changed && (
                <span
                  className="composer-run-control__changed"
                  aria-hidden="true"
                />
              )}
              {safety.length > 0 && (
                <span
                  className="composer-run-control__safety"
                  aria-hidden="true"
                >
                  <WarningGlyph />
                </span>
              )}
              {autopilotActive && safety.length === 0 && (
                <span
                  className="composer-run-control__autopilot-dot"
                  aria-hidden="true"
                />
              )}
            </span>
          }
          notice={
            notice && (
              <span className="composer-run-control__notice" aria-hidden="true">
                {/* The separator collapses with the label it follows. */}
                <span className="composer-run-control__notice-separator">
                  {'· '}
                </span>
                {notice}
              </span>
            )
          }
          // The least of a name worth showing is seven characters, or the
          // whole of a shorter one (ComposerRunControl.css).
          style={
            {
              '--composer-run-name': Math.min(
                7,
                (namesAgent ? displayedAgent : shownModel)?.length ?? 7,
              ),
              // The model after an Agent's name, with the " · " before it.
              '--composer-run-model': Math.min(
                8,
                (shownModel?.length ?? 5) + 3,
              ),
            } as CSSProperties
          }
          title={description ? `${summary}. ${description}` : summary}
          aria-label={summary}
          aria-describedby={description ? descriptionId : undefined}
          data-testid="run-setup-trigger"
          aria-haspopup="dialog"
          aria-controls={contentId}
          aria-expanded={open}
          onClick={() => setOpen(true)}
        />
      )}
      {description && (
        <span id={descriptionId} hidden>
          {description}
        </span>
      )}
      <ResponsiveDialogSurface
        open={open}
        preserveComposerFocus
        composerTextareaRef={textareaRef}
        layer="popover"
        // A picker opened from a choice here replaces this panel rather than
        // stacking on it.
        yieldToChildPopover
        ariaLabel="Run settings"
        onClose={() => setOpen(false)}
        anchorRef={trigger}
        returnFocusTarget={trigger.current}
        overlayClassName="composer-popover-overlay composer-popover-overlay--start"
        panelClassName="composer-popover-panel composer-run-panel"
      >
        <ResponsiveDialogHeader
          title="Run settings"
          closeLabel="Close settings"
          onClose={() => setOpen(false)}
        />
        <ComposerChoiceSummary.Provider value={publish}>
          <ComposerRunSetupClose.Provider value={close}>
            <div id={contentId} className="composer-run-panel__choices">
              <ComposerRunSetupTrigger.Provider value={trigger}>
                <ComposerTextarea.Provider value={textareaRef}>
                  {children}
                </ComposerTextarea.Provider>
              </ComposerRunSetupTrigger.Provider>
            </div>
          </ComposerRunSetupClose.Provider>
        </ComposerChoiceSummary.Provider>
      </ResponsiveDialogSurface>
    </>
  );
}
