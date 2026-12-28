import { SOMEBODY_ELSES_PART_CODE } from '@kontourai/station-contracts/orchestration';

/** A chat with a part that is somebody else's: the Station's owner writes nothing in it. */
export { SOMEBODY_ELSES_PART_CODE };

export const SOMEBODY_ELSES_PART_COPY =
  'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.';

/** For whoever presses Approve: nobody can there, and denying still works. */
export const SOMEBODY_ELSES_PART_APPROVAL_COPY =
  'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.';

export class SomebodyElsesPartError extends Error {
  readonly code = SOMEBODY_ELSES_PART_CODE;
  readonly retryable = false;
  constructor(message = SOMEBODY_ELSES_PART_COPY) {
    super(message);
    this.name = 'SomebodyElsesPartError';
  }
}
