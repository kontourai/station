import {
  type MutableRefObject,
  type RefObject,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useModels } from '../contexts/ModelsContext';
import {
  type ModelPickerPreferences,
  useModelPickerPreferences,
} from '../settings/modelPickerPreferences';
import {
  chooseModelRoute,
  modelChoiceKey,
  visibleModelChoices,
} from '../settings/modelPickerSelection';
import {
  modelListLabels,
  modelOptionLabel,
  type SelectableModel,
} from '../utils/modelCapabilities';
import {
  type AutocompleteKey,
  type AutocompleteKeyboardController,
  AutocompleteSelector,
  rankSearchResults,
  type SearchField,
} from './AutocompleteSelector';
import { ModelIcon } from './icons/ModelIcon';

export interface Model {
  id: string;
  name: string;
  originalId: string;
}

function normalizeModelLookupId(id: string | undefined): string {
  if (!id) return '';
  return id.trim().replace(/^(us|eu|ap|sa|ca|af|me)\./, '');
}

function findModelById(
  models: Model[],
  value: string | undefined,
): Model | null {
  if (!value) return null;
  const normalized = normalizeModelLookupId(value);
  return (
    models.find(
      (model) =>
        model.id === value ||
        model.originalId === value ||
        normalizeModelLookupId(model.id) === normalized ||
        normalizeModelLookupId(model.originalId) === normalized,
    ) ?? null
  );
}

function modelSearchFields(model: SelectableModel): SearchField[] {
  return [
    { text: modelOptionLabel(model), kind: 'name' },
    // A model's id is its name in another form; where it runs only describes it.
    ...[model.id, model.originalId].map((text) => ({
      text,
      kind: 'alias' as const,
      fuzzy: false,
    })),
    ...[model.providerName, model.engineName, model.stationName].map(
      (text) => ({ text, kind: 'description' as const }),
    ),
  ];
}

/**
 * The `/model` choices for a query, best match first. Hidden routes stay
 * hidden; with no query the saved order and recents decide.
 */
function rankedModelChoices(
  models: readonly SelectableModel[],
  preferences: ModelPickerPreferences,
  query: string,
): SelectableModel[] {
  return rankSearchResults(
    visibleModelChoices(models, preferences, ''),
    query,
    modelSearchFields,
  );
}

// Autocomplete version for chat interface
interface ModelSelectorAutocompleteProps {
  query: string;
  models: SelectableModel[];
  currentModel?: string;
  agentDefaultModel?: string | { modelId: string };
  onSelect: (model: SelectableModel) => void;
  onClose: () => void;
  maxHeight?: string;
  anchorRef?: RefObject<HTMLElement | null>;
  listboxId?: string;
  keyboardController?: MutableRefObject<AutocompleteKeyboardController | null>;
  onActiveDescendantChange?: (id: string | undefined) => void;
}

export function ModelSelectorAutocomplete({
  query,
  models,
  currentModel,
  agentDefaultModel,
  onSelect,
  onClose,
  maxHeight,
  anchorRef,
  listboxId,
  keyboardController,
  onActiveDescendantChange,
}: ModelSelectorAutocompleteProps) {
  const preferences = useModelPickerPreferences();
  const nameOf = useMemo(() => modelListLabels(models), [models]);
  const items = useMemo(
    () =>
      rankedModelChoices(models, preferences, query).map((model) => ({
        id: JSON.stringify([
          model.agentSlug,
          model.executionAgentId,
          modelChoiceKey(model),
        ]),
        title: nameOf(model),
        description: [
          model.engineName,
          model.providerName,
          model.stationName,
          model.unavailableReason,
        ]
          .filter(Boolean)
          .join(' · '),
        badge:
          model.id === currentModel
            ? 'Active'
            : model.id ===
                (typeof agentDefaultModel === 'string'
                  ? agentDefaultModel
                  : agentDefaultModel?.modelId)
              ? 'Agent default'
              : undefined,
        metadata: model,
        disabled: model.available === false,
        leading: <ModelIcon model={model} />,
      })),
    [query, models, currentModel, agentDefaultModel, preferences, nameOf],
  );

  return (
    <AutocompleteSelector
      items={items}
      onSelect={(item) => chooseModelRoute(item.metadata, onSelect)}
      onClose={onClose}
      emptyMessage="No models found"
      maxHeight={maxHeight}
      anchorRef={anchorRef}
      listboxId={listboxId}
      keyboardController={keyboardController}
      onActiveDescendantChange={onActiveDescendantChange}
      resetKey={query}
    />
  );
}

// Form input version with dropdown
interface ModelSelectorProps {
  value: string;
  onChange: (modelId: string) => void;
  placeholder?: string;
  defaultModel?: string; // Global default model to show as option
  models?: Model[];
  id?: string; // associate a <label htmlFor> with the input (a11y + testing)
  /** Refuse edits while a prerequisite selection is missing. */
  disabled?: boolean;
}

export function ModelSelector({
  value,
  onChange,
  placeholder,
  defaultModel,
  models: providedModels,
  id,
  disabled = false,
}: ModelSelectorProps) {
  const globalModels = useModels();
  const models = providedModels ?? globalModels;
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const keyboardController = useRef<AutocompleteKeyboardController | null>(
    null,
  );
  const [activeDescendant, setActiveDescendant] = useState<string>();

  const selectedModel = findModelById(models, value);
  const defaultModelInfo = findModelById(models, defaultModel);
  const nameOf = useMemo(() => modelListLabels(models), [models]);

  // Display value: show default model info if no value, otherwise show selected model
  const displayValue = value
    ? selectedModel
      ? nameOf(selectedModel)
      : value
    : defaultModelInfo
      ? `${nameOf(defaultModelInfo)} (default)`
      : placeholder || 'Select a model…';

  const filteredModels = useMemo(() => {
    let filtered = [...models];
    if (search) {
      const term = search.toLowerCase();
      filtered = models.filter(
        (m) =>
          nameOf(m).toLowerCase().includes(term) ||
          m.id.toLowerCase().includes(term),
      );
    }

    // Add default option at the top if we have a default model
    const options =
      defaultModel && defaultModelInfo
        ? [
            {
              ...defaultModelInfo,
              id: '',
              name: `${nameOf(defaultModelInfo)} (default)`,
              originalId: '',
              // A route would name it without "(default)".
              catalogRoute: undefined,
            },
          ]
        : [];

    // Sort: selected model first (if not empty), then alphabetically
    const sorted = filtered.sort((a, b) => {
      if (value && a.id === value) return -1;
      if (value && b.id === value) return 1;
      return nameOf(a).localeCompare(nameOf(b));
    });

    // Allow committing an off-catalog model id the user types (e.g. a brand-new
    // model not yet in a connection's catalog). Keeps this single picker usable
    // for both Station and External agents without a separate free-text field.
    const hasExactMatch = models.some(
      (m) => m.id === search || nameOf(m) === search,
    );
    const custom =
      search && !hasExactMatch
        ? [{ id: search, name: `Use “${search}”`, originalId: search }]
        : [];

    return [...options, ...sorted, ...custom];
  }, [models, nameOf, search, value, defaultModel, defaultModelInfo]);

  // The popup keeps its highlight on the same model while the list refreshes
  // and returns it to the first row when the search changes (`resetKey`).
  const items = useMemo(
    () =>
      filteredModels.map((model) => ({
        id: model.id || 'default',
        title: nameOf(model),
        metadata: model,
      })),
    [filteredModels, nameOf],
  );

  return (
    <div style={{ position: 'relative' }}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        value={isOpen ? search : displayValue}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (!isOpen || e.nativeEvent.isComposing) return;
          if (
            (e.key === 'ArrowDown' ||
              e.key === 'ArrowUp' ||
              e.key === 'Enter' ||
              e.key === 'Tab') &&
            !e.shiftKey &&
            keyboardController.current?.(e.key as AutocompleteKey)
          )
            e.preventDefault();
        }}
        aria-autocomplete="list"
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={isOpen ? activeDescendant : undefined}
        disabled={disabled}
        onFocus={() => {
          if (disabled) return;
          setIsOpen(true);
          setSearch('');
        }}
        onBlur={() => {
          setTimeout(() => {
            setIsOpen(false);
            setSearch('');
          }, 200);
        }}
        placeholder={placeholder || 'Select a model…'}
        className="editor-input"
        style={{ width: '100%' }}
      />
      {isOpen && (
        <AutocompleteSelector
          anchorRef={inputRef}
          listboxId={listboxId}
          keyboardController={keyboardController}
          onActiveDescendantChange={setActiveDescendant}
          resetKey={search}
          items={items}
          onSelect={(item) => {
            onChange(item.metadata.id);
            setIsOpen(false);
            setSearch('');
          }}
          onClose={() => {
            setIsOpen(false);
            setSearch('');
          }}
        />
      )}
    </div>
  );
}
