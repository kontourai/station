import type {
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
} from '@kontourai/station-contracts/execution-target';

/** The Agent's engine can't take this now; the message says why. */
export class EngineCannotStartError extends Error {
  constructor(
    readonly code: typeof ENGINE_NO_ANSWER_CODE | typeof ENGINE_NOT_READY_CODE,
    reason: string,
  ) {
    super(`${reason} Nothing was sent.`);
  }
}

/** It is silent, which says nothing against it. */
export function notAnsweredYet(engine: string): string {
  return `${engine} has not answered yet. Station goes on asking, so try again in a moment.`;
}
