/** Station's gate extension is checked against the operator's proposed
 * bindings. Only the planner chooses stages and gates. Repository bytes
 * can restrict a mapping, but can never supply operator consent. */
import { isDeepStrictEqual } from 'node:util';
import type { OpenFactoryPlan } from '@kontourai/flow-agents/open-factory-plan';
import type {
  OpenFactoryRunDiagnostic,
  OpenFactoryRunPreviewRequest,
} from '@kontourai/station-contracts/open-factory-run';
import { CORE_SCHEMA, load } from 'js-yaml';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function problem(
  code: string,
  message: string,
  hint: string,
): OpenFactoryRunDiagnostic[] {
  return [
    {
      source: 'station',
      category: 'unsupported',
      code,
      message,
      hint,
      file: 'factory.yaml',
    },
  ];
}

function unreadable() {
  return problem(
    'gate.policy-unsupported',
    'Station cannot verify the repository gate policy.',
    'Use only answers and optional notesRequired lists under a gate’s x-station key.',
  );
}

// Keys in the stages and gates maps are names, including names beginning
// with x-. Everywhere else an unknown extension could restrict execution.
function unknownExtension(value: unknown, path: string[] = []): boolean {
  if (Array.isArray(value))
    return value.some((item) => unknownExtension(item, [...path, '[]']));
  if (!object(value)) return false;
  const named =
    (path.length === 2 && path[1] === 'stages') ||
    (path.length === 4 && path[3] === 'gates');
  for (const [key, child] of Object.entries(value)) {
    if (!named && key.startsWith('x-')) {
      if (
        key === 'x-station' &&
        path.length === 5 &&
        path[0] === 'blueprint' &&
        path[1] === 'stages' &&
        path[3] === 'gates'
      )
        continue;
      return true;
    }
    if (unknownExtension(child, [...path, key])) return true;
  }
  return false;
}

export function gatePolicyDiagnostics(
  bytes: Uint8Array | undefined,
  plan: OpenFactoryPlan,
  bindings: OpenFactoryRunPreviewRequest['gates'],
): OpenFactoryRunDiagnostic[] {
  if (!bytes) return unreadable();
  // Flow exposes the gate names but omits nested extension data. Read
  // only the same bounded, already inspected bytes used to bind this plan.
  let factory: unknown;
  try {
    factory = load(new TextDecoder('utf-8', { fatal: true }).decode(bytes), {
      schema: CORE_SCHEMA,
      maxAliases: 0,
      maxDepth: 32,
    });
  } catch {
    return unreadable();
  }
  if (!object(factory) || !object(factory.blueprint)) return unreadable();
  const stages = factory.blueprint.stages;
  if (!object(stages) || Object.keys(stages).length !== plan.stages.length)
    return unreadable();
  if (unknownExtension(factory))
    return problem(
      'subset.uninterpreted-extension',
      'This Factory declares an extension Station cannot enforce.',
      'Remove unsupported extensions before granting a rehearsal.',
    );
  for (const stage of plan.stages) {
    const definition = stages[stage.name];
    if (!object(definition)) return unreadable();
    const gates = definition.gates ?? {};
    if (!object(gates) || Object.keys(gates).length !== stage.pauses.length)
      return unreadable();
    for (const pause of stage.pauses) {
      const gate = gates[pause.gate];
      if (!object(gate)) return unreadable();
      if (!Object.hasOwn(gate, 'x-station')) continue;
      const rule = gate['x-station'];
      if (
        !object(rule) ||
        !Array.isArray(rule.answers) ||
        (Object.hasOwn(rule, 'notesRequired') &&
          !Array.isArray(rule.notesRequired)) ||
        Object.keys(rule).some(
          (key) => key !== 'answers' && key !== 'notesRequired',
        )
      )
        return unreadable();
      const selection = bindings[stage.name]?.[pause.gate];
      // A first inspection asks which choices to supply. The host
      // separately blocks any missing binding with gate.open-vocabulary.
      if (!selection) continue;
      if (
        !isDeepStrictEqual(rule.answers, selection.answers) ||
        !isDeepStrictEqual(
          rule.notesRequired ?? [],
          selection.notesRequired ?? [],
        )
      ) {
        return problem(
          'gate.policy-mismatch',
          `The mapping for ${stage.name} / ${pause.gate} differs from the repository’s gate policy.`,
          'Match the answers and required notes in x-station exactly, including their order.',
        );
      }
    }
  }
  return [];
}
