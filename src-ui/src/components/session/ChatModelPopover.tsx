import { type ReactNode, type RefObject, useState } from 'react';
import { useModelPickerPreferences } from '../../settings/modelPickerPreferences';
import {
  chooseModelRoute,
  modelChoiceKey,
  visibleModelChoices,
} from '../../settings/modelPickerSelection';
import type { SelectableModel } from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { CheckGlyph, SearchGlyph } from '../icons/Glyph';
import { ModelIcon } from '../icons/ModelIcon';
import { ModelRuntimeOptionFields } from '../ModelRuntimeOptionFields';
import { ResponsiveDialogHeader } from '../ResponsiveDialogSurface';
import { Empty, FilteredEmpty, SkeletonList } from '../state';
import { ModelCatalogUnavailableState } from './ModelCatalogUnavailableState';

export function ChatModelPopover({
  titleId,
  searchRef,
  newChatDefaultModel,
  agents,
  models,
  currentModel,
  currentProviderId,
  currentExecutionAgentId,
  engineLabel,
  defaultModel,
  runtimeOptions,
  loading,
  stale = false,
  selectionReason,
  onSelect,
  onRuntimeOptionChange,
  onReset,
  onOpenEngines,
  onClose,
}: {
  titleId: string;
  searchRef: RefObject<HTMLInputElement | null>;
  newChatDefaultModel?: string;
  agents: ReactNode;
  models: readonly SelectableModel[];
  currentModel?: string;
  currentProviderId?: string;
  currentExecutionAgentId?: string;
  engineLabel?: string;
  defaultModel?: string;
  runtimeOptions: Record<string, unknown>;
  loading?: boolean;
  stale?: boolean;
  selectionReason?: string;
  onSelect: (model: SelectableModel) => void;
  onRuntimeOptionChange: React.ComponentProps<
    typeof ModelRuntimeOptionFields
  >['onRuntimeOptionChange'];
  onReset?: () => void;
  onOpenEngines?: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const preferences = useModelPickerPreferences();
  const matches = visibleModelChoices(
    models,
    preferences,
    query,
    'all',
    currentProviderId,
  );
  const isCurrentEngine = (model: SelectableModel) =>
    model.executionAgentId === currentExecutionAgentId;
  const currentEngineModels = matches.filter(isCurrentEngine);
  const otherEngineModels = matches.filter((model) => !isCurrentEngine(model));
  const otherEngines = new Map<string, SelectableModel[]>();
  for (const model of otherEngineModels) {
    const label = model.engineName ?? model.providerName ?? 'Engine';
    const group = otherEngines.get(label) ?? [];
    group.push(model);
    otherEngines.set(label, group);
  }
  const firstSwitchReason = otherEngineModels[0]?.unavailableReason;
  const switchReason =
    firstSwitchReason &&
    otherEngineModels.every(
      (model) =>
        model.available === false &&
        model.unavailableReason === firstSwitchReason,
    )
      ? firstSwitchReason
      : undefined;
  const switchReasonId = `${titleId}-switch-reason`;
  const activeId = currentModel ?? defaultModel;
  const selectedModels = models.filter(
    (model) =>
      isCurrentEngine(model) &&
      model.id === activeId &&
      (!currentProviderId || model.providerId === currentProviderId),
  );
  const selected = selectedModels.length === 1 ? selectedModels[0] : undefined;
  const defaultName =
    models.find((model) => model.id === newChatDefaultModel)?.name ??
    newChatDefaultModel;

  const modelRow = (model: SelectableModel, otherEngine = false) => {
    const active = model === selected;
    return (
      <li key={modelChoiceKey(model, currentProviderId)}>
        <Button
          variant="ghost"
          className="chat-model-popover__model"
          aria-pressed={otherEngine ? undefined : active}
          aria-haspopup={otherEngine ? 'dialog' : undefined}
          aria-describedby={
            otherEngine && switchReason ? switchReasonId : undefined
          }
          title={
            otherEngine && !switchReason ? model.unavailableReason : undefined
          }
          disabled={model.available === false}
          onClick={() => chooseModelRoute(model, onSelect, currentProviderId)}
        >
          <ModelIcon model={model} />
          <span>{model.name}</span>
          {model.providerName && model.providerName !== engineLabel && (
            <small>{model.providerName}</small>
          )}
          {active && <CheckGlyph />}
        </Button>
        {active && (
          <ModelRuntimeOptionFields
            idPrefix={titleId}
            className="chat-model-popover__options"
            capabilities={model.capabilities}
            effortPresentation="choices"
            runtimeOptions={runtimeOptions}
            disabled={model.available === false}
            onRuntimeOptionChange={onRuntimeOptionChange}
          />
        )}
      </li>
    );
  };
  return (
    <>
      <ResponsiveDialogHeader
        title="Engine & model"
        titleId={titleId}
        closeLabel="Close model picker"
        onClose={onClose}
      />
      {agents}
      <label className="chat-model-popover__search">
        <SearchGlyph />
        <input
          ref={searchRef}
          type="search"
          aria-label="Search models"
          placeholder="Search models…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="chat-model-popover__catalog">
        {loading && models.length === 0 ? (
          <SkeletonList count={3} label="Loading models" />
        ) : models.length === 0 ? (
          <ModelCatalogUnavailableState stale={stale} />
        ) : matches.length === 0 ? (
          <FilteredEmpty
            variant="compact"
            noun="models"
            query={query}
            onClear={() => {
              setQuery('');
              searchRef.current?.focus();
            }}
          />
        ) : (
          <>
            {stale && (
              <Empty
                variant="compact"
                label="Model data could not be refreshed"
              />
            )}
            {currentEngineModels.length > 0 && (
              <section aria-label={engineLabel ?? 'Current engine'}>
                <h3>{engineLabel ?? 'Current engine'}</h3>
                {selectionReason &&
                currentEngineModels.every(
                  (model) => model.available === false,
                ) ? (
                  <p>{selectionReason}</p>
                ) : selected?.available === false ? (
                  <p>The current model is unavailable.</p>
                ) : null}
                <ul>{currentEngineModels.map((model) => modelRow(model))}</ul>
              </section>
            )}
            {otherEngines.size > 0 && (
              <section aria-label="Switches agent">
                <h3>Switches agent</h3>
                {switchReason && <p id={switchReasonId}>{switchReason}</p>}
                {[...otherEngines].map(([name, options]) => (
                  <div key={name}>
                    <h4>{name}</h4>
                    <ul>{options.map((model) => modelRow(model, true))}</ul>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
      <footer className="chat-model-popover__footer">
        <span>
          {defaultName
            ? `Default for new chats · ${defaultName}`
            : 'New chats use the Agent default'}
        </span>
        {onReset && (
          <Button variant="ghost" tone="link" onClick={onReset}>
            Use default
          </Button>
        )}
        <a
          href="/customize/engines"
          onClick={(event) => {
            if (
              !onOpenEngines ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            )
              return;
            event.preventDefault();
            onOpenEngines();
          }}
        >
          Engines
        </a>
      </footer>
    </>
  );
}
