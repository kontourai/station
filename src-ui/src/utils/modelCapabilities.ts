import type { AgentProfileCapability } from '@kontourai/station-contracts/enriched-agent';
import type {
  ModelOption,
  ModelOptionCapabilities,
} from '@kontourai/station-contracts/tool';

export type SelectableModel = Pick<
  ModelOption,
  'id' | 'name' | 'capabilities' | 'canonicalModelIdentity' | 'catalogRoute'
> &
  Partial<Pick<ModelOption, 'originalId' | 'resolvedModel'>> & {
    providerId?: string;
    providerName?: string;
    providerType?: string;
    executionAgentId?: string;
    engineId?: string;
    engineName?: string;
    stationName?: string;
    environmentId?: string;
    expectedDefinitionFingerprint?: string;
    available?: boolean;
    unavailableReason?: string;
    description?: string;
    supportsVision?: boolean;
    toolSurface?: string[] | null;
  };

export type ModelProviderOption = {
  id: string;
  name: string;
  available: boolean;
  detail?: string;
};

const VERSION_DOT = /(?<=\d)\.(?=\d)/g;
const UPPERCASE_PARTS = new Set(['gpt']);

/**
 * A model id made readable WITHOUT claiming a name the catalog never gave:
 * 'claude-opus-5[1m]' → 'Opus 5 (1M)'. Reached only when no catalog entry
 * exists for the id; an entry's own `name` always wins.
 *
 * Only hyphenated slugs are transformed. A provider-qualified id carries dots,
 * colons or slashes — `us.anthropic.claude-sonnet-4-5-20250929-v1:0`,
 * `openai/gpt-5` — and splitting those on '-' produces
 * "Us.anthropic.claude Sonnet 4 5 20250929 V1:0", which is not a prettier name
 * but a fabricated one. For those the id itself is the most honest thing we
 * have, so it is returned unchanged (archive#3391).
 *
 * Hyphenated version digits read as one version: 'claude-opus-5-5' is
 * "Opus 5.5" and 'claude-3-5-sonnet' "3.5 Sonnet". A date stamp
 * ('-20250929') stays a word of its own.
 *
 * A dot BETWEEN DIGITS is a version number, not a provider qualifier
 * (#4402): `gpt-6.1-sol` reads "GPT 6.1 Sol" — the Codex catalog's own name —
 * where the transcript used to print the raw id because the dot alone sent
 * it down the provider-qualified path. Any other dot still does.
 */
export function prettifyModelId(modelId: string): string {
  const id = modelId.trim();
  if (!id || /[:/]/.test(id) || id.replace(VERSION_DOT, '').includes('.'))
    return id;
  const oneM = /\[1m\]$/i.test(id);
  const base = id
    .replace(/\[1m\]$/i, '')
    .replace(/^claude-/i, '')
    .split('-')
    // A short number after a number is the version's minor part:
    // 'opus-5-5' is "Opus 5.5", not "Opus 5 5". A date stamp is not.
    .reduce<string[]>((parts, part) => {
      const previous = parts.at(-1);
      if (
        previous !== undefined &&
        /^\d{1,2}$/.test(part) &&
        /^\d{1,2}$/.test(previous)
      )
        parts[parts.length - 1] = `${previous}.${part}`;
      else parts.push(part);
      return parts;
    }, [])
    .map((part) =>
      UPPERCASE_PARTS.has(part.toLowerCase())
        ? part.toUpperCase()
        : part
          ? part[0].toUpperCase() + part.slice(1)
          : part,
    )
    .join(' ');
  const label = oneM ? `${base} (1M)` : base;
  // 'claude-' prettifies to '' — a stripped prefix and nothing else. A blank
  // Home card is worse than the raw id (archive#3391).
  return label.trim() || id;
}

/** The label for no model id: a gap to hide, never a model to show. */
export const MODEL_NOT_REPORTED = 'Model not reported';

/**
 * The one derivation of "what do we call this model id" (archive#3391).
 *
 * Home rendered two answers for one session: the start card resolved the id
 * against the catalog and read "Selected Test Model" while the continue card
 * printed the stored `model-selected` — the same fact, computed twice, and one
 * of the two showing a user an internal id. Every surface that turns an id
 * into something a person reads goes through here, so the two cannot disagree.
 *
 * The no-catalog-entry case is deliberately NOT the bare id and deliberately
 * NOT "Model not reported": the model WAS reported, we simply have no name for
 * it, and saying "not reported" would be a claim about the session rather than
 * about our catalog. The prettified id says exactly what is known.
 */
export function modelOptionLabel(
  model: Pick<ModelOption, 'name' | 'catalogRoute'>,
  showProvider = false,
): string {
  const route = model.catalogRoute;
  if (!route) return model.name;
  const label = route.displayName ?? route.modelId;
  return showProvider ? `${label} (${route.providerId})` : label;
}

export function modelDisplayLabel(
  modelId: string | null | undefined,
  catalog: readonly SelectableModel[] = [],
): string {
  const id = modelId?.trim();
  if (!id) return MODEL_NOT_REPORTED;
  const known = catalog.find(
    (model) => model.id === id || model.originalId === id,
  );
  // `|| id` is the last guard: a catalog entry with an empty `name` would
  // otherwise render blank, and an entry that exists is not a reason to show
  // nothing.
  return (known && modelOptionLabel(known)) || prettifyModelId(id) || id;
}

/**
 * Human label for what an alias/default entry concretely resolves to (archive#1012):
 * prefer the catalog's own display name for the resolved id; otherwise
 * prettify the raw id ('claude-opus-5[1m]' → 'Opus 5 (1M)'). Undefined when
 * the entry is already concrete.
 */
export function resolvedModelLabel(
  entry: SelectableModel | undefined,
  models: readonly SelectableModel[],
): string | undefined {
  const resolved = entry?.resolvedModel;
  if (!resolved) return undefined;
  const match = models.find(
    (model) =>
      model.id !== entry.id &&
      (model.originalId === resolved || model.id === resolved) &&
      !model.resolvedModel,
  );
  if (match) return modelOptionLabel(match);
  return prettifyModelId(resolved);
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
 * The alias id every engine catalog publishes for "whatever this engine ships
 * by default". Its catalog NAME is picker copy — Claude Code publishes
 * "Default (recommended)" — which is the right label on an option and the
 * wrong one on a row that is naming what a session is running.
 */
const ENGINE_DEFAULT_MODEL_ID = 'default';

/** What an identity surface calls a session running the engine's default. */
const ENGINE_DEFAULT_MODEL_LABEL = 'Default';

/**
 * What to CALL the model a chat is running, on any surface that NAMES it
 * rather than offers it for selection — the ONE derivation (#1536 B5).
 *
 * One session was labelled four ways at once: "Opus 5" on Home and the
 * sidebar (through `modelDisplayLabel`, which this now wraps), "claude-opus-5"
 * in the transcript's
 * provenance strip (the raw observed id), "Default (recommended)" on the dock
 * header and composer chip (the engine catalog's own option copy for the
 * alias), and "Requested default · Reported claude-opus-5" on the turn row.
 * Four surfaces, four derivations, one fact.
 *
 * The rule, in order:
 *
 *  - an alias the engine has RESOLVED renders as the concrete model it
 *    resolved to (`resolvedModelLabel`, archive#1012) — the most specific
 *    truth available;
 *  - the engine's default with nothing resolved yet is "Default", not the
 *    catalog's option copy: an identity row is not a recommendation;
 *  - anything else is `modelDisplayLabel` — the catalog's name, else the
 *    prettified id, never the bare internal id where we can do better.
 *
 * A picker keeps the catalog's own `name`: it has to describe an OPTION, and
 * "(recommended)" is real information there. The raw id belongs in a title or
 * an accessible label, never in the primary text.
 */
export function modelIdentityLabel(
  modelId: string | null | undefined,
  catalog: readonly SelectableModel[] = [],
): string {
  const id = modelId?.trim();
  if (!id) return MODEL_NOT_REPORTED;
  const entry = catalog.find(
    (model) => model.id === id || model.originalId === id,
  );
  const resolved = resolvedModelLabel(entry, catalog);
  if (resolved) return resolved;
  if (id.toLowerCase() === ENGINE_DEFAULT_MODEL_ID) {
    return ENGINE_DEFAULT_MODEL_LABEL;
  }
  return modelDisplayLabel(id, catalog);
}

export type NewChatModelChoice = {
  modelId?: string;
  executionAgentId?: string;
  environmentId?: string;
  expectedDefinitionFingerprint?: string;
  /** Exact Station model-connection instance selected before launch. */
  providerId?: string;
  providerType?: string;
  providerOptions: Record<string, unknown>;
};

const MODEL_CONTROL_KEYS = [
  'effort',
  'reasoningEffort',
  'fastMode',
  'autoMode',
  'thinking',
  'contextWindow',
  'longContext',
  'serviceTier',
] as const;

export function replaceModelControlOptions(
  current: Record<string, unknown>,
  applied: Record<string, unknown> = {},
): Record<string, unknown> {
  const next = { ...current };
  for (const key of MODEL_CONTROL_KEYS) delete next[key];
  return { ...next, ...applied };
}

/** A model acknowledgement cannot settle a separate mode request. */
export function pendingNonModelOptions(
  requested: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!requested) return undefined;
  const pending = replaceModelControlOptions(requested);
  return Object.keys(pending).length > 0 ? pending : undefined;
}

export function updateModelRuntimeOption(
  current: Record<string, unknown>,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const next = { ...current };
  if (value === undefined) delete next[key];
  else next[key] = value;
  // Canonical controls and their legacy aliases cannot compete.
  if (key === 'serviceTier') delete next.fastMode;
  if (key === 'fastMode') delete next.serviceTier;
  if (key === 'effort') delete next.reasoningEffort;
  if (key === 'reasoningEffort') delete next.effort;
  return next;
}

/**
 * A report can acknowledge picker-owned controls only when every meaningful
 * model control agrees. Non-model options (for example approval posture) are
 * deliberately excluded: they have their own confirmation path.
 */
export function modelControlOptionsMatch(
  requested: Record<string, unknown> | undefined,
  reported: Record<string, unknown> | undefined,
): boolean {
  return MODEL_CONTROL_KEYS.every(
    (key) => requested?.[key] === reported?.[key],
  );
}

export function acknowledgesModelRequest(
  requestedModel: string | null | undefined,
  defaultModel: string | undefined,
  reportedModel: string | undefined,
): boolean {
  if (!reportedModel || requestedModel === undefined) return false;
  return requestedModel === null
    ? reportedModel === defaultModel
    : reportedModel === requestedModel;
}

export function effortLabel(value: string): string {
  if (value === 'xhigh') return 'Highest';
  if (value === 'max') return 'Maximum';
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

/**
 * The reasoning effort a run requests, as the composer settings trigger names it.
 * Undefined when nothing was requested or the model does not report that
 * level: the engine's own default then applies, and a chip never names a
 * level it cannot know.
 */
export function requestedEffortLabel(
  capabilities: ModelOptionCapabilities | undefined,
  runtimeOptions: Record<string, unknown> | undefined,
): string | undefined {
  const requested = runtimeOptions?.effort ?? runtimeOptions?.reasoningEffort;
  if (
    typeof requested !== 'string' ||
    capabilities?.supportsEffort !== true ||
    !capabilities.supportedEffortLevels?.includes(requested)
  )
    return undefined;
  return effortLabel(requested);
}

/**
 * Keep approval and other non-model state, but remove model controls the newly
 * selected descriptor does not report. This prevents an effort from a prior
 * model silently leaking into the next turn.
 */
export function sanitizeRuntimeOptionsForModel(
  model: SelectableModel | undefined,
  current: Record<string, unknown>,
): Record<string, unknown> {
  const next = replaceModelControlOptions(current);
  const capabilities = model?.capabilities;
  const supportedEffort = capabilities?.supportedEffortLevels ?? [];
  if (
    capabilities?.serviceTiers?.some((tier) => tier.id === current.serviceTier)
  )
    next.serviceTier = current.serviceTier;
  else if (current.serviceTier === null && capabilities?.serviceTiers?.length)
    next.serviceTier = null;
  const currentEffort =
    typeof current.effort === 'string'
      ? current.effort
      : typeof current.reasoningEffort === 'string'
        ? current.reasoningEffort
        : undefined;
  if (
    capabilities?.supportsEffort === true &&
    currentEffort &&
    supportedEffort.includes(currentEffort)
  ) {
    next.effort = currentEffort;
  }
  if (
    capabilities?.supportsFastMode === true &&
    typeof current.fastMode === 'boolean' &&
    current.serviceTier === undefined
  ) {
    next.fastMode = current.fastMode;
  }
  if (
    capabilities?.supportsAutoMode === true &&
    typeof current.autoMode === 'boolean'
  ) {
    next.autoMode = current.autoMode;
  }
  if (
    capabilities?.supportsAdaptiveThinking === true &&
    typeof current.thinking === 'boolean'
  ) {
    next.thinking = current.thinking;
  }
  return next;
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

export function resolveModelChoice(
  choice: NewChatModelChoice | undefined,
  effective: {
    id?: string | null;
    label: string;
    source: import('./execution').EffectiveModelSource;
  },
  models: readonly SelectableModel[],
  sourceModel?: string,
) {
  const selected = choice?.modelId
    ? models.find(
        (model) =>
          model.id === choice.modelId &&
          (!choice.providerId || model.providerId === choice.providerId) &&
          model.executionAgentId === choice.executionAgentId,
      )
    : undefined;
  const effectiveOption = models.find(
    (model) =>
      model.id === (sourceModel ?? effective.id) &&
      model.executionAgentId === choice?.executionAgentId,
  );
  return {
    id: choice?.modelId ?? sourceModel ?? effective.id ?? undefined,
    label: choice?.modelId
      ? selected
        ? modelOptionLabel(selected)
        : choice.modelId
      : (sourceModel ??
        (effectiveOption?.catalogRoute
          ? modelOptionLabel(effectiveOption)
          : effective.label)),
    source: choice?.modelId
      ? ('session override' as const)
      : sourceModel
        ? ('source turn' as const)
        : effective.source,
    engineName: selected?.engineName,
    executionAgentId: choice?.executionAgentId,
    effortLabel: requestedEffortLabel(
      (selected ?? effectiveOption)?.capabilities,
      choice?.providerOptions,
    ),
  };
}

export function profileCompatibilityReason(
  requirements: readonly AgentProfileCapability[] | undefined,
  unsupported: readonly AgentProfileCapability[] | undefined,
): string | undefined {
  const missing =
    requirements?.filter((capability) => unsupported?.includes(capability)) ??
    [];
  if (!missing.length) return undefined;
  const labels: Record<AgentProfileCapability, string> = {
    instructions: 'Agent instructions',
    skills: 'skills',
    toolServers: 'tool servers',
    toolSelection: 'tool restrictions',
  };
  return `This engine cannot apply this Agent's ${missing.map((capability) => labels[capability]).join(', ')}.`;
}
