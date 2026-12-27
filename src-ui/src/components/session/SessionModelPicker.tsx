import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { curatedModelIdentityByCanonicalId } from '@kontourai/station-contracts/model-inventory';
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  updateModelPickerPreferences,
  useModelPickerPreferences,
} from '../../settings/modelPickerPreferences';
import {
  catalogModelCapabilities,
  chooseModelRoute,
  groupModelsByCanonicalIdentity,
  modelChoiceKey,
  visibleModelChoices,
} from '../../settings/modelPickerSelection';
import {
  type ModelProviderOption,
  modelDisplayLabel,
  modelListLabels,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { Button } from '../Button';
import {
  BrainGlyph,
  CheckGlyph,
  DashboardGlyph,
  EngineGlyph,
  glyph,
  SearchGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { ModelIcon } from '../icons/ModelIcon';
import { ModelRuntimeOptionFields } from '../ModelRuntimeOptionFields';
import { useWarningVisibility } from '../notifications/hidden-warnings';
import { Empty, FilteredEmpty, SkeletonList } from '../state';
import { ModelCatalogUnavailableState } from './ModelCatalogUnavailableState';
import { ModelPickerDialogFrame } from './ModelPickerDialogFrame';
import './SessionModelPicker.css';

const FavoriteGlyph = glyph(
  'm8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.8Z',
);

interface SessionModelPickerProps {
  footer?: ReactNode;
  models: SelectableModel[];
  /** Keep dialog keyboard/focus behavior while its resolved catalog is pending. */
  loading?: boolean;
  stale?: boolean;
  providers?: ModelProviderOption[];
  currentProviderId?: string;
  currentExecutionAgentId?: string;
  stationControl?: ReactNode;
  bindingLabel?: string;
  catalogNotice?: string;
  currentModel?: string;
  defaultModel?: string;
  defaultSourceLabel?: string;
  runtimeOptions?: Record<string, unknown>;
  onSelect: (model: SelectableModel) => void;
  onReset?: () => void;
  /**
   * Why the reset is refused right now. Set, the reset button is disabled
   * and states the reason the same way an unavailable model row does.
   */
  resetDisabledReason?: string;
  onRuntimeOptionChange?: (
    key: string,
    value: string | number | boolean | null | undefined,
  ) => void;
  onClose: () => void;
  /** See `ModelPickerDialogFrame`'s `returnFocusTarget`. */
  returnFocusTarget?: HTMLElement | null;
  /** See `ModelPickerDialogFrame`'s `hostTitleId`. */
  hostTitleId?: string;
  connectionLabel?: string;
}

function moveModelFocus(
  event: KeyboardEvent<HTMLButtonElement>,
  direction: -1 | 1 | 'first' | 'last',
  search: HTMLInputElement | null,
) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    return;
  }
  event.preventDefault();
  const options = Array.from(
    event.currentTarget
      .closest<HTMLElement>('[role="dialog"]')
      ?.querySelectorAll<HTMLButtonElement>(
        '.session-model-picker__model-choice:not(:disabled)',
      ) ?? [],
  );
  if (options.length === 0) return;
  const current = options.indexOf(event.currentTarget);
  if (current === 0 && event.key === 'ArrowUp') {
    search?.focus();
    return;
  }
  const next =
    direction === 'first'
      ? 0
      : direction === 'last'
        ? options.length - 1
        : (current + direction + options.length) % options.length;
  options[next]?.focus();
}

const ModelRow = memo(function ModelRow({
  model,
  name,
  active,
  favorite,
  onChoose,
  onToggleFavorite,
  onMoveFocus,
}: {
  model: SelectableModel;
  /** Its name in this list (`modelListLabels`). */
  name: string;
  active: boolean;
  favorite: boolean;
  onChoose: (model: SelectableModel) => void;
  onToggleFavorite: (model: SelectableModel) => void;
  onMoveFocus: (
    event: KeyboardEvent<HTMLButtonElement>,
    direction: -1 | 1 | 'first' | 'last',
  ) => void;
}) {
  const favoriteTarget = model.providerName
    ? `${name} (${model.providerName})`
    : name;
  return (
    <div className="session-model-picker__model-row">
      <button
        type="button"
        aria-current={active}
        disabled={model.available === false}
        className="session-model-picker__model-choice"
        onClick={() => onChoose(model)}
        onKeyDown={(event) =>
          onMoveFocus(
            event,
            event.key === 'Home'
              ? 'first'
              : event.key === 'End'
                ? 'last'
                : event.key === 'ArrowUp'
                  ? -1
                  : 1,
          )
        }
      >
        <ModelIcon model={model} />
        <span className="session-model-picker__model-name">{name}</span>
        <small>
          {[model.engineName, model.providerName, model.stationName]
            .filter(Boolean)
            .filter((value, index, values) => values.indexOf(value) === index)
            .join(' · ')}
          {model.available === false
            ? ` · ${model.unavailableReason ?? 'Unavailable'}`
            : ''}
        </small>
        {(model.capabilities?.contextWindow ||
          model.supportsVision === true ||
          model.description) && (
          <small className="session-model-picker__model-metadata">
            {[
              model.capabilities?.contextWindow
                ? `${formatContextWindow(model.capabilities.contextWindow)} context`
                : undefined,
              model.supportsVision === true ? 'Vision' : undefined,
              model.description,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
        {active && (
          <span
            className="session-model-picker__model-check"
            aria-hidden="true"
          >
            <CheckGlyph />
          </span>
        )}
      </button>
      <button
        type="button"
        className="session-model-picker__favorite"
        aria-label={`${favorite ? 'Remove' : 'Add'} ${favoriteTarget} ${favorite ? 'from' : 'to'} favorites`}
        aria-pressed={favorite}
        disabled={model.available === false}
        onClick={() => onToggleFavorite(model)}
      >
        <FavoriteGlyph />
      </button>
    </div>
  );
});

/**
 * The retained catalog's notice. Hidden, it stays hidden for this catalog
 * until the models it holds change; a confirmed refresh forgets the choice.
 */
function StaleModelCatalogNote({
  stale,
  catalog,
  catalogName,
  modelKeys,
}: {
  stale: boolean;
  catalog: string;
  catalogName?: string;
  modelKeys: readonly string[];
}) {
  const { hidden, onHide } = useWarningVisibility(
    `model-catalog:${catalog}`,
    stale
      ? {
          label: catalogName
            ? `Models for ${catalogName} could not be refreshed`
            : 'Models could not be refreshed',
          fingerprint: JSON.stringify([catalog, [...modelKeys].sort()]),
        }
      : null,
  );
  if (!stale || hidden) return null;
  return (
    <Empty
      className="session-model-picker__state"
      variant="compact"
      label="Model data could not be refreshed"
      description="Existing models, if shown, may be out of date."
      action={
        onHide && (
          <Button variant="ghost" size="sm" onClick={onHide}>
            Hide until it changes
          </Button>
        )
      }
    />
  );
}

export function formatContextWindow(tokens: number): string {
  return tokens >= 1_000_000
    ? `${tokens / 1_000_000}m`
    : `${Math.round(tokens / 1_000)}k`;
}

export function SessionModelPicker({
  footer,
  models,
  loading = false,
  stale = false,
  providers = [],
  currentProviderId,
  currentExecutionAgentId,
  bindingLabel,
  stationControl,
  catalogNotice,
  currentModel,
  defaultModel,
  defaultSourceLabel = 'default model',
  runtimeOptions = {},
  onSelect,
  onReset,
  resetDisabledReason,
  onRuntimeOptionChange,
  onClose,
  returnFocusTarget,
  hostTitleId,
  connectionLabel,
  agentEngineScoped = false,
  agentPicker,
  conversationFooter,
  favoriteCatalog = models,
}: SessionModelPickerProps & {
  agentEngineScoped?: boolean;
  agentPicker?: {
    choices?: {
      agents: readonly AgentData[];
      onSelect: (agent: AgentData) => void;
    };
    slug?: string;
    name: string;
  };
  conversationFooter?: {
    newChatDefaultModel?: string;
    onOpenEngines?: () => void;
  };
  favoriteCatalog?: readonly SelectableModel[];
}) {
  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [capabilityFilters, setCapabilityFilters] = useState<string[]>([]);
  const isMobile = useIsMobile();
  const agents = agentPicker?.choices?.agents;
  const agentCount =
    isMobile && agentEngineScoped && connectionLabel
      ? agents?.filter(
          (agent) =>
            (agent.engineDisplayName ??
              agent.connectionName ??
              engineDisplayLabel(agent.engineId ?? '')) === connectionLabel,
        ).length
      : undefined;
  const [mobileView, setMobileView] = useState<'models' | 'settings'>('models');
  const preferences = useModelPickerPreferences();
  const favoriteKeys = useMemo(
    () => new Set(preferences.favorites),
    [preferences.favorites],
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const scopedModels = useMemo(
    () =>
      agentEngineScoped
        ? models.filter(
            (model) => model.executionAgentId === currentExecutionAgentId,
          )
        : models,
    [agentEngineScoped, models, currentExecutionAgentId],
  );
  const allModelCount = agentEngineScoped
    ? scopedModels.filter(
        (model) =>
          !preferences.hidden.includes(
            modelChoiceKey(model, currentProviderId),
          ),
      ).length
    : 0;
  const scopedKeys = new Set(
    agentEngineScoped
      ? scopedModels.map((model) => modelChoiceKey(model, currentProviderId))
      : [],
  );
  const otherFavoriteCount = agentEngineScoped
    ? new Set(
        favoriteCatalog
          .filter((model) => model.executionAgentId !== currentExecutionAgentId)
          .map((model) => modelChoiceKey(model, currentProviderId))
          .filter((key) => favoriteKeys.has(key) && !scopedKeys.has(key)),
      ).size
    : 0;
  const activeModel = currentModel || defaultModel;
  const routeModels = scopedModels.filter(
    (model) =>
      model.executionAgentId === currentExecutionAgentId &&
      (!currentProviderId || model.providerId === currentProviderId),
  );
  const matchingModels = routeModels.filter(
    (model) => model.id === activeModel,
  );
  const selectedModel =
    matchingModels.length === 1 ? matchingModels[0] : undefined;
  const capabilities =
    matchingModels.length > 1
      ? undefined
      : catalogModelCapabilities(selectedModel, activeModel, routeModels);
  const hasRuntimeOptions = Boolean(
    onRuntimeOptionChange &&
      ((capabilities?.supportsEffort &&
        capabilities.supportedEffortLevels?.length) ||
        capabilities?.supportsAdaptiveThinking ||
        (capabilities?.supportsFastMode &&
          !capabilities.serviceTiers?.length) ||
        (capabilities?.serviceTiers?.length ?? 0) >
          (agentEngineScoped ? 1 : 0) ||
        capabilities?.supportsAutoMode),
  );
  const clearFilters = () => {
    setQuery('');
    setCapabilityFilters([]);
    searchRef.current?.focus();
  };
  const browseAllModels = () => {
    setProviderFilter('all');
    clearFilters();
  };
  const allModelsChoice = {
    id: 'all',
    name: agentEngineScoped ? `All ${allModelCount}` : 'All models',
    icon: <DashboardGlyph />,
    available: true,
  };
  const favoritesChoice = {
    id: 'favorites',
    name: 'Favorites',
    icon: <FavoriteGlyph />,
    available: true,
  };
  const recentChoice = {
    id: 'recents',
    name: 'Recent',
    icon: <TimeGlyph />,
    available: true,
  };
  const pickerProviders = agentEngineScoped
    ? providers.filter((provider) =>
        scopedModels.some((model) => model.providerId === provider.id),
      )
    : providers;
  const providerChoices = (
    agentEngineScoped && pickerProviders.length < 2 ? [] : pickerProviders
  ).map((provider) => {
    const model = scopedModels.find(
      (entry) =>
        entry.providerId === provider.id ||
        entry.executionAgentId === provider.id,
    );
    return {
      ...provider,
      icon: (
        <ModelIcon
          model={{
            id: provider.id,
            name: provider.name,
            providerType: model?.providerType,
          }}
          size={20}
        />
      ),
    };
  });
  const navigationChoices: (ModelProviderOption & { icon: ReactNode })[] =
    agentEngineScoped
      ? [favoritesChoice, recentChoice, allModelsChoice, ...providerChoices]
      : [
          allModelsChoice,
          favoritesChoice,
          recentChoice,
          ...(currentExecutionAgentId &&
          models.some(
            (model) => model.executionAgentId === currentExecutionAgentId,
          )
            ? [
                {
                  id: 'current-engine',
                  name: 'Current engine',
                  icon: <EngineGlyph />,
                  available: true,
                },
              ]
            : []),
          ...providerChoices,
        ];
  const filters = useMemo(
    () => [
      {
        id: 'reasoning',
        label: 'Reasoning',
        matches: (model: SelectableModel) =>
          model.capabilities?.supportsEffort === true ||
          model.capabilities?.supportsAdaptiveThinking === true,
      },
      {
        id: 'vision',
        label: 'Vision',
        matches: (model: SelectableModel) => model.supportsVision === true,
      },
      {
        id: 'tools',
        label: 'Tool calling',
        matches: (model: SelectableModel) =>
          model.toolSurface?.includes('tool-calls') === true,
      },
      {
        id: 'fast',
        label: 'Fast',
        matches: (model: SelectableModel) =>
          model.capabilities?.supportsFastMode === true ||
          model.capabilities?.serviceTiers?.some((tier) =>
            ['fast', 'priority', 'ultrafast'].includes(tier.id),
          ) === true,
      },
    ],
    [],
  );
  const availableFilters = useMemo(
    () =>
      agentEngineScoped
        ? []
        : filters.filter((filter) => models.some(filter.matches)),
    [agentEngineScoped, filters, models],
  );
  // The field shows each key at once; the list follows the deferred query, so
  // filtering and drawing a large catalog never holds the typed character
  // back. Everything describing the list reads the same deferred query.
  const searchQuery = useDeferredValue(query);
  const visibleModels = useMemo(() => {
    const choices = visibleModelChoices(
      scopedModels,
      preferences,
      searchQuery,
      providerFilter === 'current-engine' ? 'all' : providerFilter,
      currentProviderId,
    );
    return choices.filter(
      (model) =>
        (providerFilter !== 'current-engine' ||
          model.executionAgentId === currentExecutionAgentId) &&
        capabilityFilters.every((id) =>
          filters.find((filter) => filter.id === id)?.matches(model),
        ),
    );
  }, [
    scopedModels,
    preferences,
    searchQuery,
    providerFilter,
    currentProviderId,
    currentExecutionAgentId,
    capabilityFilters,
    filters,
  ]);
  const emptyFavorites =
    providerFilter === 'favorites' && visibleModels.length === 0;
  const emptyTitle = searchQuery.trim()
    ? 'Nothing matches your search.'
    : capabilityFilters.length > 0
      ? 'No models match these filters.'
      : emptyFavorites
        ? 'No favorite models yet.'
        : providerFilter === 'recents' && preferences.recents.length === 0
          ? 'No recent models yet.'
          : 'No models in this collection.';

  const selectModel = (model: SelectableModel) =>
    chooseModelRoute(model, onSelect, currentProviderId);

  const toggleFavorite = (model: SelectableModel) => {
    const key = modelChoiceKey(model, currentProviderId);
    updateModelPickerPreferences((current) => ({
      ...current,
      favorites: current.favorites.includes(key)
        ? current.favorites.filter((entry) => entry !== key)
        : [...current.favorites, key],
    }));
  };

  const modelSections = useMemo(
    () =>
      groupModelsByCanonicalIdentity(visibleModels, (canonicalId) => {
        const reviewed = curatedModelIdentityByCanonicalId(canonicalId);
        return reviewed
          ? {
              displayName: reviewed.displayName,
              verifiedAgainst: reviewed.verifiedAgainst,
            }
          : undefined;
      }),
    [visibleModels],
  );

  // Rows receive stable delegates, so a render that changes no row (a search
  // key, a filter toggle on an unchanged list) skips every row.
  const rowHandlers = useRef({ selectModel, toggleFavorite });
  rowHandlers.current = { selectModel, toggleFavorite };
  const stableRowActions = useMemo(
    () => ({
      onChoose: (model: SelectableModel) =>
        rowHandlers.current.selectModel(model),
      onToggleFavorite: (model: SelectableModel) =>
        rowHandlers.current.toggleFavorite(model),
      onMoveFocus: (
        event: KeyboardEvent<HTMLButtonElement>,
        direction: -1 | 1 | 'first' | 'last',
      ) => moveModelFocus(event, direction, searchRef.current),
    }),
    [],
  );
  const nameOf = useMemo(() => modelListLabels(models), [models]);
  const renderModelRow = (model: SelectableModel) => {
    const key = modelChoiceKey(model, currentProviderId);
    return (
      <ModelRow
        key={JSON.stringify([model.executionAgentId, key])}
        model={model}
        name={nameOf(model)}
        active={model === selectedModel}
        favorite={favoriteKeys.has(key)}
        {...stableRowActions}
      />
    );
  };

  const collections = (
    <nav
      className="session-model-picker__navigation"
      aria-label="Model collections"
    >
      {navigationChoices.map((choice) => (
        <button
          type="button"
          key={choice.id}
          aria-pressed={providerFilter === choice.id}
          disabled={!choice.available}
          title={choice.detail}
          onClick={() => {
            setProviderFilter(choice.id);
            setQuery('');
          }}
        >
          {choice.icon}
          <span>{choice.name}</span>
          {!choice.available && (
            <>
              {' '}
              <small>{choice.detail ?? 'Unavailable'}</small>
            </>
          )}
        </button>
      ))}
    </nav>
  );
  return (
    <ModelPickerDialogFrame
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      hostTitleId={hostTitleId}
    >
      {agentPicker && (
        <fieldset className="chat-model-popover__agents">
          <legend className="sr-only">Agent</legend>
          {agents?.length ? (
            agents.map((agent) => (
              <Button
                key={agent.slug}
                variant="secondary"
                aria-pressed={agent.slug === agentPicker.slug}
                onClick={() => {
                  if (agent.slug !== agentPicker.slug) {
                    agentPicker.choices?.onSelect(agent);
                  }
                }}
              >
                {agent.name}
              </Button>
            ))
          ) : (
            <span>{agentPicker.name}</span>
          )}
        </fieldset>
      )}
      {stationControl}
      {connectionLabel && (
        <p className="session-model-picker__binding">
          {isMobile && agentEngineScoped ? (
            <>
              Runs on {connectionLabel}
              {agentCount
                ? ` · ${agentCount} ${agentCount === 1 ? 'agent' : 'agents'}`
                : ''}
            </>
          ) : (
            <>Connection: {connectionLabel}</>
          )}
        </p>
      )}
      {selectedModel &&
        (selectedModel.originalId ?? selectedModel.id).includes('/') && (
          <details className="session-model-picker__binding">
            <summary>Model ID</summary>
            <code style={{ overflowWrap: 'anywhere' }}>
              {selectedModel.originalId ?? selectedModel.id}
            </code>
          </details>
        )}
      {catalogNotice && (
        <p className="session-model-picker__binding" role="alert">
          {catalogNotice}
        </p>
      )}
      {bindingLabel && (
        <p className="session-model-picker__binding">{bindingLabel}</p>
      )}
      {loading && scopedModels.length === 0 ? (
        <SkeletonList count={3} label="Loading models" />
      ) : (
        <>
          {scopedModels.length > 0 && (
            <StaleModelCatalogNote
              stale={stale}
              catalog={
                currentProviderId ?? currentExecutionAgentId ?? 'station'
              }
              catalogName={connectionLabel}
              modelKeys={scopedModels.map((model) =>
                modelChoiceKey(model, currentProviderId),
              )}
            />
          )}
          {scopedModels.length > 0 ? (
            <>
              {isMobile && hasRuntimeOptions && !agentEngineScoped && (
                <fieldset
                  className="session-model-picker__view-switch"
                  aria-label="Model picker view"
                >
                  <button
                    type="button"
                    aria-pressed={mobileView === 'models'}
                    onClick={() => setMobileView('models')}
                  >
                    Models
                  </button>
                  <button
                    type="button"
                    aria-pressed={mobileView === 'settings'}
                    onClick={() => setMobileView('settings')}
                  >
                    Settings
                  </button>
                </fieldset>
              )}
              <div
                className="session-model-picker__workspace"
                data-agent-engine={agentEngineScoped || undefined}
              >
                {(!isMobile ||
                  agentEngineScoped ||
                  mobileView === 'models' ||
                  !hasRuntimeOptions) && (
                  <>
                    {!agentEngineScoped && collections}
                    <div className="session-model-picker__catalog">
                      <div className="session-model-picker__search-field">
                        <SearchGlyph />
                        <input
                          ref={searchRef}
                          aria-label="Search models"
                          className="session-model-picker__search"
                          type="search"
                          placeholder={
                            agentEngineScoped && connectionLabel
                              ? `Search ${allModelCount} ${connectionLabel} models`
                              : 'Search all models…'
                          }
                          value={query}
                          onChange={(event) => {
                            setQuery(event.target.value);
                            setProviderFilter('all');
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowDown') {
                              const first = event.currentTarget
                                .closest('[role="dialog"]')
                                ?.querySelector<HTMLButtonElement>(
                                  '.session-model-picker__model-choice:not(:disabled)',
                                );
                              if (first) {
                                event.preventDefault();
                                first.focus();
                              }
                            }
                          }}
                        />
                      </div>
                      {agentEngineScoped && collections}
                      {availableFilters.length > 0 && (
                        <fieldset
                          className="session-model-picker__filters"
                          aria-label="Capabilities"
                        >
                          {availableFilters.map((filter) => (
                            <button
                              type="button"
                              key={filter.id}
                              aria-pressed={capabilityFilters.includes(
                                filter.id,
                              )}
                              onClick={() =>
                                setCapabilityFilters((current) =>
                                  current.includes(filter.id)
                                    ? current.filter((id) => id !== filter.id)
                                    : [...current, filter.id],
                                )
                              }
                            >
                              {filter.label}
                            </button>
                          ))}
                        </fieldset>
                      )}
                      {(!agentEngineScoped || searchQuery.trim()) && (
                        <div className="session-model-picker__results-heading">
                          <span>
                            {searchQuery.trim()
                              ? 'Search results'
                              : (navigationChoices.find(
                                  (choice) => choice.id === providerFilter,
                                )?.name ?? 'Models')}
                          </span>
                          <span role="status">
                            {visibleModels.length}{' '}
                            {visibleModels.length === 1 ? 'model' : 'models'}
                          </span>
                          {visibleModels.length > 0 &&
                            (searchQuery.trim() ||
                              capabilityFilters.length > 0) && (
                              <Button
                                variant="ghost"
                                className="session-model-picker__clear-filters"
                                onClick={clearFilters}
                              >
                                Clear filters
                              </Button>
                            )}
                        </div>
                      )}
                      <fieldset
                        className="session-model-picker__models"
                        aria-label="Models"
                      >
                        {modelSections.map((section) =>
                          section.kind === 'model' ? (
                            <fieldset
                              key={`model:${section.canonicalId}`}
                              className="session-model-picker__model-group"
                            >
                              <legend className="session-model-picker__model-group-name">
                                {section.displayName}
                              </legend>
                              {section.routes.map(renderModelRow)}
                            </fieldset>
                          ) : (
                            renderModelRow(section.model)
                          ),
                        )}
                        {visibleModels.length === 0 && (
                          <FilteredEmpty
                            query={searchQuery}
                            noun="models"
                            onClear={browseAllModels}
                            clearLabel="Browse all models"
                            variant="compact"
                            title={emptyTitle}
                            description={
                              emptyFavorites && !searchQuery.trim()
                                ? 'Star a model to find it here.'
                                : ''
                            }
                          />
                        )}
                      </fieldset>
                      {otherFavoriteCount > 0 && (
                        <p className="session-model-picker__binding">
                          {otherFavoriteCount === 1
                            ? '1 favorite runs on another engine'
                            : `${otherFavoriteCount} favorites run on other engines`}
                          {isMobile &&
                            (otherFavoriteCount === 1
                              ? '. Pick an agent that uses it.'
                              : '. Pick an agent that uses them.')}
                        </p>
                      )}
                    </div>
                  </>
                )}
                {selectedModel &&
                  (!isMobile ||
                    (agentEngineScoped
                      ? hasRuntimeOptions
                      : mobileView === 'settings' && hasRuntimeOptions)) && (
                    <aside
                      className="session-model-picker__settings"
                      aria-label="Selected model settings"
                    >
                      <div className="session-model-picker__selected-heading">
                        <ModelIcon model={selectedModel} size={28} />
                        <div>
                          <small>Current model</small>
                          <strong>{nameOf(selectedModel)}</strong>
                        </div>
                      </div>
                      {hasRuntimeOptions && onRuntimeOptionChange ? (
                        <ModelRuntimeOptionFields
                          idPrefix="session-model-picker"
                          className="session-model-picker__effort"
                          effortPresentation="choices"
                          agentEngineScoped={agentEngineScoped}
                          effortSource={
                            isMobile && agentEngineScoped
                              ? nameOf(selectedModel)
                              : undefined
                          }
                          capabilities={capabilities}
                          runtimeOptions={runtimeOptions}
                          disabled={selectedModel.available === false}
                          onRuntimeOptionChange={onRuntimeOptionChange}
                        />
                      ) : (
                        <p className="session-model-picker__settings-empty">
                          <BrainGlyph />
                          No adjustable settings reported.
                        </p>
                      )}
                    </aside>
                  )}
              </div>
            </>
          ) : catalogNotice ? null : (
            <ModelCatalogUnavailableState stale={stale} />
          )}
          {onReset && (currentModel || currentExecutionAgentId) && (
            <footer className="session-model-picker__footer">
              <Button
                variant="secondary"
                className="session-model-picker__reset"
                disabled={Boolean(resetDisabledReason)}
                onClick={onReset}
              >
                Use{' '}
                {currentExecutionAgentId
                  ? 'Agent defaults'
                  : defaultSourceLabel}
                {resetDisabledReason ? ` · ${resetDisabledReason}` : ''}
              </Button>
            </footer>
          )}
          {footer && (
            <footer className="session-model-picker__footer">{footer}</footer>
          )}
        </>
      )}
      {conversationFooter && (
        <footer className="chat-model-popover__footer">
          <span>
            {isMobile
              ? 'Applies from your next message. New chats start from your defaults in Settings.'
              : conversationFooter.newChatDefaultModel
                ? `Default for new chats · ${modelDisplayLabel(conversationFooter.newChatDefaultModel, models)}`
                : 'New chats use the Agent default'}
          </span>
          <a
            href="/customize/engines"
            onClick={(event) => {
              if (
                !conversationFooter.onOpenEngines ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              onClose();
              conversationFooter.onOpenEngines();
            }}
          >
            Engines
          </a>
        </footer>
      )}
    </ModelPickerDialogFrame>
  );
}
