import {
  ENGINE_DEFAULT_MODEL_ID,
  modelOptionLabel,
  type SelectableModel,
} from '../utils/modelCapabilities';
import {
  type ModelPickerPreferences,
  modelPreferenceKey,
  updateModelPickerPreferences,
} from './modelPickerPreferences';

export function modelChoiceKey(
  model: SelectableModel,
  providerId?: string,
): string {
  const binding = model.providerId ?? providerId ?? 'current';
  const stationBinding =
    model.environmentId && model.environmentId !== 'current'
      ? JSON.stringify([model.environmentId, binding])
      : binding;
  return modelPreferenceKey(stationBinding, model.id);
}

export function visibleModelChoices(
  models: readonly SelectableModel[],
  preferences: ModelPickerPreferences,
  query: string,
  filter = 'all',
  providerId?: string,
): SelectableModel[] {
  const needle = query.trim().toLowerCase();
  const recent = new Map(preferences.recents.map((key, index) => [key, index]));
  const order = new Map(preferences.order.map((key, index) => [key, index]));
  return models
    .filter((model) => {
      const key = modelChoiceKey(model, providerId);
      if (preferences.hidden.includes(key)) return false;
      if (!needle && filter !== 'all') {
        if (filter === 'favorites' && !preferences.favorites.includes(key))
          return false;
        if (filter === 'recents' && !recent.has(key)) return false;
        if (
          !['favorites', 'recents'].includes(filter) &&
          model.providerId !== filter &&
          model.executionAgentId !== filter
        )
          return false;
      }
      return (
        !needle ||
        [
          modelOptionLabel(model),
          model.id,
          model.originalId,
          model.providerName,
          model.engineName,
          model.stationName,
        ].some((value) => value?.toLowerCase().includes(needle))
      );
    })
    .sort((a, b) => {
      const aKey = modelChoiceKey(a, providerId);
      const bKey = modelChoiceKey(b, providerId);
      for (const index of [order, recent]) {
        if (index.has(aKey) || index.has(bKey)) {
          return (
            (index.get(aKey) ?? Number.MAX_SAFE_INTEGER) -
            (index.get(bKey) ?? Number.MAX_SAFE_INTEGER)
          );
        }
      }
      return 0;
    });
}

export function chooseModelRoute(
  model: SelectableModel,
  onSelect: (model: SelectableModel) => void,
  providerId?: string,
): boolean {
  if (model.available === false) return false;
  const key = modelChoiceKey(model, providerId);
  updateModelPickerPreferences((current) => ({
    ...current,
    recents: [key, ...current.recents.filter((entry) => entry !== key)],
  }));
  onSelect(model);
  return true;
}

/** An engine can report settings on a catalog alias for the concrete model. */
export function catalogModelCapabilities(
  selected: SelectableModel | undefined,
  modelId: string | undefined,
  models: readonly SelectableModel[],
) {
  if (selected?.capabilities || !modelId) return selected?.capabilities;
  const aliases = models.filter(
    (model) => model.resolvedModel === modelId && model.capabilities,
  );
  const named = aliases.filter((model) => model.id !== ENGINE_DEFAULT_MODEL_ID);
  const candidates = named.length ? named : aliases;
  return candidates.length === 1 ? candidates[0]?.capabilities : undefined;
}

/**
 * A route the picker can offer, or several routes the reviewed map says are the
 * same model.
 */
type ModelPickerSection =
  | { kind: 'route'; model: SelectableModel }
  | {
      kind: 'model';
      canonicalId: string;
      displayName: string;
      verifiedAgainst: string;
      routes: SelectableModel[];
    };

/**
 * Group routes under the model they run, model-first (#947).
 *
 * Grouping happens ONLY on the reviewed canonical identity. Routes whose
 * provider-native id the curated map does not recognise stay separate, so a
 * coverage gap degrades to the flat list this replaced rather than to a guess:
 * matching two routes by name similarity is the equivalence #943 declined to
 * infer, and it would present a wrong model as the same one.
 *
 * A lone identified route renders as a plain route. A group of one is not a
 * model with choices, and drawing it as one implies routes that do not exist.
 *
 * Order follows each model's first appearance, so an upstream sort (favourites,
 * availability) still decides what the reader sees first.
 */
export function groupModelsByCanonicalIdentity(
  models: readonly SelectableModel[],
  lookupDisplayName: (
    canonicalId: string,
  ) => { displayName: string; verifiedAgainst: string } | undefined,
): ModelPickerSection[] {
  const order: string[] = [];
  const byCanonicalId = new Map<string, SelectableModel[]>();
  for (const model of models) {
    const canonicalId = model.canonicalModelIdentity?.canonicalId;
    if (!canonicalId) continue;
    const existing = byCanonicalId.get(canonicalId);
    if (existing) {
      existing.push(model);
    } else {
      byCanonicalId.set(canonicalId, [model]);
      order.push(canonicalId);
    }
  }

  const grouped = new Set(
    order.filter((id) => (byCanonicalId.get(id)?.length ?? 0) > 1),
  );
  const emitted = new Set<string>();
  const sections: ModelPickerSection[] = [];
  for (const model of models) {
    const canonicalId = model.canonicalModelIdentity?.canonicalId;
    if (!canonicalId || !grouped.has(canonicalId)) {
      sections.push({ kind: 'route', model });
      continue;
    }
    if (emitted.has(canonicalId)) continue;
    emitted.add(canonicalId);
    const routes = byCanonicalId.get(canonicalId) ?? [];
    const reviewed = lookupDisplayName(canonicalId);
    if (!reviewed) {
      // Identified but unnamed: show the routes rather than invent a heading.
      for (const route of routes)
        sections.push({ kind: 'route', model: route });
      continue;
    }
    sections.push({
      kind: 'model',
      canonicalId,
      displayName: reviewed.displayName,
      verifiedAgainst: reviewed.verifiedAgainst,
      routes,
    });
  }
  return sections;
}
