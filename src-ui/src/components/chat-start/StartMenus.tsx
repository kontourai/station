import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import React, { useCallback, useRef, useState } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import type { AgentModelEntry } from '../../hooks/useAgentModelCatalog';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  type ExecutionStation,
  STATION_READINESS_WATCH_MS,
} from '../../hooks/useExecutionStationCatalog';
import { useStationModelCatalog } from '../../hooks/useStationModelCatalog';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { modelChoiceKey } from '../../settings/modelPickerSelection';
import {
  type EffectiveModelSource,
  modelResetSourceLabel,
} from '../../utils/execution';
import type {
  NewChatModelChoice,
  SelectableModel,
} from '../../utils/modelCapabilities';
import {
  peerHealth,
  peerRefusal,
  stationHealthBadges,
} from '../../views/station/station-health';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { type AgentFixRoute, agentFixRoute } from '../AgentReadinessCell';
import { AgentModelPicker } from '../agent-model/AgentModelPicker';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import {
  BranchGlyph,
  CheckGlyph,
  MonitorGlyph,
  PlusGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { ProjectIcon } from '../icons/ProjectIcon';
import {
  GLOBAL_CONTEXT,
  type NewChatModalContextOption,
  type NewChatWorkspaceHint,
  resolveNewChatAgentEnable,
  workspaceHintText,
} from '../modals/new-chat-modal-utils';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../ResponsiveDialogSurface';
import { StatusChipFrame } from '../StatusChipFrame';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonList,
} from '../state';
import { AgentPickerGroups, NO_AGENT_SETUP_HINT } from './AgentPickerRow';
import { ContextPickerOptions, CwdBreadcrumb } from './ContextPickerOptions';
import { START_ASKS_WHO } from './startChatSelection';
import {
  resolveNewChatAgentUnavailability,
  scheduleSelectedAgentVisibility,
} from './startPickerPresentation';
import { WorkModelDefaults } from './WorkModelDefaults';
// The menus reuse the composer popover shell (`.composer-popover-*`).
import '../chat/chat.css';
import '../control-surfaces.css';
import './StartComposer.css';
import './StartMenus.css';
import './StartStationMenu.css';

/**
 * The layer a chip menu opens on. Home's menus belong to their trigger
 * (`popover`); the dock draft's sit on its dialog, and a popover layer is
 * below a dialog's, so they take the dialog layer and stack by order.
 */
type MenuLayer = 'popover' | 'dialog';

type AgentGroups = React.ComponentProps<typeof AgentPickerGroups>['groups'];

/**
 * The Agent chip's menu: every Agent this context offers, grouped, with each
 * row's readiness, its Model trigger (the Model picker and runtime options)
 * and its repair. Choosing a row chooses the Agent; nothing starts.
 */
export function StartAgentMenu({
  anchor,
  layer,
  groups: listedGroups,
  flatList: listed,
  selectedSlug,
  loading,
  error,
  onRetry,
  onSetUpConnections,
  modelLabelFor,
  modelUnavailableFor,
  onOpenModel,
  onChoose,
  onFix,
  fixDisabledFor,
  interactionDisabled,
  search,
  onSearch,
  notice,
  onClose,
  newChatDefaultSlug,
  asking,
  forStation,
}: {
  anchor: HTMLElement | null;
  /** Several are ready and nothing says which: Start opened this to ask. */
  asking?: boolean;
  forStation?: boolean;
  layer: MenuLayer;
  /** The Agent the Station's default for new chats names, if one is recorded. */
  newChatDefaultSlug?: string;
  /** The catalog's compatibility warning for this context, when it has one. */
  notice?: string;
  groups: AgentGroups;
  flatList: AgentData[];
  selectedSlug?: string;
  loading: boolean;
  error?: unknown;
  onRetry: () => void;
  onSetUpConnections: () => void;
  modelLabelFor: (agent: AgentData) => string;
  modelUnavailableFor: (agent: AgentData) => boolean;
  onOpenModel: (agent: AgentData, trigger: HTMLElement) => void;
  onChoose: (agent: AgentData) => void;
  onFix: (agent: AgentData, route: AgentFixRoute) => void;
  fixDisabledFor: (agent: AgentData) => boolean | undefined;
  interactionDisabled?: boolean;
  search: string;
  onSearch: (value: string) => void;
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLElement | null>(anchor);
  const searchRef = useRef<HTMLInputElement>(null);
  // Start asks, and only one can do it: that one stands first.
  const ready =
    asking && !search
      ? listed.filter((agent) => agentRunnability(agent).runnable)
      : [];
  const only = ready.length === 1 ? ready[0] : undefined;
  const groups = only
    ? [
        { label: 'Ready to start', agents: [only] },
        ...listedGroups
          .map((group) => ({
            ...group,
            agents: group.agents.filter((agent) => agent !== only),
          }))
          .filter((group) => group.agents.length > 0),
      ]
    : listedGroups;
  const flatList = only
    ? [only, ...listed.filter((agent) => agent !== only)]
    : listed;
  const selected = only
    ? 0
    : flatList.findIndex((agent) => agent.slug === selectedSlug);
  const [activeIndex, setActiveIndex] = useState(Math.max(0, selected));
  const [refusal, setRefusal] = useState<string>();
  const selectedRef = useCallback((element: HTMLButtonElement | null) => {
    scheduleSelectedAgentVisibility(element);
  }, []);
  return (
    <ResponsiveDialogSurface
      layer={layer}
      ariaLabel="Choose agent"
      onClose={onClose}
      historyMode="entry"
      anchorRef={anchorRef}
      returnFocusTarget={anchor}
      initialFocusRef={searchRef}
      initialFocusPolicy="desktop"
      overlayClassName="composer-popover-overlay composer-popover-overlay--start start-menu__overlay"
      panelClassName="composer-popover-panel start-menu__panel"
    >
      <ResponsiveDialogHeader
        {...(asking ? START_ASKS_WHO : { title: 'Agent' })}
        closeLabel="Close agent list"
        onClose={onClose}
      />
      <input
        ref={searchRef}
        type="text"
        className="new-chat-modal__search start-menu__search"
        aria-label="Search agents"
        placeholder="Search agents…"
        value={search}
        onChange={(event) => {
          onSearch(event.target.value);
          setActiveIndex(0);
          setRefusal(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((index) => Math.min(index + 1, flatList.length - 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((index) => Math.max(index - 1, 0));
          } else if (
            event.key === 'Enter' &&
            !isComposingKeyEvent(event) &&
            flatList[activeIndex]
          ) {
            event.preventDefault();
            const row = flatList[activeIndex];
            // The row's own button is disabled when it cannot start; Enter
            // does what that row offers instead: Enable, or nothing.
            if (forStation || agentRunnability(row).runnable) onChoose(row);
            else if (
              resolveNewChatAgentEnable(row) &&
              agentFixRoute(row) === 'enable'
            )
              onFix(row, 'enable');
            else if (row.unavailableFix?.code === MODEL_PROVIDER_AMBIGUOUS_CODE)
              setRefusal(resolveNewChatAgentUnavailability(row)?.description);
          }
        }}
      />
      <div className="new-chat-modal__list start-menu__list">
        {notice && (
          <div className="new-chat-modal__compat-warning" role="note">
            <WarningGlyph /> {notice}
          </div>
        )}
        {refusal && (
          <ErrorState variant="compact" mark="glyph" title={refusal} />
        )}
        {flatList.length === 0 &&
          (loading ? (
            <SkeletonList count={3} label="Loading agents" />
          ) : error ? (
            <ErrorState
              variant="compact"
              title="Couldn't load engines or models"
              description={describeReadFailure(error)}
              action={<Button onClick={onRetry}>Retry</Button>}
            />
          ) : search ? (
            <FilteredEmpty
              query={search}
              noun="Agents"
              onClear={() => onSearch('')}
            />
          ) : (
            <Empty
              variant="compact"
              label="Nothing to chat with yet"
              description={NO_AGENT_SETUP_HINT}
              action={
                <Button onClick={onSetUpConnections}>Open Customize</Button>
              }
            />
          ))}
        <AgentPickerGroups
          selectionOnly
          groups={groups}
          flatList={flatList}
          selectedIndex={activeIndex}
          selectedRef={selectedRef}
          onChoose={onChoose}
          onHover={setActiveIndex}
          modelLabelFor={modelLabelFor}
          modelUnavailableFor={modelUnavailableFor}
          onOpenModel={onOpenModel}
          interactionDisabled={interactionDisabled}
          fixDisabledFor={fixDisabledFor}
          onFix={onFix}
          newChatDefaultSlug={newChatDefaultSlug}
        />
      </div>
    </ResponsiveDialogSurface>
  );
}

/**
 * The project chip's menu: No project and every project, each with the
 * folder it runs in, and the folder this start will actually use (an
 * engine's own Working Directory outranks home for a folderless project).
 */
export function StartProjectMenu({
  anchor,
  layer,
  options,
  selectedContext,
  workspaceHint,
  folderlessHint,
  icons,
  accents,
  onChoose,
  onCreate,
  onClose,
}: {
  anchor: HTMLElement | null;
  layer: MenuLayer;
  options: NewChatModalContextOption[];
  selectedContext: string;
  workspaceHint: NewChatWorkspaceHint;
  /** Where a project with no folder runs with the chosen Agent. */
  folderlessHint: NewChatWorkspaceHint;
  /** The sidebar's project icons (`useProjectIcons`), from the caller. */
  icons: ReadonlyMap<string, string>;
  /** The sidebar's project colours (`useProjectAccents`), from the caller. */
  accents: ReadonlyMap<string, string>;
  onChoose: (context: string) => void;
  onCreate?: () => void;
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLElement | null>(anchor);
  const [search, setSearch] = useState('');
  const query = search.toLowerCase();
  const filtered = query
    ? options.filter((option) => option.label.toLowerCase().includes(query))
    : options;
  return (
    <ResponsiveDialogSurface
      layer={layer}
      ariaLabel="Choose project"
      onClose={onClose}
      historyMode="entry"
      anchorRef={anchorRef}
      returnFocusTarget={anchor}
      initialFocusPolicy="desktop"
      overlayClassName="composer-popover-overlay composer-popover-overlay--start start-menu__overlay"
      panelClassName="composer-popover-panel start-menu__panel"
    >
      <ResponsiveDialogHeader
        title="Project"
        closeLabel="Close project list"
        onClose={onClose}
      />
      {'path' in workspaceHint ? (
        // One line: the folder's parent gives way, its leaf stays readable.
        <p className="start-menu__hint start-menu__hint--path">
          <span className="start-menu__hint-lead">Runs in</span>
          {workspaceHint.kind === 'project' && workspaceHint.repository ? (
            <span
              title={[workspaceHint.repositoryRemote, workspaceHint.path]
                .filter(Boolean)
                .join(' · ')}
            >
              {workspaceHint.repository}
            </span>
          ) : (
            <CwdBreadcrumb path={workspaceHint.path} />
          )}
          {workspaceHint.kind === 'unverified' && (
            <span className="start-menu__hint-lead">(not checked yet)</span>
          )}
        </p>
      ) : (
        <p className="start-menu__hint">{workspaceHintText(workspaceHint)}</p>
      )}
      <div className="start-menu__list">
        <ContextPickerOptions
          folderlessHint={folderlessHint}
          renderMark={(option) =>
            option.value === GLOBAL_CONTEXT ? undefined : (
              <span className="start-menu__mark">
                <ProjectIcon
                  project={{
                    name: option.label,
                    icon: icons.get(option.value),
                  }}
                  size={24}
                  accent={accents.get(option.value)}
                />
              </span>
            )
          }
          contextSearch={search}
          onContextSearchChange={setSearch}
          autoFocusFilter={false}
          onEscape={onClose}
          filteredContextOptions={filtered}
          selectedContext={selectedContext}
          onSelectContext={onChoose}
        />
      </div>
      {onCreate && (
        <ResponsiveSurfaceActions className="start-menu__actions">
          <Button onClick={onCreate}>
            <PlusGlyph /> Create project
          </Button>
        </ResponsiveSurfaceActions>
      )}
    </ResponsiveDialogSurface>
  );
}

function stationBadge(
  station: ExecutionStation,
  now: number,
  updatedAt: number,
  checking: boolean,
) {
  if (station.kind !== 'paired') return;
  const status = peerHealth(station.readiness, now, updatedAt);
  return checking && status === 'unchecked'
    ? { label: 'Checking…', tone: 'active' as const }
    : stationHealthBadges[status];
}

export function StartStationMenu({
  anchor,
  layer,
  stations,
  selectedId,
  stationsUnavailable,
  onManageFleet,
  checkingPeers = false,
  peerListUpdatedAt = 0,
  onRetry,
  onChoose,
  onClose,
}: {
  anchor: HTMLElement | null;
  layer: MenuLayer;
  stations: ExecutionStation[];
  selectedId: string;
  stationsUnavailable: boolean;
  onManageFleet?: () => void;
  checkingPeers?: boolean;
  peerListUpdatedAt?: number;
  onRetry?: () => void;
  onChoose: (station: ExecutionStation) => void;
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLElement | null>(anchor);
  const fleet = useSurfaceVisibilityFlags().has(STATION_FLEET_PREVIEW);
  const now = useCoarseNow(undefined, {
    intervalMs: STATION_READINESS_WATCH_MS,
  });
  return (
    <ResponsiveDialogSurface
      layer={layer}
      ariaLabel="Where this work runs"
      onClose={onClose}
      historyMode="entry"
      anchorRef={anchorRef}
      returnFocusTarget={anchor}
      initialFocusPolicy="desktop"
      overlayClassName="composer-popover-overlay composer-popover-overlay--start start-menu__overlay"
      panelClassName="composer-popover-panel start-menu__panel"
    >
      <ResponsiveDialogHeader
        title="Where this work runs"
        closeLabel="Close Station list"
        onClose={onClose}
      />
      <div className="start-menu__list station-choices">
        {stations.map((station) => {
          const selected = station.id === selectedId;
          const badge = stationBadge(
            station,
            now,
            peerListUpdatedAt,
            checkingPeers,
          );
          // The chip already names the state. Keep just the explanation below it.
          const refusal = peerRefusal(station.readiness);
          const note = station.sshDisconnected
            ? 'Disconnected · reconnects when used'
            : refusal?.split(' · ').at(-1);
          const reasonId =
            note && note !== badge?.label
              ? `start-station-${station.id}-unavailable`
              : undefined;
          return (
            <button
              type="button"
              key={station.id}
              className="new-chat-modal__dropdown-item station-choice"
              aria-current={selected ? 'true' : undefined}
              aria-describedby={reasonId}
              disabled={Boolean(refusal) && !selected}
              onClick={() => onChoose(station)}
            >
              <span className="start-menu__mark">
                {selected ? <CheckGlyph /> : <MonitorGlyph />}
              </span>
              <span className="station-choice__summary">
                <bdi className="station-choice__name">{station.name}</bdi>
                {badge ? (
                  <StatusChipFrame tone={badge.tone}>
                    {badge.label}
                  </StatusChipFrame>
                ) : (
                  <span className="station-choice__note">
                    {station.kind === 'ssh'
                      ? 'SSH'
                      : station.name !== 'This Station' && 'This Station'}
                  </span>
                )}
              </span>
              {reasonId && (
                <span
                  className="station-choice__note station-choice__explanation"
                  id={reasonId}
                >
                  {note}
                </span>
              )}
            </button>
          );
        })}
        {stationsUnavailable && (
          <ErrorState
            variant="compact"
            title="Couldn’t list other Stations"
            description="Check this device’s access and the host Station’s version."
            action={
              onRetry ? <Button onClick={onRetry}>Retry</Button> : undefined
            }
          />
        )}
      </div>
      {fleet && onManageFleet && (
        <ResponsiveSurfaceActions className="start-menu__actions">
          <Button onClick={onManageFleet}>
            <BranchGlyph /> Manage fleet
          </Button>
        </ResponsiveSurfaceActions>
      )}
    </ResponsiveDialogSurface>
  );
}

/**
 * The Model picker for one Agent, with its runtime options (reasoning effort
 * and the rest). Runtime options apply to this start only; the Model is
 * remembered (see `useStartSelection`).
 */
export function StartModelPicker({
  anchor,
  layer,
  models,
  loading,
  modelConnections,
  choice,
  defaultModel,
  onSelect,
  onReset,
  onRuntimeOptionChange,
  onClose,
  profile,
  onEnvironmentChange,
  projectSelected,
  footer,
  keepOpenOnSelect,
  stillAnswering,
  workDefaults,
}: {
  workDefaults?: {
    binding: string;
    onApply: (model: SelectableModel, kind: string) => void;
  };
  profile?: AgentData;
  /** Whose models may still be missing in `models`. */
  stillAnswering?: AgentModelEntry['stillAnswering'];
  onEnvironmentChange?: (environmentId: string) => void;
  /** A Project is selected: SSH Stations are not offered (see executionPlacement). */
  projectSelected?: boolean;
  anchor: HTMLElement | null;
  layer: MenuLayer;
  models: SelectableModel[];
  loading: boolean;
  modelConnections: ConnectionConfig[];
  choice?: NewChatModelChoice;
  defaultModel?: {
    id?: string | null;
    providerId?: string;
    source?: EffectiveModelSource;
  };
  onSelect: (model: SelectableModel) => void;
  onReset?: () => void;
  onRuntimeOptionChange?: (key: string, value: unknown) => void;
  onClose: () => void;
  footer?: React.ReactNode;
  keepOpenOnSelect?: (model: SelectableModel) => boolean;
}) {
  if (profile && onEnvironmentChange)
    return (
      <StationScopedModelPicker
        anchor={anchor}
        layer={layer}
        models={models}
        loading={loading}
        modelConnections={modelConnections}
        choice={choice}
        defaultModel={defaultModel}
        onSelect={onSelect}
        onReset={onReset}
        onRuntimeOptionChange={onRuntimeOptionChange}
        onClose={onClose}
        profile={profile}
        workDefaults={workDefaults}
        onEnvironmentChange={onEnvironmentChange}
        projectSelected={projectSelected}
        footer={footer}
        keepOpenOnSelect={keepOpenOnSelect}
        stillAnswering={stillAnswering}
      />
    );
  return (
    <StartModelPickerSurface
      anchor={anchor}
      layer={layer}
      models={models}
      loading={loading}
      choice={choice}
      defaultModel={defaultModel}
      onSelect={onSelect}
      onReset={onReset}
      onRuntimeOptionChange={onRuntimeOptionChange}
      onClose={onClose}
      profile={profile}
      workDefaults={workDefaults}
      footer={footer}
      keepOpenOnSelect={keepOpenOnSelect}
      stillAnswering={stillAnswering}
    />
  );
}

function StartModelPickerSurface(
  props: Omit<
    React.ComponentProps<typeof StartModelPicker>,
    'modelConnections' | 'onEnvironmentChange' | 'projectSelected'
  > & { environment?: React.ReactNode; resetLabel?: string },
) {
  const anchorRef = useRef(props.anchor);
  anchorRef.current = props.anchor;
  const slug = props.profile?.slug ?? 'start';
  const id = props.choice?.modelId ?? props.defaultModel?.id;
  const providerId = props.choice?.providerId ?? props.defaultModel?.providerId;
  const model = props.models.find(
    (candidate) =>
      candidate.id === id &&
      (!providerId || candidate.providerId === providerId) &&
      candidate.executionAgentId === props.choice?.executionAgentId,
  );
  const resetLabel =
    props.resetLabel ?? modelResetSourceLabel(props.defaultModel?.source);
  return (
    <AgentModelPicker
      layer={props.layer}
      anchorRef={anchorRef}
      entries={[
        {
          ...props.profile,
          slug,
          name: props.profile?.name ?? 'This agent',
          models: props.models,
          stillAnswering: props.stillAnswering,
        },
      ]}
      agentSlug={slug}
      modelKey={model ? modelChoiceKey(model) : undefined}
      executionAgentId={model?.executionAgentId}
      environment={props.environment}
      loading={props.loading}
      approvals={
        props.workDefaults &&
        !props.loading &&
        (!props.choice?.environmentId ||
          props.choice.environmentId === 'current') ? (
          <WorkModelDefaults
            key={props.workDefaults.binding}
            {...props.workDefaults}
            models={props.models}
            current={model}
          />
        ) : (
          props.footer
        )
      }
      runtimeOptions={props.choice?.providerOptions}
      reset={
        props.onReset && props.choice?.modelId
          ? {
              label: resetLabel ? `Use ${resetLabel}` : 'Reset model',
              onReset: () => {
                props.onReset?.();
                props.onClose();
              },
            }
          : undefined
      }
      onRuntimeOptionChange={(key, value) =>
        props.onRuntimeOptionChange?.(key, value)
      }
      onSelect={({ model }) => {
        props.onSelect(model);
        if (!props.keepOpenOnSelect?.(model)) props.onClose();
      }}
      onClose={props.onClose}
    />
  );
}

function StationScopedModelPicker(
  props: React.ComponentProps<typeof StartModelPicker> & {
    profile: AgentData;
    onEnvironmentChange: (id: string) => void;
  },
) {
  const environmentId = props.choice?.environmentId ?? 'current';
  const catalog = useStationModelCatalog(
    props.profile,
    environmentId,
    props.projectSelected,
  );
  const remote = environmentId !== 'current';
  const models = remote
    ? catalog.models
    : props.models.map((model) => ({
        ...model,
        stationName: catalog.stationName,
        environmentId: 'current',
      }));
  const environment = (
    <div>
      <label>
        On
        <select
          aria-label="Execution Station"
          className="editor-select"
          value={environmentId}
          onChange={(event) => props.onEnvironmentChange(event.target.value)}
        >
          {!catalog.stations.some(
            (station) => station.id === environmentId,
          ) && (
            <option value={environmentId}>
              Selected Station · unavailable
            </option>
          )}
          {catalog.stations.map((station) => (
            <option key={station.id} value={station.id}>
              {station.name}
            </option>
          ))}
        </select>
      </label>
      {catalog.stationsUnavailable && (
        <ErrorState
          variant="compact"
          title="Couldn’t list other Stations"
          action={
            <Button onClick={() => void catalog.retryStations()}>Retry</Button>
          }
        />
      )}
      {catalog.error && (
        <p role="status">{describeReadFailure(catalog.error)}</p>
      )}
      {catalog.unmatched && (
        <p role="status">This Agent is unavailable on {catalog.stationName}.</p>
      )}
    </div>
  );
  return (
    <StartModelPickerSurface
      {...props}
      models={models}
      stillAnswering={remote ? undefined : props.stillAnswering}
      loading={remote ? catalog.loading : props.loading}
      environment={environment}
      resetLabel={modelResetSourceLabel(
        props.defaultModel?.source,
        'Agent defaults',
      )}
    />
  );
}
