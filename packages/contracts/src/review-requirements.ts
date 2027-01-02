import { boundedText, closedRecord } from './contract-validation.js';

export type ReviewObservation =
  | { outcome: 'observed' | 'failed'; command: string; detail: string }
  | { outcome: 'unverified'; detail: string };

export interface ReviewRequirementCheck {
  revision: string;
  items: { line: number; text: string; observation?: ReviewObservation }[];
}

function observation(value: unknown): ReviewObservation {
  if (
    closedRecord(value, ['outcome', 'detail', 'command']) &&
    boundedText(value.detail, 1000) &&
    value.detail.trim()
  ) {
    const { outcome, detail, command } = value;
    if (outcome === 'unverified' && command === undefined)
      return { outcome, detail };
    if (
      (outcome === 'observed' || outcome === 'failed') &&
      boundedText(command, 512) &&
      command.trim()
    )
      return { outcome, detail, command };
  }
  throw new Error('Invalid requirement observation.');
}

/** Bind the model's answer to server-selected lines. Never accept its own copy of the plan. */
export function parseRequirementObservations(
  value: unknown,
  check: ReviewRequirementCheck,
  headSha: string,
): ReviewRequirementCheck {
  if (
    !closedRecord(value, ['headSha', 'items']) ||
    value.headSha !== headSha ||
    !Array.isArray(value.items) ||
    value.items.length !== check.items.length
  )
    throw new Error('The review target or item count changed.');
  const answers = value.items;
  return {
    revision: check.revision,
    items: check.items.map((item, index) => {
      const answer: unknown = answers[index];
      if (
        !closedRecord(answer, ['line', 'observation']) ||
        answer.line !== item.line
      )
        throw new Error('The reviewed plan lines changed.');
      return { ...item, observation: observation(answer.observation) };
    }),
  };
}

export function parseStoredRequirementCheck(
  value: unknown,
  completed: boolean,
): ReviewRequirementCheck {
  if (
    !closedRecord(value, ['revision', 'items']) ||
    !boundedText(value.revision, 256) ||
    !Array.isArray(value.items) ||
    value.items.length < 1 ||
    value.items.length > 8
  )
    throw new Error('Invalid requirement check.');
  let previous = 0;
  return {
    revision: value.revision,
    items: value.items.map((item: unknown) => {
      if (
        !closedRecord(item, ['line', 'text', 'observation']) ||
        typeof item.line !== 'number' ||
        !Number.isSafeInteger(item.line) ||
        item.line <= previous ||
        !boundedText(item.text, 500) ||
        !item.text.trim() ||
        completed !== (item.observation !== undefined)
      )
        throw new Error('Invalid saved requirement.');
      previous = item.line;
      return {
        line: item.line,
        text: item.text,
        ...(completed ? { observation: observation(item.observation) } : {}),
      };
    }),
  };
}
