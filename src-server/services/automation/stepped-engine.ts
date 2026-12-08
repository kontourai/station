/**
 * #5869: which engine a stepped rule's Agent runs its steps on, and whether
 * that engine may run them.
 *
 * One question, asked wherever a stepped rule is written, proposed or
 * started: which engine does this Agent run on here, and does that engine's
 * adapter declare a ground for stepped rules? The engines that qualify, and
 * the words a person reads when one does not, come from the adapters'
 * declarations (`providers/stepped-automation.ts`). No engine is named here.
 *
 * An Agent on Station's own engine is offered tools there, so that engine
 * declares no ground. Its stepped runs start instead on the adapter that
 * declares it can answer from the Agent's saved model provider
 * (`modelProviderTypes`), bound to that provider. On that path the Agent's
 * instructions and model reach the model; its tools, tool servers, skills,
 * memory and workspace access do not.
 */
import type { AutomationStepEngine } from '@kontourai/station-contracts/automation';
import {
  STEPPED_AUTOMATION_GROUND_LABELS,
  type SteppedAutomationGround,
  SteppedEngineRefusedError,
  type SteppedModelProvider,
} from '../../providers/stepped-automation.js';

/** An engine whose adapter declares a ground for stepped rules. */
export interface SteppedAutomationEngine {
  readonly provider: string;
  readonly displayName: string;
  readonly ground: SteppedAutomationGround;
  /** Saved model provider types it answers from; see the declaration. */
  readonly modelProviderTypes?: readonly string[];
}

/** The saved model provider an Agent on Station's own engine uses now. */
export interface SteppedAgentModelProvider {
  /** The saved provider's id, its type and the name a person gave it. */
  readonly id: string;
  readonly type: string;
  readonly name: string;
  /** A digest of the provider as it is saved now. */
  readonly digest: string;
  /** The Agent's model, resolved against that provider. */
  readonly modelId: string;
}

export type SteppedEngineAnswer =
  /** `engine` is what the run records and every later step must match. */
  | Readonly<{
      supported: true;
      ground: SteppedAutomationGround;
      engine: AutomationStepEngine;
    }>
  /** `message` says what a rule in steps needs and what to change. */
  | Readonly<{ supported: false; message: string }>
  /** Agents are being reloaded; ask again. Nothing is refused for this. */
  | Readonly<{ supported: 'later' }>;

export type SteppedEngineCheck = (input: {
  agentId: string;
  /** The rule's Project, by id or slug, as the rule names it. */
  projectId: string;
}) => Promise<SteppedEngineAnswer>;

export interface SteppedEngine {
  readonly check: SteppedEngineCheck;
  /**
   * Whether the engine a run started on can still be the engine it runs
   * on: its adapter still declares a ground, and a saved model provider it
   * is bound to is still saved, turned on and unchanged. Reads no network.
   */
  unchanged(engine: AutomationStepEngine): boolean;
  /**
   * What a Session bound to `engine` answers from. Undefined for an engine
   * that is bound to no saved provider. Throws
   * {@link SteppedEngineRefusedError} when the provider is no longer the one
   * the run started on.
   */
  modelProvider(
    engine: AutomationStepEngine,
    agentId: string,
  ): Promise<SteppedModelProvider | undefined>;
}

/**
 * Whether two records name the same engine: the same adapter, the same
 * saved model provider as it was saved, and the same model.
 */
export function sameStepEngine(
  left: AutomationStepEngine | undefined,
  right: AutomationStepEngine | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.provider === right.provider &&
    left.modelProviderId === right.modelProviderId &&
    left.modelProviderDigest === right.modelProviderDigest &&
    left.modelId === right.modelId
  );
}

/** "Ollama or Amazon Bedrock", from the declarations. */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/**
 * What a rule in steps needs today, in a person's words. One sentence per
 * way an engine is reached, so a later ground adds a sentence, not a rewrite.
 */
export function steppedAutomationEnginesText(
  engines: readonly SteppedAutomationEngine[],
): string {
  const viaModel = engines.filter((engine) => engine.modelProviderTypes);
  const direct = engines.filter((engine) => !engine.modelProviderTypes);
  if (engines.length === 0)
    return 'No engine on this Station can run a rule in steps yet.';
  const sentences: string[] = [];
  if (viaModel.length > 0)
    sentences.push(
      `A rule in steps needs an Agent that runs on Station’s own engine and takes its model from one of these providers: ${nameList(viaModel.map((engine) => engine.displayName))}. On that path the Agent answers in text and cannot use tools.`,
    );
  const byGround = new Map<SteppedAutomationGround, string[]>();
  for (const engine of direct)
    byGround.set(engine.ground, [
      ...(byGround.get(engine.ground) ?? []),
      engine.displayName,
    ]);
  for (const [ground, names] of byGround)
    sentences.push(
      `A rule can ${viaModel.length > 0 ? 'also ' : ''}run in steps on an engine that ${STEPPED_AUTOMATION_GROUND_LABELS[ground]}: ${nameList(names)}.`,
    );
  return sentences.join(' ');
}

/** Why a stepped rule is refused for its engine, and what to do about it. */
export function steppedEngineRefusal(
  engines: readonly SteppedAutomationEngine[],
  why:
    | { kind: 'engine'; name: string }
    | { kind: 'model-provider'; name: string }
    | { kind: 'unknown'; detail?: string },
): string {
  const first =
    why.kind === 'engine'
      ? `This rule’s Agent runs on ${why.name}, which cannot run a rule in steps yet.`
      : why.kind === 'model-provider'
        ? `This rule’s Agent uses a model from the provider “${why.name}”, which cannot run a rule in steps yet.`
        : `Station could not tell which engine this rule’s Agent runs on here, so it cannot run in steps.${why.detail ? ` ${why.detail}` : ''}`;
  const viaModel = engines.some((engine) => engine.modelProviderTypes);
  return `${first} ${steppedAutomationEnginesText(engines)} ${
    engines.length === 0
      ? 'Remove the steps to use this Agent.'
      : viaModel
        ? 'Change the Agent or its model to match, or remove the steps.'
        : 'Choose an Agent on one of them, or remove the steps.'
  }`;
}

/**
 * How long the check waits for the Agent's engine and model to be resolved.
 * Resolving the model asks the saved provider for its models, and a provider
 * that accepts a request and never answers must not hold the automation tick
 * or a step's placement. Past it the answer is "not yet": nothing is refused
 * for it at write or start, and a later step is not sent.
 */
export const STEPPED_ENGINE_CHECK_DEADLINE_MS = 20_000;

class SteppedEngineCheckDeadlineError extends Error {}

function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new SteppedEngineCheckDeadlineError()),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The saved model provider behind a recorded engine, as it is saved now. */
export interface SavedModelProvider {
  readonly type: string;
  readonly enabled: boolean;
  readonly digest: string;
  /** The provider's own client, from the provider factory. */
  client(): SteppedModelProvider['llm'] | undefined;
}

/**
 * The check production composes.
 *
 * - `resolveEngine` is the dispatch's own start resolution for the Agent in
 *   its Project, so the engine judged is the one a run would start on. It
 *   throws when the Agent or its engine cannot be resolved on this Station;
 *   `refreshing` says the throw only means "not yet". `stationEngine` says
 *   the Agent is bound to no engine connection and runs on Station's own.
 * - `agentModelProvider` is the model binding Station's own engine uses for
 *   the Agent. It throws when the Agent has no usable model.
 * - `savedModelProvider` reads one saved provider as it is saved now.
 */
export function createSteppedEngine(deps: {
  resolveEngine(input: {
    agentId: string;
    projectSlug: string;
  }): Promise<{ provider: string; stationEngine: boolean }>;
  refreshing(error: unknown): boolean;
  projectSlug(projectId: string): string | undefined;
  engines(): readonly SteppedAutomationEngine[];
  engineName(provider: string): string | undefined;
  agentModelProvider(agentId: string): Promise<SteppedAgentModelProvider>;
  savedModelProvider(id: string): SavedModelProvider | undefined;
  /** The Agent's own instructions, or nothing when it has none. */
  agentInstructions(agentId: string): Promise<string | undefined>;
  /** For tests; {@link STEPPED_ENGINE_CHECK_DEADLINE_MS} otherwise. */
  deadlineMs?: number;
}): SteppedEngine {
  const deadlineMs = deps.deadlineMs ?? STEPPED_ENGINE_CHECK_DEADLINE_MS;
  const notYet = (error: unknown) =>
    error instanceof SteppedEngineCheckDeadlineError || deps.refreshing(error);
  /** The adapter that answers from a saved provider of `type`. */
  const serving = (type: string) =>
    deps.engines().find((engine) => engine.modelProviderTypes?.includes(type));
  /**
   * Whether `saved`, one read of the provider row, is still what `engine`
   * recorded. Every caller reads the row once and judges that one value.
   */
  const stillThe = (
    engine: AutomationStepEngine,
    saved: SavedModelProvider | undefined,
  ): saved is SavedModelProvider => {
    const declared = deps
      .engines()
      .find((candidate) => candidate.provider === engine.provider);
    return (
      !!declared &&
      !!saved &&
      saved.enabled &&
      saved.digest === engine.modelProviderDigest &&
      declared.modelProviderTypes?.includes(saved.type) === true
    );
  };
  const unchanged = (engine: AutomationStepEngine): boolean => {
    if (!engine.modelProviderId) {
      // Bound to no saved provider: only an adapter that needs none.
      const declared = deps
        .engines()
        .find((candidate) => candidate.provider === engine.provider);
      return !!declared && !declared.modelProviderTypes;
    }
    return stillThe(engine, deps.savedModelProvider(engine.modelProviderId));
  };
  return {
    unchanged,
    async modelProvider(engine, agentId) {
      if (!engine.modelProviderId) return undefined;
      // One read: the row whose digest is checked is the row the client is
      // built from. A provider saved again between two reads could
      // otherwise hand the Session a client the digest never vouched for.
      const saved = deps.savedModelProvider(engine.modelProviderId);
      const llm = stillThe(engine, saved) ? saved.client() : undefined;
      if (!llm || !engine.modelId)
        throw new SteppedEngineRefusedError(
          'the model provider it started on was changed, turned off or removed',
        );
      const systemPrompt = await deps.agentInstructions(agentId);
      return {
        llm,
        modelId: engine.modelId,
        ...(systemPrompt ? { systemPrompt } : {}),
      };
    },
    async check({ agentId, projectId }) {
      const engines = deps.engines();
      const refused = (why: Parameters<typeof steppedEngineRefusal>[1]) =>
        ({
          supported: false,
          message: steppedEngineRefusal(engines, why),
        }) as const;
      const projectSlug = deps.projectSlug(projectId);
      if (!projectSlug) return refused({ kind: 'unknown' });
      let resolved: { provider: string; stationEngine: boolean };
      try {
        resolved = await withinDeadline(
          deps.resolveEngine({ agentId, projectSlug }),
          deadlineMs,
        );
      } catch (error) {
        if (notYet(error)) return { supported: 'later' };
        // An engine that is not known and local now is refused: a rule in
        // steps never starts on an engine chosen later.
        return refused({ kind: 'unknown' });
      }
      const declared = engines.find(
        (engine) => engine.provider === resolved.provider,
      );
      // An Agent bound directly to an engine that declares a ground and
      // needs no saved provider. None exists today; a later ground does.
      if (declared && !declared.modelProviderTypes)
        return {
          supported: true,
          ground: declared.ground,
          engine: { provider: declared.provider },
        };
      if (!resolved.stationEngine)
        return refused({
          kind: 'engine',
          name: deps.engineName(resolved.provider) ?? resolved.provider,
        });
      let model: SteppedAgentModelProvider;
      try {
        model = await withinDeadline(
          deps.agentModelProvider(agentId),
          deadlineMs,
        );
      } catch (error) {
        if (notYet(error)) return { supported: 'later' };
        return refused({
          kind: 'unknown',
          detail:
            error instanceof Error && error.message
              ? `Its model could not be resolved: ${error.message}`
              : undefined,
        });
      }
      const adapter = serving(model.type);
      if (!adapter)
        return refused({ kind: 'model-provider', name: model.name });
      return {
        supported: true,
        ground: adapter.ground,
        engine: {
          provider: adapter.provider,
          modelProviderId: model.id,
          modelProviderDigest: model.digest,
          modelId: model.modelId,
        },
      };
    },
  };
}
