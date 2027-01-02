import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  SaveWorkReviewDraft,
  WorkReviewDraftState,
} from '@kontourai/station-contracts/work-review';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import { JsonFileStore } from '../infra/json-store.js';

const draft = z
  .object({
    order: z.enum([
      'downstream-impact',
      'oldest-first',
      'customer-impact',
      'undecided',
    ]),
    scope: z.enum(['all', 'exclude-tooling', 'releases']),
    trigger: z.enum(['manual', 'weekly', 'monday', 'friday']),
    coordinator: z.enum(['none', 'coordinate']),
    reviewer: z.enum(['none', 'release-review', 'evidence-review']),
    destination: z.enum(['chat', 'plan']),
    presentation: z.enum(['compact', 'grouped']),
  })
  .strict();

export const saveReviewDraft = z
  .object({
    expectedRevision: z.string().uuid().nullable(),
    draft,
  })
  .strict();

const saved = z
  .object({
    revision: z.string().uuid(),
    current: draft,
    previous: draft.nullable(),
  })
  .strict();

export class WorkReviewDraftStore {
  private readonly file: JsonFileStore<WorkReviewDraftState>;
  constructor(
    private readonly home: string,
    private readonly allowed: (request: Request) => boolean,
  ) {
    this.file = new JsonFileStore<WorkReviewDraftState>(
      join(home, 'work-review-draft.json'),
      { revision: null, current: null, previous: null },
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: 4096 },
    );
  }

  read(request: Request) {
    if (!this.allowed(request)) return null;
    return this.file.read((text) => saved.parse(JSON.parse(text)));
  }

  async save(request: Request, edit: SaveWorkReviewDraft) {
    mkdirSync(this.home, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(this.home, 'work-review-draft.json.mutation'),
    );
    try {
      const state = this.read(request);
      if (!state) return null;
      // A lost acknowledgement must not rotate the previous draft twice.
      if (isDeepStrictEqual(state.current, edit.draft)) return state;
      if (edit.expectedRevision !== state.revision) return 'conflict';
      const next = {
        revision: randomUUID(),
        current: edit.draft,
        previous: state.current,
      };
      this.file.write(next);
      return next;
    } finally {
      await release();
    }
  }
}
