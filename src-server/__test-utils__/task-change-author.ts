import type { ChangeAuthor } from '../services/projects/task-change-author.js';

export const TEST_AUTHOR: ChangeAuthor = {
  kind: 'person',
  person: { id: 'human:local:operator' },
};

/** A stand-in Task store whose changes are the same for every author. */
export const forAnyAuthor = <T extends object>(graph: T): T & { by(): T } => ({
  ...graph,
  by: () => graph,
});
