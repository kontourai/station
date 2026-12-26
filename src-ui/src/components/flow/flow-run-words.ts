import {
  FLOW_EXCEPTION_ACCEPTED_BY,
  flowRunDisplayIdentity,
  isRetiredFlowDefinition,
} from '@kontourai/station-contracts';
import type {
  FlowConsoleGateVM,
  FlowDefinitionSummaryVM,
  FlowRunConsoleVM,
  FlowRunSummaryVM,
} from '@kontourai/station-sdk';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { messageTime } from '../../utils/relativeTime';

const RUN_WORDS: Record<string, string> = {
  active: 'Running',
  in_progress: 'Running',
  blocked: 'Stopped',
  routed_back: 'Sent back',
  completed: 'Finished',
  failed: 'Failed',
  canceled: 'Canceled',
  paused: 'Paused',
  needs_decision: 'Needs a decision',
  accepted_by_exception: 'Exception accepted',
};

/** A slug read as words: "small-change" is "Small change". */
function asWords(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : id;
}

export function runStatusWords(status: string | null | undefined): string {
  if (!status) return 'Unknown';
  return Object.hasOwn(RUN_WORDS, status)
    ? RUN_WORDS[status]!
    : asWords(status);
}

/** A definition's own title and step names; its ids, read as words, otherwise. */
export function flowNames(
  definitionId: string,
  definitions: readonly FlowDefinitionSummaryVM[] | undefined,
) {
  const definition = definitions?.find(({ id }) => id === definitionId);
  return {
    title: isRetiredFlowDefinition(definitionId)
      ? flowRunDisplayIdentity(definitionId)
      : definition?.title?.trim() || asWords(definitionId),
    step: (id: string) =>
      definition?.steps?.find((step) => step.id === id)?.label?.trim() ||
      asWords(id),
  };
}

/** An id Flow made up, as `run.1798092164101`; a chosen one is a name. */
const MADE_UP_ID = /^run\.\d+$/;

/**
 * Whom a run belongs to: the Task, feature or name it was started for. Flow
 * writes the run's own id there when it was given none.
 */
export function runSubject(run: {
  run_id: string;
  definition_id: string;
  subject?: string | null;
}): string | undefined {
  if (isRetiredFlowDefinition(run.definition_id)) return undefined;
  const subject = run.subject?.trim();
  return subject && !MADE_UP_ID.test(subject) && subject !== run.definition_id
    ? subject
    : undefined;
}

/** The time today, the date before that, and the year only if it is another. */
export function runTime(
  value: string | null | undefined,
  fallback = 'unknown',
): string {
  const at = parseEpochMs(value);
  return (
    (at === undefined ? '' : messageTime(at, Date.now())) || value || fallback
  );
}

/** What tells two runs of one Flow apart stands beside its name. */
export function runListName(run: FlowRunSummaryVM, title: string) {
  if (isRetiredFlowDefinition(run.definition_id))
    return { name: title, time: true };
  const subject = runSubject(run);
  return subject
    ? { name: `${title} · ${subject}`, time: true }
    : {
        name: `${title} · ${runTime(run.updated_at, 'no date')}`,
        time: false,
      };
}

/**
 * How a check stands. `attempt` counts failures, so "3 of 2" is not said. An
 * excepted check stays one: Flow reports it as a pass once it is checked again.
 */
export function gateStandingWords(
  gate: FlowConsoleGateVM,
  excepted = false,
): string {
  const failed =
    gate.limit_exceeded && gate.attempt
      ? `failed ${gate.attempt} ${gate.attempt === 1 ? 'time' : 'times'}`
      : null;
  if (excepted)
    return failed
      ? `Exception accepted · ${failed} before`
      : 'Exception accepted';
  if (failed) return asWords(failed);
  switch (gate.status) {
    case 'pass':
      return 'Passed';
    case 'wait':
      return 'Not checked yet';
    case 'block':
      return 'Stopped';
    case 'route-back':
      return gate.attempt != null && gate.max_attempts != null
        ? `Failed, attempt ${gate.attempt} of ${gate.max_attempts}`
        : 'Failed';
    default:
      return asWords(gate.status);
  }
}

type ExceptionOutcome =
  | { kind: 'checking' | 'waiting' | 'finished' }
  | { kind: 'goes-on'; step: string; missing: boolean };

/**
 * What came of the exception accepted last. Null once the run has moved on
 * since: then its state speaks for itself.
 */
export function exceptionOutcome(
  data: Pick<
    FlowRunConsoleVM,
    'run' | 'current_step' | 'exceptions' | 'transitions' | 'gates'
  >,
): ExceptionOutcome | null {
  // Station checks what was accepted here; another tool goes on with its own.
  if (data.run.status === 'accepted_by_exception')
    return {
      kind:
        data.exceptions.at(-1)?.authority === FLOW_EXCEPTION_ACCEPTED_BY
          ? 'checking'
          : 'waiting',
    };
  const last = data.transitions?.at(-1)?.gate_id;
  if (!last || !data.exceptions.some(({ gate_id }) => gate_id === last))
    return null;
  if (data.run.status === 'completed') return { kind: 'finished' };
  if (data.run.status !== 'active' || !data.current_step) return null;
  return {
    kind: 'goes-on',
    step: data.current_step,
    missing: data.gates.some(
      (gate) => gate.step_id === data.current_step && gate.missing.length > 0,
    ),
  };
}

export function exceptionOutcomeWords(
  outcome: ExceptionOutcome,
  names: Pick<ReturnType<typeof flowNames>, 'step'>,
): string {
  switch (outcome.kind) {
    case 'checking':
      return 'An exception was accepted. Station is checking the run.';
    case 'waiting':
      return 'An exception was accepted. The run goes on the next time it is checked.';
    case 'finished':
      return 'An exception was accepted, and the run is finished.';
    case 'goes-on':
      return `An exception was accepted. The run goes on with “${names.step(outcome.step)}”${
        outcome.missing ? ', which still needs what is listed below.' : '.'
      }`;
  }
}
