import {
  isDetectedEngineApp,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import { curatedModelIdentityByCanonicalId } from '@kontourai/station-contracts/model-inventory';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  activateShortcutScope,
  useOptionalKeyboardShortcuts,
} from '../../contexts/KeyboardShortcutsContext';
import { navigationStore } from '../../contexts/navigation-store';
import type { AgentModelEntry } from '../../hooks/useAgentModelCatalog';
import { AGENT_MODEL_LABEL } from '../../hooks/useAgentModelLabel';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import {
  updateModelPickerPreferences,
  useModelPickerPreferences,
} from '../../settings/modelPickerPreferences';
import {
  chooseModelRoute,
  groupModelsByCanonicalIdentity,
  modelChoiceKey,
  visibleModelChoices,
} from '../../settings/modelPickerSelection';
import {
  effortLabel,
  modelIdentityLabel,
  modelListLabels,
  resolvedModelLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { agentUnavailableReason } from '../agent-runnability';
import { Button } from '../Button';
import {
  BrandIcon,
  hasBundledEngineMark,
  sameEngineMark,
} from '../icons/BrandIcon';
import {
  ArrowDownGlyph,
  CheckGlyph,
  PlusGlyph,
  SearchGlyph,
  SparkleGlyph,
} from '../icons/Glyph';
import { ModelIcon } from '../icons/ModelIcon';
// The picker opens from New chat's Run settings as well as the reply chip,
// so it owns its styles rather than relying on the chip to load them.
import './AgentModelPicker.css';
import { ModelRuntimeOptionFields } from '../ModelRuntimeOptionFields';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { ModelCatalogUnavailableState } from '../session/ModelCatalogUnavailableState';
import { formatContextWindow } from '../session/SessionModelPicker';
import { StaleModelCatalogNote } from '../session/StaleModelCatalogNote';
import { Empty, SkeletonList } from '../state';
import {
  agentModelSections,
  orderAgentModelEntries,
} from './agentModelSections';
import { StillAnswering } from './StillAnswering';

const COLLECTIONS = Symbol();
const PROVIDER_BADGES: Readonly<Record<string, string>> = {
  anthropic: 'AN',
  bedrock: 'BR',
  cliproxy: 'CP',
  codex: 'CO',
  opencode: 'OC',
  'zai-coding-plan': 'ZA',
};

function providerBadge(provider: string) {
  return PROVIDER_BADGES[provider] ?? provider.slice(0, 2).toUpperCase();
}
type RailSelection = string | typeof COLLECTIONS;

export interface AgentModelChoice {
  agentSlug: string;
  model: SelectableModel;
}

function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const controls = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(selector),
  ];
  if (!controls.length) return;
  event.preventDefault();
  const index = controls.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? controls.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + controls.length) %
          controls.length;
  controls[next]?.focus();
}

function AgentPicture({ entry }: { entry: AgentModelEntry }) {
  const app = isDetectedEngineApp(entry);
  const station = isStationAgentIdentity(entry.slug);
  const engine =
    !entry.engineId || entry.engineId === 'acp'
      ? (entry.provenance?.engineId ?? entry.engineId)
      : entry.engineId;
  const picture = station ? 'station' : app ? engine : undefined;
  const explicit = entry.icon?.startsWith('brand:')
    ? entry.icon.slice(6)
    : picture;
  return (
    <span className="agent-model-picker__picture" aria-hidden="true">
      <BrandIcon
        icon={entry.icon}
        iconUrl={entry.iconUrl}
        allowSafeImageIcon
        name={entry.name}
        engineId={picture}
        identiconSeed={entry.slug}
        size={32}
      />
      {!app &&
        engine &&
        hasBundledEngineMark(engine) &&
        !sameEngineMark(explicit, engine) && (
          <BrandIcon
            className="agent-model-picker__engine-mark"
            name={entry.engineDisplayName ?? engine}
            engineId={engine}
            size={18}
          />
        )}
    </span>
  );
}

export function AgentModelPicker({
  entries,
  agentSlug,
  layer = 'popover',
  environment,
  defaultAgentSlug,
  modelKey,
  executionAgentId,
  runtimeOptions,
  anchorRef,
  returnFocusTarget,
  composerTextareaRef,
  initialFocus,
  loading,
  stale,
  defaultForNewChats,
  engineNote,
  reset,
  approvals,
  engineModes,
  autopilot,
  confirmation,
  onClose,
  onSelect,
  onRuntimeOptionChange,
}: {
  entries: readonly AgentModelEntry[];
  agentSlug: string;
  layer?: 'dialog' | 'popover';
  environment?: ReactNode;
  defaultAgentSlug?: string;
  modelKey?: string;
  executionAgentId?: string;
  runtimeOptions?: Record<string, unknown>;
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  composerTextareaRef?: RefObject<HTMLTextAreaElement | null>;
  initialFocus?: 'search' | 'approvals';
  loading?: boolean;
  stale?: boolean;
  defaultForNewChats?: string;
  /**
   * The engine running this chat's Session, above the models: `engine` is
   * "Current engine: …" (or "Previous engine: …" once the next turn moves),
   * `connection` the route it runs through, and `move` where the Agent now
   * points ("Agent default: …", "Next turn on …"), on its own line.
   */
  engineNote?: { engine?: string; connection?: string; move?: string };
  reset?: { label: string; onReset: () => void; disabledReason?: string };
  approvals?: ReactNode;
  engineModes?: ReactNode;
  autopilot?: ReactNode;
  confirmation?: ReactNode;
  onClose: () => void;
  onSelect: (choice: AgentModelChoice, options: { keepOpen: boolean }) => void;
  onRuntimeOptionChange: (
    key: string,
    value: string | number | boolean | null | undefined,
  ) => void;
}) {
  const [viewedSlug, setViewedSlug] = useState(agentSlug);
  const [collections, setCollections] = useState(false);
  const rail = collections ? COLLECTIONS : viewedSlug;
  const [railFocus, setRailFocus] = useState<RailSelection>(agentSlug);
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [showAgents, setShowAgents] = useState(false);
  const agentListRef = useRef<HTMLElement>(null);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const optionId = useId();
  const optionsDrawerId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [layout, setLayout] = useState<'wide' | 'short' | 'tall' | 'keep-pair'>(
    'wide',
  );
  const compact = layout !== 'wide';
  // A phone-width or touch picker keeps 44px targets even in its wider
  // layout (560-768px), as the rest of the composer does there.
  const mobile = useIsMobile();
  // A phone keyboard can resize the sheet after touch down but before the
  // browser targets the click. Hold its viewport until that tap completes.
  const viewport = useMobileVisualViewport();
  const [pressedViewport, setPressedViewport] =
    useState<typeof viewport.style>();
  const releaseFrame = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (releaseFrame.current !== undefined)
        cancelAnimationFrame(releaseFrame.current);
    },
    [],
  );
  const releaseViewport = () => {
    if (!pressedViewport) return;
    releaseFrame.current = requestAnimationFrame(() =>
      setPressedViewport(undefined),
    );
  };
  const coarsePointer = useCoarsePointer();
  const touchTargets = mobile || coarsePointer;
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === 'undefined') return;
    const measure = (width: number, height: number) => {
      const searching = document.activeElement === searchRef.current;
      setLayout((previous) => {
        if (width >= 560) return 'wide';
        if (height >= 480) return 'tall';
        // A keyboard resize can arrive between touch down and the click.
        // Keep a visible pair in place until search takes the space.
        if (!searching && (previous === 'tall' || previous === 'keep-pair'))
          return 'keep-pair';
        return 'short';
      });
    };
    // The first observer delivery is too late for the sheet's first paint.
    if (panel.clientWidth > 0) measure(panel.clientWidth, panel.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  const approvalFocusRef = useRef<HTMLButtonElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const preferences = useModelPickerPreferences();
  const registry = useOptionalKeyboardShortcuts();
  const agents = orderAgentModelEntries(entries, defaultAgentSlug);
  const selectedAgent = entries.find((entry) => entry.slug === agentSlug);
  const selectedModel = selectedAgent?.models.find(
    (model) =>
      modelChoiceKey(model) === modelKey &&
      model.executionAgentId === executionAgentId,
  );
  const capabilities = selectedModel?.capabilities;
  const effortOptions =
    capabilities?.supportsEffort === true
      ? (capabilities.supportedEffortLevels ?? [])
      : [];
  const rawEffort = runtimeOptions?.effort ?? runtimeOptions?.reasoningEffort;
  const activeEffort =
    typeof rawEffort === 'string' && effortOptions.includes(rawEffort)
      ? capabilities?.effortLabels?.[rawEffort] &&
        capabilities.effortLabels[rawEffort].length <= 24
        ? capabilities.effortLabels[rawEffort]
        : effortLabel(rawEffort)
      : undefined;
  const effortPillLabel =
    effortOptions.length > 0
      ? `Effort · ${activeEffort ?? 'Default'}`
      : 'Run options';
  const hasExpandableOptions = !!(
    engineModes ||
    reset ||
    defaultForNewChats ||
    capabilities
  );
  const hasOptions = !!(hasExpandableOptions || autopilot);
  const profile = entries.find((entry) => entry.slug === viewedSlug);
  const viewed = collections ? undefined : profile;
  // Leave room for search and models when the keyboard shortens the sheet.
  const paired =
    (layout === 'tall' || layout === 'keep-pair') && agents.length === 2;
  const choosingAgent = compact && !paired && (showAgents || !profile);
  const collapsed = compact && !paired && !choosingAgent;
  const viewedReason = viewed && agentUnavailableReason(viewed);
  const candidates = !profile
    ? []
    : collections && !isDetectedEngineApp(profile)
      ? entries.flatMap((entry) => entry.models)
      : profile.models;
  const hiddenCount = candidates.filter((model) =>
    preferences.hidden.includes(modelChoiceKey(model)),
  ).length;
  const filters = showHidden ? { ...preferences, hidden: [] } : preferences;
  const visible = visibleModelChoices(candidates, filters, query);
  const elsewhere =
    query.trim() &&
    !loading &&
    !stale &&
    !visible.length &&
    profile &&
    isDetectedEngineApp(profile)
      ? agents.find(
          (entry) =>
            entry.slug !== profile.slug &&
            isDetectedEngineApp(entry) &&
            entry.available !== false &&
            visibleModelChoices(entry.models, filters, query).some(
              (model) => model.available !== false,
            ),
        )
      : undefined;
  const owners = new Map(
    entries.flatMap((entry) =>
      entry.models.map((model) => [model, entry.slug] as const),
    ),
  );
  const favorites = new Set(preferences.favorites);
  const recents = new Set(preferences.recents);
  const favoriteRows = visible.filter((model) =>
    favorites.has(modelChoiceKey(model)),
  );
  const recentRows = visible.filter(
    (model) =>
      !favorites.has(modelChoiceKey(model)) &&
      recents.has(modelChoiceKey(model)),
  );
  const browsingCollections = rail === COLLECTIONS && !query.trim();
  // Whether a model is missing is only known once everybody has answered.
  const waiting =
    browsingCollections || loading ? [] : (profile?.stillAnswering ?? []);
  const sections = viewed ? agentModelSections(viewed) : [];
  const groupAcrossAgents = (models: SelectableModel[]) =>
    groupModelsByCanonicalIdentity(models, curatedModelIdentityByCanonicalId);
  const favoriteGroups = browsingCollections
    ? groupAcrossAgents(favoriteRows)
    : [];
  const recentGroups = browsingCollections ? groupAcrossAgents(recentRows) : [];
  const searchGroups =
    !browsingCollections && !viewed ? groupAcrossAgents(visible) : [];
  const rowsInSection = (section: (typeof sections)[number]) =>
    visible.filter((model) => section.models.includes(model));
  const selectable = choosingAgent
    ? []
    : viewed
      ? sections.flatMap(rowsInSection)
      : [...favoriteGroups, ...recentGroups, ...searchGroups].flatMap(
          (group) => (group.kind === 'route' ? [group.model] : group.routes),
        );
  const choose = (model: SelectableModel, keepOpen: boolean) => {
    const owner = owners.get(model);
    if (owner !== undefined)
      chooseModelRoute(model, (route) =>
        onSelect({ agentSlug: owner, model: route }, { keepOpen }),
      );
  };
  const shortcuts = useRef({ selectable, choose });
  shortcuts.current = { selectable, choose };
  useLayoutEffect(() => {
    if (!registry) return;
    const release = activateShortcutScope('scope:station/agent-model');
    const unregister = Array.from({ length: 9 }, (_, index) =>
      registry.register({
        id: `agentModel.row${index + 1}`,
        key: String(index + 1),
        modifiers: ['cmd'],
        description: `Select model ${index + 1}`,
        priority: 100,
        when: 'scope:station/agent-model',
        handler: () => {
          const model = shortcuts.current.selectable[index];
          if (model) shortcuts.current.choose(model, false);
        },
      }),
    );
    return () => {
      unregister.forEach((remove) => remove());
      release();
    };
  }, [registry]);
  // A modal dialog silences app shortcuts, so while the picker is modal its
  // own panel takes the number keys it registered above; the registry still
  // lists them and handles them while the picker is a non-modal popover.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const mac = registry?.isMac ?? /Mac/i.test(navigator.platform);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (panel.getAttribute('aria-modal') !== 'true') return;
      if (!/^[1-9]$/.test(event.key) || event.altKey || event.shiftKey) return;
      if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey) return;
      const model = shortcuts.current.selectable[Number(event.key) - 1];
      if (!model) return;
      event.preventDefault();
      event.stopPropagation();
      shortcuts.current.choose(model, false);
    };
    panel.addEventListener('keydown', onKeyDown);
    return () => panel.removeEventListener('keydown', onKeyDown);
  }, [registry]);
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  useLayoutEffect(() => {
    if (choosingAgent || !compact) {
      agentListRef.current
        ?.querySelector(
          rail === COLLECTIONS
            ? '[aria-label="Favorites"]'
            : '[aria-pressed="true"]',
        )
        ?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [choosingAgent, compact, rail]);

  const nameOf = modelListLabels(candidates);
  function renderRow(model: SelectableModel) {
    const owner = owners.get(model);
    const option = nameOf(model);
    // Keep the alias and its recommendation distinct from the concrete row.
    const resolved = model.resolvedModel
      ? resolvedModelLabel(
          model,
          entries.find((entry) => entry.slug === owner)?.models ?? [],
        )
      : undefined;
    const name =
      resolved && resolved !== option ? `${resolved} · ${option}` : option;
    const key = modelChoiceKey(model);
    const selected = model === selectedModel;
    const badge = model.catalogRoute?.providerId ?? model.providerId;
    return (
      <div
        className="agent-model-picker__row"
        key={JSON.stringify([owner, model.executionAgentId, key])}
      >
        <Button
          ref={selected ? selectedRef : undefined}
          variant="ghost"
          aria-current={selected}
          aria-label={[
            name,
            rail === COLLECTIONS
              ? entries.find((entry) => entry.slug === owner)?.name
              : undefined,
            model.unavailableReason,
          ]
            .filter(Boolean)
            .join(' ')}
          data-model-row=""
          disabled={model.available === false}
          onClick={() => choose(model, true)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            choose(model, false);
          }}
        >
          <ModelIcon model={model} size={20} fallback={<SparkleGlyph />} />
          {badge && !viewed && (
            <small
              className="agent-model-picker__route-mark"
              aria-hidden="true"
              title={badge}
            >
              {providerBadge(badge)}
            </small>
          )}
          <span>{name}</span>
          {rail === COLLECTIONS && (
            <small className="agent-model-picker__owner-label">
              {entries.find((entry) => entry.slug === owner)?.name}
            </small>
          )}
          {model.unavailableReason && <small>{model.unavailableReason}</small>}
          {selected && (
            <CheckGlyph
              className="agent-model-picker__check"
              aria-hidden="true"
            />
          )}
        </Button>
        <Button
          variant="ghost"
          aria-label={
            favorites.has(key)
              ? `Remove ${name} from favorites`
              : `Add ${name} to favorites`
          }
          aria-pressed={favorites.has(key)}
          onClick={() =>
            updateModelPickerPreferences((current) => ({
              ...current,
              favorites: favorites.has(key)
                ? current.favorites.filter((item) => item !== key)
                : [...current.favorites, key],
            }))
          }
        >
          {favorites.has(key) ? '★' : '☆'}
        </Button>
      </div>
    );
  }

  function renderAcrossAgents(groups: ReturnType<typeof groupAcrossAgents>) {
    return groups.map((section) =>
      section.kind === 'route' ? (
        renderRow(section.model)
      ) : (
        <section key={section.canonicalId} aria-label={section.displayName}>
          <strong>{section.displayName}</strong>
          {section.routes.map(renderRow)}
        </section>
      ),
    );
  }

  const goToSetup = (path: string) => {
    onClose();
    navigationStore.navigate(path);
  };
  const pickRail = (next: RailSelection) => {
    setShowAgents(false);
    setCollections(next === COLLECTIONS);
    if (next !== COLLECTIONS) setViewedSlug(next);
    setRailFocus(next);
    setQuery('');
    setShowHidden(false);
  };
  const optionFields = (section: 'options' | 'speed') => (
    <ModelRuntimeOptionFields
      idPrefix={optionId}
      className="agent-model-picker__option"
      capabilities={capabilities}
      runtimeOptions={runtimeOptions ?? {}}
      disabled={selectedModel?.available === false || !!confirmation}
      effortPresentation="choices"
      showDefaultEffort
      agentEngineScoped
      section={section}
      onRuntimeOptionChange={onRuntimeOptionChange}
    />
  );
  return (
    <ResponsiveDialogSurface
      layer={layer}
      panelRef={panelRef}
      overlayStyle={pressedViewport}
      panelAttributes={{
        'data-agent-model-picker': '',
        'data-compact': compact ? '' : undefined,
        'data-touch-targets': touchTargets ? '' : undefined,
      }}
      ariaLabel={AGENT_MODEL_LABEL}
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget ?? anchorRef.current}
      composerTextareaRef={composerTextareaRef}
      preserveComposerFocus={
        !!composerTextareaRef && initialFocus !== 'approvals'
      }
      initialFocusRef={
        initialFocus === 'approvals' ? approvalFocusRef : searchRef
      }
      initialFocusPolicy={initialFocus === 'approvals' ? 'always' : 'desktop'}
      panelClassName="composer-popover-panel agent-model-picker"
      overlayClassName="composer-popover-overlay composer-popover-overlay--start"
      sheetGesture
      onClose={onClose}
    >
      <header className="agent-model-picker__header">
        <strong>{AGENT_MODEL_LABEL}</strong>
        <Button
          variant="ghost"
          className="agent-model-picker__compact-done"
          onClick={onClose}
        >
          Done
        </Button>
      </header>
      {environment && (
        <div className="agent-model-picker__environment">{environment}</div>
      )}
      <div className="agent-model-picker__body" data-options={hasOptions}>
        <nav
          ref={agentListRef}
          onPointerDownCapture={(event) => {
            if (!compact || event.pointerType !== 'touch' || !event.isPrimary)
              return;
            if (releaseFrame.current !== undefined)
              cancelAnimationFrame(releaseFrame.current);
            setPressedViewport(viewport.style);
          }}
          onPointerUpCapture={releaseViewport}
          onPointerCancelCapture={() => setPressedViewport(undefined)}
          onClickCapture={() => setPressedViewport(undefined)}
          data-collapsed={collapsed || undefined}
          data-paired={paired || undefined}
          aria-label="Agents"
          className="agent-model-picker__rail"
          onKeyDown={(event) => moveFocus(event, '[data-rail]')}
        >
          <Button
            variant="ghost"
            data-rail=""
            tabIndex={railFocus === COLLECTIONS ? 0 : -1}
            aria-pressed={rail === COLLECTIONS}
            aria-label="Favorites"
            onFocus={() => setRailFocus(COLLECTIONS)}
            onClick={() => pickRail(COLLECTIONS)}
          >
            <span
              className="agent-model-picker__rail-symbol"
              aria-hidden="true"
            >
              ★
            </span>
            <span className="agent-model-picker__rail-label">Favorites</span>
          </Button>
          {(collapsed && profile ? [profile] : agents).map((entry, index) => {
            const previous = agents[index - 1];
            const divider =
              !paired &&
              previous &&
              isDetectedEngineApp(previous) !== isDetectedEngineApp(entry);
            const canExpand = collapsed && !collections;
            return (
              <div key={entry.slug}>
                {divider && <hr />}
                <Button
                  variant="ghost"
                  data-rail=""
                  tabIndex={railFocus === entry.slug ? 0 : -1}
                  aria-pressed={rail === entry.slug}
                  aria-current={entry.slug === agentSlug}
                  aria-label={entry.name}
                  aria-description={
                    isDetectedEngineApp(entry)
                      ? undefined
                      : entry.engineDisplayName
                  }
                  aria-expanded={
                    compact &&
                    !paired &&
                    entry.slug === viewedSlug &&
                    !collections
                      ? choosingAgent
                      : undefined
                  }
                  data-unavailable={entry.available === false || undefined}
                  onFocus={() => setRailFocus(entry.slug)}
                  onClick={() => {
                    if (canExpand) {
                      setShowAgents(true);
                      setOptionsExpanded(false);
                    } else pickRail(entry.slug);
                  }}
                >
                  <AgentPicture entry={entry} />
                  <span className="agent-model-picker__rail-label">
                    {entry.name}
                  </span>
                  {entry.slug === agentSlug && (
                    <CheckGlyph
                      className="agent-model-picker__check"
                      aria-hidden="true"
                    />
                  )}
                  {canExpand && <ArrowDownGlyph aria-hidden="true" />}
                </Button>
              </div>
            );
          })}
          {!collapsed && (
            <details>
              <summary>
                <span className="agent-model-picker__rail-symbol">
                  <PlusGlyph aria-hidden="true" />
                </span>
                Add an agent or engine
              </summary>
              <Button
                variant="ghost"
                onClick={() => goToSetup('/customize/engines')}
              >
                Set up an engine
              </Button>
              <Button variant="ghost" onClick={() => goToSetup('/agents/new')}>
                New agent
              </Button>
            </details>
          )}
        </nav>
        <section
          hidden={choosingAgent}
          aria-label="Models"
          className="agent-model-picker__models"
          onKeyDown={(event) => {
            if (event.target === searchRef.current && event.key !== 'ArrowDown')
              return;
            moveFocus(event, '[data-model-row]:not(:disabled)');
          }}
        >
          {profile?.slug === agentSlug &&
            engineNote &&
            (engineNote.engine || engineNote.connection || engineNote.move) && (
              <p
                className={
                  engineNote.move || engineNote.connection
                    ? 'agent-model-picker__engine-note'
                    : 'agent-model-picker__engine-note sr-only'
                }
              >
                {engineNote.engine && (
                  <span
                    className={
                      engineNote.move
                        ? 'agent-model-picker__engine'
                        : 'agent-model-picker__engine sr-only'
                    }
                  >
                    {engineNote.engine}
                  </span>
                )}
                {engineNote.connection && <span>{engineNote.connection}</span>}
                {engineNote.move && (
                  <span className="agent-model-picker__engine-move">
                    {engineNote.move}
                  </span>
                )}
              </p>
            )}
          <div className="agent-model-picker__search-field">
            <SearchGlyph
              className="agent-model-picker__search-icon"
              aria-hidden="true"
            />
            <input
              type="search"
              ref={searchRef}
              className="agent-model-picker__search editor-input"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onFocus={() =>
                setLayout((current) =>
                  current === 'keep-pair' ? 'short' : current,
                )
              }
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {candidates.length > 0 && (
            // #6247: the retained catalog's notice hides until the models
            // it holds change, as in the session picker.
            <StaleModelCatalogNote
              stale={stale === true}
              catalog="agent-models"
              modelKeys={entries.flatMap((entry) =>
                entry.models.map(
                  (model) => `${entry.slug}:${modelChoiceKey(model)}`,
                ),
              )}
            />
          )}
          {viewed?.available === false && (
            <div>
              {viewedReason && <p>{viewedReason}</p>}
              {viewed.unavailableFix &&
                viewed.unavailableFix.kind !== 'none' &&
                viewed.unavailableFix.kind !== 'policy' && (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      goToSetup(
                        viewed.unavailableFix?.kind === 'model-connection'
                          ? '/customize/providers'
                          : viewed.unavailableFix?.kind ===
                              'agent-configuration'
                            ? '/agents'
                            : '/customize/engines',
                      )
                    }
                  >
                    Review setup
                  </Button>
                )}
            </div>
          )}
          {loading && !candidates.length ? (
            <SkeletonList count={3} label="Loading models" />
          ) : stale && !candidates.length ? (
            <ModelCatalogUnavailableState stale />
          ) : browsingCollections ? (
            <>
              {favoriteRows.length ? (
                renderAcrossAgents(favoriteGroups)
              ) : (
                <Empty variant="compact" label="Favorite models appear here" />
              )}
              <strong>Recent models</strong>
              {recentRows.length ? (
                renderAcrossAgents(recentGroups)
              ) : (
                <Empty
                  variant="compact"
                  label="Recently used models appear here"
                />
              )}
            </>
          ) : visible.length === 0 &&
            waiting.length > 0 &&
            !elsewhere ? null : visible.length === 0 ? (
            <Empty
              variant="compact"
              label={
                !query.trim()
                  ? 'No models available'
                  : profile && isDetectedEngineApp(profile)
                    ? `No model called “${query.trim()}” in ${profile.name}.`
                    : 'No matching models'
              }
              className={
                elsewhere ? 'agent-model-picker__elsewhere' : undefined
              }
              description={query.trim() ? undefined : viewedReason}
              action={
                elsewhere ? (
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => {
                      setViewedSlug(elsewhere.slug);
                      setRailFocus(elsewhere.slug);
                      setCollections(false);
                      searchRef.current?.focus();
                    }}
                  >
                    Found in {elsewhere.name}
                  </Button>
                ) : query.trim() ? undefined : (
                  <Button
                    variant="ghost"
                    onClick={() => goToSetup('/customize/engines')}
                  >
                    Engines
                  </Button>
                )
              }
            />
          ) : viewed ? (
            sections.map((section) => {
              const rows = rowsInSection(section);
              return rows.length ? (
                <section
                  key={section.key}
                  aria-label={section.label || undefined}
                >
                  {sections.length > 1 && <strong>{section.label}</strong>}
                  {rows.map(renderRow)}
                </section>
              ) : null;
            })
          ) : (
            renderAcrossAgents(searchGroups)
          )}
          {waiting.length > 0 && <StillAnswering sources={waiting} />}
          {hiddenCount > 0 && (
            <Button
              variant="ghost"
              onClick={() => setShowHidden((current) => !current)}
            >
              {showHidden ? 'Hide hidden models' : `Show ${hiddenCount} hidden`}
            </Button>
          )}
        </section>
        {hasOptions && !choosingAgent && (!compact || optionsExpanded) && (
          <aside
            id={optionsDrawerId}
            className="agent-model-picker__options"
            aria-label="Model options"
          >
            {defaultForNewChats && (
              <small
                className="agent-model-picker__meta-note"
                aria-hidden={viewed?.slug !== agentSlug || undefined}
              >
                Default for new chats ·{' '}
                {modelIdentityLabel(defaultForNewChats, selectedAgent?.models)}
              </small>
            )}
            {optionFields('options')}
            {compact && optionFields('speed')}
            {capabilities?.contextWindow && (
              <p className="agent-model-picker__meta-note">
                Context window ·{' '}
                {formatContextWindow(capabilities.contextWindow)}
              </p>
            )}
            {engineModes}
            {!compact && autopilot && (
              <div className="agent-model-picker__autopilot-slot">
                {autopilot}
              </div>
            )}
            {reset && (
              <>
                <Button
                  variant="ghost"
                  disabled={Boolean(reset.disabledReason)}
                  onClick={reset.onReset}
                >
                  {reset.label}
                </Button>
                {reset.disabledReason && <p>{reset.disabledReason}</p>}
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="agent-model-picker__footer">
        {confirmation ?? (
          <>
            {compact && hasExpandableOptions && (
              <button
                type="button"
                className="agent-model-picker__summary-toggle"
                aria-expanded={optionsExpanded}
                aria-controls={optionsDrawerId}
                onClick={() => {
                  setShowAgents(false);
                  setOptionsExpanded((open) => !open);
                }}
              >
                <span>{effortPillLabel}</span>
                <ArrowDownGlyph
                  className="agent-model-picker__summary-caret"
                  aria-hidden="true"
                />
              </button>
            )}
            {!compact && (
              <div className="agent-model-picker__footer-speed">
                {optionFields('speed')}
              </div>
            )}
            {compact && autopilot && (
              <div className="agent-model-picker__footer-autopilot">
                {autopilot}
              </div>
            )}
            <div
              className="agent-model-picker__footer-approvals"
              ref={(node) => {
                approvalFocusRef.current =
                  node?.querySelector('button') ?? null;
              }}
            >
              {approvals}
            </div>
          </>
        )}
      </footer>
    </ResponsiveDialogSurface>
  );
}
