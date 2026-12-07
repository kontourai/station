/**
 * #5869: whether the engine a stepped rule's Agent runs on may run it.
 *
 * One question, asked wherever a stepped rule is written, proposed or
 * started: which engine does this Agent run on here, and does that engine's
 * adapter declare a ground for stepped rules? The engines that qualify, and
 * the words a person reads when one does not, come from the adapters'
 * declarations (`providers/stepped-automation.ts`). No engine is named here.
 */
import {
  STEPPED_AUTOMATION_GROUND_LABELS,
  type SteppedAutomationGround,
} from '../../providers/stepped-automation.js';

/** An engine whose adapter declares a ground for stepped rules. */
export interface SteppedAutomationEngine {
  readonly provider: string;
  readonly displayName: string;
  readonly ground: SteppedAutomationGround;
}

export type SteppedEngineAnswer =
  | Readonly<{ supported: true; ground: SteppedAutomationGround }>
  /** `message` says which engines can run steps today and what to change. */
  | Readonly<{ supported: false; message: string }>
  /** Agents are being reloaded; ask again. Nothing is refused for this. */
  | Readonly<{ supported: 'later' }>;

export type SteppedEngineCheck = (input: {
  agentId: string;
  /** The rule's Project, by id or slug, as the rule names it. */
  projectId: string;
}) => Promise<SteppedEngineAnswer>;

/** "Ollama or Amazon Bedrock", from the declarations. */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/**
 * Which engines can run a rule in steps today, in a person's words. One
 * sentence per ground, so a later ground adds a sentence, not a rewrite.
 */
export function steppedAutomationEnginesText(
  engines: readonly SteppedAutomationEngine[],
): string {
  if (engines.length === 0)
    return 'No engine on this Station can run a rule in steps yet.';
  const byGround = new Map<SteppedAutomationGround, string[]>();
  for (const engine of engines)
    byGround.set(engine.ground, [
      ...(byGround.get(engine.ground) ?? []),
      engine.displayName,
    ]);
  return [...byGround]
    .map(
      ([ground, names]) =>
        `A rule can run in steps on an engine that ${STEPPED_AUTOMATION_GROUND_LABELS[ground]}: ${nameList(names)}.`,
    )
    .join(' ');
}

/** Why a stepped rule is refused for its engine, and what to do about it. */
export function steppedEngineRefusal(
  engines: readonly SteppedAutomationEngine[],
  engineName: string | undefined,
): string {
  return `${
    engineName
      ? `This rule’s Agent runs on ${engineName}, which cannot run a rule in steps yet.`
      : 'Station could not tell which engine this rule’s Agent runs on here, so it cannot run in steps.'
  } ${steppedAutomationEnginesText(engines)} ${
    engines.length > 0
      ? 'Choose an Agent on one of them, or remove the steps.'
      : 'Remove the steps to use this Agent.'
  }`;
}

/**
 * The check production composes. `resolveEngine` is the dispatch's own start
 * resolution for the Agent in its Project, so the engine judged is the one a
 * run would start on. It throws when the Agent or its engine cannot be
 * resolved on this Station; `refreshing` says the throw only means "not
 * yet".
 */
export function createSteppedEngineCheck(deps: {
  resolveEngine(input: {
    agentId: string;
    projectSlug: string;
  }): Promise<{ provider: string }>;
  refreshing(error: unknown): boolean;
  projectSlug(projectId: string): string | undefined;
  engines(): readonly SteppedAutomationEngine[];
  engineName(provider: string): string | undefined;
}): SteppedEngineCheck {
  return async ({ agentId, projectId }) => {
    const engines = deps.engines();
    const projectSlug = deps.projectSlug(projectId);
    if (!projectSlug)
      return {
        supported: false,
        message: steppedEngineRefusal(engines, undefined),
      };
    let provider: string;
    try {
      provider = (await deps.resolveEngine({ agentId, projectSlug })).provider;
    } catch (error) {
      if (deps.refreshing(error)) return { supported: 'later' };
      // An engine that is not known and local now is refused: a rule in
      // steps never starts on an engine chosen later.
      return {
        supported: false,
        message: steppedEngineRefusal(engines, undefined),
      };
    }
    const declared = engines.find((engine) => engine.provider === provider);
    return declared
      ? { supported: true, ground: declared.ground }
      : {
          supported: false,
          message: steppedEngineRefusal(
            engines,
            deps.engineName(provider) ?? provider,
          ),
        };
  };
}
