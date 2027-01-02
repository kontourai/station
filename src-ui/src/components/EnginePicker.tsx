/**
 * archive#1194: the picker that binds Station's
 * built-in DEFAULT agent to an engine.
 *
 * Settings stages the choice in its draft. Chat setup saves it immediately.
 *
 * Deliberately does NOT cover `station-voice` ( 2): Voice is a
 * speech-to-speech agent (`voice-session.ts`'s `IS2SProvider`, e.g. Nova
 * Sonic) that never reads an engine binding — "running Voice on Claude
 * Code/Codex" is a category error, not a real capability this picker can
 * honestly offer.
 *
 * Every capability judgement comes from
 * `@kontourai/station-contracts/engine-capability-matrix` via
 * `utils/engineBinding.ts` — the SAME matrix the agent editor's own engine
 * picker (archive#975, `AgentEditorBasicTab.tsx`) reads and the same one
 * `session-agent-resolution.ts` keys its station-control exemption on — so
 * this never hardcodes a per-engine-id branch and can never diverge from
 * what the resolver will accept.
 */

import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  controlPlaneCapableEngineNames,
  resolveBuiltinAgentEngineBinding,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  useConfigQuery,
  useEngineConnectionsQuery,
  useReconnectACPConnectionMutation,
  useUpdateConfigMutation,
} from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useSystemStatus } from '../hooks/useSystemStatus';
import {
  capableEngineOptions,
  type EnginePickerOption,
  isStationChatReady,
  pendingObservationCopy,
  pendingObservationEngineOptions,
  readyEngineOptions,
  unreadyEngineConnections,
} from '../utils/engineBinding';
import { joinNames } from '../utils/joinNames';
import { Button } from './Button';
import {
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from './ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from './state';
import './EnginePicker.css';

/**
 * Only capable engines are ever offered (see `capableEngineOptions`), so
 * every row on screen carries the same capability — a per-row badge could
 * only ever read one value, which is noise that implies a contrast the
 * screen no longer has. The description still says what the engine can do.
 */
const CAPABILITY_DESCRIPTION =
  'Can operate Station — agents, skills, integrations, and jobs.';

/**
 * The sentence that names what to connect. Derived from the capability
 * matrix itself (`controlPlaneCapableEngineNames`), never written out
 * here: an engine gains or loses its place in this list the moment its
 * matrix cell changes, exactly as Codex did when archive#1195 shipped
 * `'url-token'`. A hardcoded sentence would have kept saying "Claude Code"
 * for weeks after Codex became capable.
 */
function capableEngineSentence(): string {
  return joinNames(controlPlaneCapableEngineNames());
}

export interface EnginePickerProps {
  /** Called after a choice is successfully saved. */
  onChosen: () => void;
  /** Called when the user dismisses without choosing. */
  onDismiss: () => void;
  /**
   * archive#settings-revamp: the Settings "Change…" action
   * (`views/settings/BuiltinEngineRow.tsx`) overrides this copy so the modal
   * reads as a deliberate re-configuration rather than first-run framing.
   * The none-capable panel below keeps its own title and description — there
   * is nothing to choose there, so a "choose an engine" title supplied by
   * any call site would be a false promise.
   */
  eyebrow?: string;
  title?: string;
  description?: string;
  /**
   * archive#settings-revamp: when provided, the
   * picker calls this with the chosen connectionId (then `onChosen`)
   * instead of PATCHing `builtinAgentEngineConnectionId` itself. The
   * Settings "Change…" row (`views/settings/BuiltinEngineRow.tsx`) passes
   * this so the choice flows into SettingsView's own batched draft/dirty-
   * state/Save/Discard cycle — without it, the picker's own immediate save
   * would land server-side, but the page's dirty-draft re-sync guard skips
   * adopting fresh server data while the user has unsaved edits, so the
   * NEXT Save would silently overwrite the just-made choice back to the
   * stale draft value.
   */
  onSelect?: (connectionId: EngineConnectionId | null) => void;
  /**
   * #1582 A5. `'modal'` (the default, and what Settings' "Change…" opens) is
   * this component's own scrim, panel, eyebrow, title and dismiss. `'step'`
   * renders the CONTENT ONLY, for a caller that already owns a dialog — the
   * first-run chapter, whose header carries the title, the step counter and
   * the close control, and whose actions row carries the primary tone. The
   * role screen used to be a second overlay with its own visual system
   * beside a three-step wizard; one numbering means one surface.
   */
  variant?: 'modal' | 'step';
  /**
   * Reports the title this picker actually rendered, so a `'step'` caller's
   * shared header can print it. Load-bearing for the none-capable panel:
   * "Choose what powers Station" over a screen that says nothing here can is
   * a question the screen cannot answer.
   */
  onTitleChange?: (title: string) => void;
}

export function EnginePicker(props: EnginePickerProps) {
  const requestScope = useHostRequestAuthorityScope();
  return (
    <EngineChoices
      key={JSON.stringify([requestScope?.apiBase, requestScope?.authorityKey])}
      {...props}
      requestScope={requestScope}
    />
  );
}

function EngineChoices({
  requestScope,
  onChosen,
  onDismiss,
  eyebrow = 'First run',
  title = 'Choose the engine for the Station agent',
  description = 'Station found more than one ready engine. Choose one to run the Station agent.',
  onSelect,
  variant = 'modal',
  onTitleChange,
}: EnginePickerProps & {
  requestScope: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
  const status = useSystemStatus();
  const query = {
    enabled: !!requestScope,
    staleTime: 0,
    refetchOnMount: true,
    readTarget: requestScope && {
      targetApiBase: requestScope.apiBase,
      requestScope,
    },
  };
  const engines = useEngineConnectionsQuery(query);
  const settings = useConfigQuery(query);
  const config = settings.data;
  const connections = engines.data ?? [];
  const reads = [engines, settings, status];
  const failed = reads.filter((read) => read.isError);
  const failedRead = failed.length > 0;
  const loading = reads.some(
    (read) => read.isLoading || (read.isFetching && !read.isFetchedAfterMount),
  );
  const updateConfig = useUpdateConfigMutation({ requestScope });

  const stationChatReady = status.data
    ? isStationChatReady(status.data)
    : false;
  const readyOptions = readyEngineOptions({ stationChatReady, connections });
  // Owner directive (archive#1194): offer ONLY engines that can actually
  // power the assistant. Chat readiness is already decoupled from this
  // choice (archive#1263), so the only thing this modal binds is the ability to
  // operate Station — and an engine that cannot carry `station-control`
  // would deliver an assistant that responds and cannot do the one thing it
  // exists for.
  const options = capableEngineOptions(readyOptions);
  // archive#1549: ready engines Station has a reviewed mechanism for but has
  // never observed. Listed and explained, never offered as a radio — see
  // `pendingObservationEngineOptions`.
  const pendingOptions = pendingObservationEngineOptions(readyOptions);
  const readyExternalEngines = options
    .filter(
      (
        option,
      ): option is EnginePickerOption & {
        connectionId: NonNullable<EnginePickerOption['connectionId']>;
      } => option.connectionId !== null,
    )
    .map((option) => ({
      connectionId: option.connectionId,
      matrix: option.matrix,
      // archive#1549: the observation MUST travel with the
      // matrix here. `resolveBuiltinAgentEngineBinding` re-derives capability
      // from (matrix, observation) rather than trusting the caller's filter,
      // so dropping it would make this picker offer a row it then refuses to
      // resolve — rendering a user's own verified engine unselected and
      // saving `null` (Station) over a working binding on confirm.
      controlPlaneObservation: option.controlPlaneObservation,
    }));

  const explicitConnectionId = (config as AppConfig | undefined)
    ?.builtinAgentEngineConnectionId;
  const defaultBinding = resolveBuiltinAgentEngineBinding({
    explicitConnectionId,
    stationChatReady,
    readyExternalEngines,
    unreadyExternalEngines: unreadyEngineConnections(connections),
  });
  const computedDefaultId = defaultBinding?.connectionId ?? null;

  const [selectedId, setSelectedId] = useState<
    EngineConnectionId | null | undefined
  >(undefined);
  const resolvedSelectedId =
    selectedId !== undefined ? selectedId : computedDefaultId;

  // Each probe starts a process. Run it once per unresolved connection and
  // track its own promise even when several probes share a mutation observer.
  const { mutateAsync: probeConnection } = useReconnectACPConnectionMutation({
    requestScope,
  });
  const probedRef = useRef<Set<string>>(new Set());
  const [checkingIds, setCheckingIds] = useState<string[]>([]);
  const pendingIds = pendingOptions
    .map((option) => option.connectionId)
    .filter((id): id is EngineConnectionId => id !== null)
    .join(',');
  useEffect(() => {
    if (!pendingIds || loading || failedRead || !requestScope?.isCurrent())
      return;
    for (const id of pendingIds.split(',')) {
      if (probedRef.current.has(id)) continue;
      probedRef.current.add(id);
      setCheckingIds((current) =>
        current.includes(id) ? current : [...current, id],
      );
      // The SDK refreshes engine inventory after a successful or failed probe.
      void Promise.resolve(probeConnection(id))
        .catch(() => undefined)
        .finally(() => {
          setCheckingIds((current) => current.filter((each) => each !== id));
        });
    }
  }, [pendingIds, probeConnection, requestScope, failedRead, loading]);

  // archive#1549: the not-yet-observed rows, shared by both panels below.
  // Rendered as plain rows with no `<input type="radio">` — the absence of a
  // control IS the honesty: there is nothing to choose here yet, and a
  // disabled radio would still assert the row belongs to the same set of
  // answers as the selectable ones.
  const pendingRows =
    pendingOptions.length === 0 ? null : (
      <section
        className="engine-picker__options"
        data-testid="engine-picker-pending-observation"
        aria-label="Engines Station is still checking"
      >
        {pendingOptions.map((option) => (
          <div
            key={option.connectionId ?? option.name}
            className="engine-picker__option engine-picker__option--pending"
            data-testid={`engine-picker-pending-${option.connectionId ?? option.name}`}
          >
            <div className="engine-picker__option-body">
              <div className="engine-picker__option-name">{option.name}</div>
              <div className="engine-picker__option-detail">
                {pendingObservationCopy(
                  option.name,
                  option.connectionId !== null &&
                    checkingIds.includes(option.connectionId),
                )}
              </div>
            </div>
          </div>
        ))}
      </section>
    );

  // The title THIS render put on screen, which is not always the one the
  // caller asked for: the none-capable panel answers a different question.
  const noneCapable =
    requestScope && !failedRead && !loading && options.length === 0;
  const resolvedTitle = noneCapable
    ? pendingOptions.length > 0
      ? 'No connected engine can run the Station agent yet'
      : 'No connected engine can run the Station agent'
    : title;
  useEffect(() => {
    onTitleChange?.(resolvedTitle);
  }, [onTitleChange, resolvedTitle]);

  /**
   * The chrome, or the absence of it. A `'step'` caller already owns a
   * dialog: a second scrim inside it would darken its own panel, and a
   * second title and dismiss would duplicate the header above.
   */
  const shell = (body: ReactNode, panelTestId?: string) =>
    variant === 'step' ? (
      <div className="engine-picker--step" data-testid="engine-picker">
        {panelTestId ? <div data-testid={panelTestId}>{body}</div> : body}
      </div>
    ) : (
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabelledBy="engine-picker-title"
        onClose={onDismiss}
        historyMode="none"
        overlayClassName="engine-picker engine-picker__backdrop"
        overlayStyle={{ position: 'fixed' }}
        panelClassName="engine-picker__panel"
        panelAttributes={{ 'data-testid': panelTestId ?? 'engine-picker' }}
        dismissOnBackdrop={false}
        sheetGesture={false}
      >
        <div className="engine-picker__eyebrow">{eyebrow}</div>
        <div className="engine-picker__header">
          <div className="engine-picker__title" id="engine-picker-title">
            {resolvedTitle}
          </div>
          <button
            type="button"
            aria-label="Dismiss engine picker"
            onClick={onDismiss}
            className="engine-picker__dismiss"
          >
            ×
          </button>
        </div>
        {body}
      </ResponsiveDialogSurface>
    );

  if (!requestScope || failedRead || loading) {
    return shell(
      <>
        {!requestScope ? (
          <ErrorState
            variant="compact"
            title="Reconnect to this Station to choose an engine"
          />
        ) : failedRead ? (
          <ErrorState
            variant="compact"
            title="Couldn't load engine choices"
            retrying={failed.some((read) => read.isFetching)}
            onRetry={() => {
              if (!requestScope.isCurrent()) return;
              for (const read of failed) void read.refetch();
            }}
          />
        ) : (
          <SkeletonBlock label="Loading engine choices" />
        )}
        <Button variant="secondary" onClick={onDismiss}>
          Decide later
        </Button>
      </>,
    );
  }

  if (options.length === 0) {
    // Nothing to choose from. This is a REACHABLE steady state once
    // incapable engines are filtered out — an engine can be connected and
    // ready and still be unable to run the assistant — and the only way in
    // here is a deliberate click on "Change…". Rendering null would leave
    // that button silently doing nothing, and the owner rejected greying it
    // out for the same reason: the user is left to discover elsewhere why
    // the assistant never appeared. So the modal opens and explains.
    //
    // Nothing is persisted from this panel. The state resolves by itself the
    // moment an engine's matrix cell gains a station-control delivery
    // mechanism (exactly how Codex went from excluded to offered when archive#1195
    // shipped `'url-token'`), and any saved choice must still be sitting
    // there untouched when it does.
    // archive#1549: a not-yet-observed engine has NOT been judged incapable,
    // so it must not appear in the "can chat, but it can't operate Station"
    // sentence — that sentence is a verdict, and Station has not reached one.
    // It gets its own row below instead.
    const incapableNames = readyOptions
      .filter((option) => option.capability !== 'observation-required')
      .map((option) => option.name);
    const capableNames = capableEngineSentence();
    return shell(
      <>
        {/*
            MERGE (#1644 x #1547 AC5). Gated so a panel whose only unresolved
            engine is mid-check doesn't state a verdict Station hasn't reached.
            archive#1547: "answer questions about Station" is backed by the ACP
            adapter granting `station-docs` on every ACP session; the
            zero-engine line makes no docs claim, since a capable engine gets
            docs through the assistant itself.
*/}
        {(incapableNames.length > 0 || pendingOptions.length === 0) && (
          <div className="engine-picker__description">
            {incapableNames.length === 0
              ? 'No engine is connected yet.'
              : `${joinNames(incapableNames)} can chat and answer questions about Station, but can't run the Station agent.`}
          </div>
        )}
        {pendingRows}
        {pendingOptions.length > 0 && (
          // Without this, the only call to action on a panel whose one
          // unresolved engine is mid-check would be "go connect a different
          // engine" — true, but the wrong thing to tell that user.
          <div className="engine-picker__description">
            This updates if Station finds one that can.
          </div>
        )}
        <div className="engine-picker__description">
          Engines that can: {capableNames}. Add one in Customize.
        </div>
        {variant === 'step' ? (
          <ResponsiveSurfaceActions className="first-run-chapter__actions">
            <Button variant="primary" onClick={onDismiss}>
              Got it
            </Button>
          </ResponsiveSurfaceActions>
        ) : (
          <button
            type="button"
            className="engine-picker__primary"
            onClick={onDismiss}
          >
            Got it
          </button>
        )}
      </>,
      'engine-picker-none-capable',
    );
  }

  const saving = updateConfig.isPending;
  // Station is a real option with a null ID. Any selected engine can
  // disappear during a refresh, including that one.
  const confirmDisabled =
    saving ||
    !options.some((option) => option.connectionId === resolvedSelectedId);
  const confirm = () => {
    if (confirmDisabled || !requestScope.isCurrent()) return;
    if (onSelect) {
      // route the choice through the caller's own draft/save cycle — no
      // network mutation here.
      onSelect(resolvedSelectedId);
      onChosen();
      return;
    }
    updateConfig.mutate(
      { builtinAgentEngineConnectionId: resolvedSelectedId },
      {
        onSuccess: () => {
          if (requestScope.isCurrent()) onChosen();
        },
      },
    );
  };

  return shell(
    <>
      <div className="engine-picker__description">{description}</div>

      <div className="engine-picker__options" role="radiogroup">
        {options.map((option) => {
          const optionKey = option.connectionId ?? 'station';
          const isSelected = resolvedSelectedId === option.connectionId;
          return (
            <label
              key={optionKey}
              className={`engine-picker__option${
                isSelected ? ' engine-picker__option--selected' : ''
              }`}
            >
              <input
                type="radio"
                name="engine-picker-option"
                value={optionKey}
                checked={isSelected}
                onChange={() => setSelectedId(option.connectionId)}
              />
              <div className="engine-picker__option-body">
                <div className="engine-picker__option-name">{option.name}</div>
                <div className="engine-picker__option-detail">
                  {CAPABILITY_DESCRIPTION}
                </div>
              </div>
            </label>
          );
        })}
      </div>

      {pendingRows}
      {updateConfig.isError ? (
        <ErrorState variant="compact" title="Couldn't save the engine" />
      ) : null}

      {variant === 'step' ? (
        <ResponsiveSurfaceActions className="first-run-chapter__actions">
          <Button variant="secondary" onClick={onDismiss}>
            Decide later
          </Button>
          <Button
            variant="primary"
            disabled={confirmDisabled}
            pending={saving}
            pendingLabel="Saving…"
            onClick={confirm}
          >
            Use this engine
          </Button>
        </ResponsiveSurfaceActions>
      ) : (
        <>
          <button
            type="button"
            className="engine-picker__primary"
            disabled={confirmDisabled}
            onClick={confirm}
          >
            {saving ? 'Saving…' : 'Use this engine'}
          </button>
          <button
            type="button"
            className="engine-picker__secondary"
            onClick={onDismiss}
          >
            Decide later
          </button>
        </>
      )}
    </>,
  );
}
