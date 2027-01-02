import type {
  LearningReviewDetail,
  LearningReviewEvidenceView,
  LearningReviewIndex,
  LearningReviewIntentInput,
  LearningReviewMutationResult,
  LearningReviewPreparedSource,
  LearningReviewProposalInput,
  LearningReviewRevisionRef,
  LearningReviewSourceSelection,
  PublishedLessonsView,
} from '@kontourai/station-contracts/learning-review';
import { LEARNING_REVIEW_PROJECT_HEADER } from '@kontourai/station-contracts/learning-review';
import { z } from 'zod';
import { envelopeError } from './api-error-message';
import {
  type ApiRequestScope,
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readJsonBody,
  StationHttpError,
} from './http';

type Options = ClientRequestOptions & {
  requestScope: ApiRequestScope;
  projectId: string;
};

export function isLearningAccessRefusal(error: unknown): boolean {
  return (
    error instanceof StationHttpError &&
    ([401, 403, 404].includes(error.status) ||
      error.code === 'learning_review_project_changed')
  );
}
const ref = z.object({
  authority: z.string(),
  kind: z.string(),
  id: z.string(),
  revision: z.string().optional(),
});
const revisionRef = ref.extend({ revision: z.string() });
const scope = z.object({
  kind: z.enum(['global', 'project', 'agent', 'session']),
  id: z.string(),
});
const gap = z
  .object({
    state: z.enum([
      'not-captured',
      'restricted',
      'unavailable',
      'unsupported-version',
      'corrupt',
    ]),
  })
  .strict();
const stage = <T extends z.ZodType>(value: T) =>
  z.union([z.object({ state: z.literal('available'), value }), gap]);
const projection = z.object({
  schemaVersion: z.literal('station.learning-review/v1'),
  projectionId: z.string(),
  owner: ref,
  scope,
  source: stage(
    z.array(
      z.object({
        sourceRef: ref,
        kind: z.enum(['feedback', 'receipt', 'observation']),
        capturedAt: z.string(),
        relation: z.enum(['contributed', 'countered', 'context']),
      }),
    ),
  ),
  candidate: stage(
    z.object({
      candidateRef: ref,
      kind: z.enum(['skill', 'claim', 'guideline', 'rule', 'evaluation']),
      title: z.string(),
      expectedEffect: z.string(),
      scope,
      proposedRevisionRef: revisionRef.optional(),
      currentRevisionRef: revisionRef.optional(),
      supportingRefs: z.array(ref),
      counterRefs: z.array(ref),
      conflictRefs: z.array(ref),
      deploymentTargets: z.array(ref),
      freshness: z.object({
        state: z.enum(['current', 'stale', 'unknown']),
        ownerUpdatedAt: z.string().optional(),
        observedAt: z.string(),
      }),
    }),
  ),
  evaluation: stage(
    z.object({
      evaluationRef: ref,
      status: z.enum([
        'pending',
        'supported',
        'countered',
        'mixed',
        'inconclusive',
      ]),
      evidenceRefs: z.array(ref),
      evaluatedAt: z.string().optional(),
    }),
  ),
  decision: stage(
    z.union([
      z.object({
        status: z.enum(['proposed', 'deferred']),
        decisionRef: ref.optional(),
      }),
      z.object({
        status: z.enum(['approved', 'rejected']),
        decisionRef: ref,
        receiptRef: ref,
        decidedAt: z.string(),
        rationale: z.string().max(4096).optional(),
      }),
    ]),
  ),
  activation: stage(
    z.union([
      z.object({
        status: z.literal('inactive'),
        deploymentTargets: z.array(ref),
        contributionDisclosures: z.tuple([]),
      }),
      z.object({
        status: z.enum(['active', 'superseded', 'retired']),
        activeRevisionRef: revisionRef,
        activatedAt: z.string(),
        deploymentTargets: z.array(ref),
        contributionDisclosures: z.array(
          z.object({
            turnRef: ref,
            activeRevisionRef: revisionRef,
            coordinate: z
              .object({
                conversationId: z.string(),
                sessionId: z.string(),
                turnId: z.string(),
              })
              .optional(),
          }),
        ),
      }),
    ]),
  ),
  effect: stage(
    z.object({
      observations: z.array(
        z.object({
          observationRef: ref,
          assessment: z.enum(['supported', 'countered', 'unresolved']),
          observedAt: z.string(),
        }),
      ),
    }),
  ),
  retirement: stage(
    z.union([
      z.object({ status: z.literal('not-retired') }),
      z.object({
        status: z.literal('retired'),
        retirementRef: ref,
        receiptRef: ref,
        retiredAt: z.string(),
        reason: z.string(),
      }),
    ]),
  ),
});
const receipt = z.object({
  ref: revisionRef,
  action: z.string(),
  actorId: z.string(),
  at: z.string(),
});
const detail: z.ZodType<LearningReviewDetail> = z.union([
  z.object({
    state: z.literal('available'),
    id: z.string(),
    revision: z.number().int().positive(),
    active: z.boolean(),
    body: z.string(),
    projection,
    receipts: z.array(receipt).max(512),
    contributionCoverage: z
      .enum(['up-to-100-recent-task-turns', 'unavailable'])
      .optional(),
    supersededBy: revisionRef.optional(),
    comparison: z
      .union([
        z.object({
          state: z.literal('available'),
          ref: revisionRef,
          title: z.string(),
          body: z.string(),
          active: z.boolean(),
        }),
        gap,
      ])
      .optional(),
  }),
  gap,
]);
const index: z.ZodType<LearningReviewIndex> = z.union([
  z.object({
    state: z.literal('available'),
    items: z.array(detail).max(64),
    coverage: z.enum(['complete', 'partial']),
  }),
  z
    .object({
      state: z.enum([
        'restricted',
        'unavailable',
        'unsupported-version',
        'corrupt',
      ]),
    })
    .strict(),
]);
const mutation: z.ZodType<LearningReviewMutationResult> = z.object({
  receipt,
  detail,
});
const path = (apiBase: string, slug: string) =>
  `${apiBase}/api/projects/${encodeURIComponent(slug)}/learning`;
async function unwrap<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body = await readJsonBody(response);
  if (response.status === 404 || response.status === 501)
    throw envelopeError(
      response,
      body,
      'Learning review is unsupported on this host. Enable its Feature Preview or update this Station.',
      {
        message:
          'Learning review is unsupported on this host. Enable its Feature Preview or update this Station.',
      },
    );
  if (!response.ok)
    throw envelopeError(response, body, 'Learning review unavailable');
  return z.object({ success: z.literal(true), data: schema }).parse(body).data;
}
const bounded = (options: Options): Options => ({
  ...options,
  headers: {
    ...options.headers,
    [LEARNING_REVIEW_PROJECT_HEADER]: options.projectId,
  },
  maxResponseBytes: 2 * 1024 * 1024,
});
export function fetchProjectLearning(
  apiBase: string,
  slug: string,
  options: Options,
): Promise<LearningReviewIndex> {
  return getJson(path(apiBase, slug), bounded(options)).then((response) =>
    unwrap(response, index),
  );
}
export function fetchProjectLearningDetail(
  apiBase: string,
  slug: string,
  id: string,
  compareId: string | undefined,
  options: Options,
): Promise<LearningReviewDetail> {
  return getJson(
    `${path(apiBase, slug)}/${encodeURIComponent(id)}${compareId ? `?compareId=${encodeURIComponent(compareId)}` : ''}`,
    bounded(options),
  ).then((response) => unwrap(response, detail));
}
export function proposeProjectLearning(
  apiBase: string,
  slug: string,
  input: LearningReviewProposalInput,
  options: Options,
): Promise<LearningReviewMutationResult> {
  return mutateJson(
    `${path(apiBase, slug)}/proposals`,
    'POST',
    bounded(options),
    input,
  ).then((response) => unwrap(response, mutation));
}
export function applyProjectLearningIntent(
  apiBase: string,
  slug: string,
  id: string,
  input: LearningReviewIntentInput,
  options: Options,
): Promise<LearningReviewMutationResult> {
  return mutateJson(
    `${path(apiBase, slug)}/${encodeURIComponent(id)}/intents`,
    'POST',
    bounded(options),
    input,
  ).then((response) => unwrap(response, mutation));
}

export async function fetchProjectLearningEvidence(
  apiBase: string,
  slug: string,
  id: string,
  reference: LearningReviewRevisionRef,
  options: Options,
): Promise<LearningReviewEvidenceView> {
  const response = await mutateJson(
    `${path(apiBase, slug)}/${encodeURIComponent(id)}/evidence`,
    'POST',
    bounded(options),
    { reference },
  );
  const view = await unwrap(
    response,
    z.union([
      z.object({
        state: z.literal('available'),
        ref: revisionRef,
        title: z.string().max(240),
        text: z.string().max(16384),
        capturedAt: z.string().optional(),
        truncated: z.boolean().optional(),
      }),
      gap,
    ]),
  );
  if (
    view.state === 'available' &&
    (view.ref.authority !== reference.authority ||
      view.ref.kind !== reference.kind ||
      view.ref.id !== reference.id ||
      view.ref.revision !== reference.revision)
  )
    throw new StationHttpError(
      409,
      'The evidence revision changed. Refresh owner state.',
    );
  return view;
}

export async function prepareProjectLearningSource(
  apiBase: string,
  slug: string,
  source: LearningReviewSourceSelection,
  options: Options,
): Promise<LearningReviewPreparedSource> {
  const response = await mutateJson(
    `${path(apiBase, slug)}/source`,
    'POST',
    bounded(options),
    { source },
  );
  const prepared = await unwrap(
    response,
    z.union([
      z.object({
        state: z.literal('available'),
        projectId: z.string(),
        ref: revisionRef,
        title: z.string().max(240),
        body: z.string().max(16384),
        truncated: z.boolean().optional(),
      }),
      z
        .object({
          state: z.enum([
            'restricted',
            'unavailable',
            'unsupported-version',
            'corrupt',
          ]),
        })
        .strict(),
    ]),
  );
  if (
    prepared.state === 'available' &&
    prepared.projectId !== options.projectId
  )
    throw new StationHttpError(409, 'The selected Project changed.');
  return prepared;
}

const lessonRef = revisionRef.extend({ kind: z.literal('learning') }).strict();
const lessonSummary = z
  .object({ ref: lessonRef, title: z.string().max(240) })
  .strict();
const published: z.ZodType<PublishedLessonsView> = z
  .object({
    projectId: z.string(),
    lessons: z.array(lessonSummary).max(64),
    selected: lessonSummary
      .extend({
        body: z.string().max(16384),
        author: z.string(),
        curator: z.string(),
        publishedAt: z.string(),
        source: z
          .object({
            taskId: z.string(),
            recordKind: z.enum(['decision', 'dead-end']),
            version: z.number().int().positive(),
            revision: z.string(),
          })
          .strict(),
        replaces: z.array(lessonRef).max(64),
      })
      .strict()
      .optional(),
  })
  .strict();

export async function fetchPublishedLessons(
  apiBase: string,
  slug: string,
  selected: LearningReviewRevisionRef | undefined,
  options: Options,
): Promise<PublishedLessonsView> {
  const query = selected
    ? '?' +
      new URLSearchParams({ id: selected.id, revision: selected.revision })
    : '';
  const view = await unwrap(
    await getJson(
      `${path(apiBase, slug)}/published/lessons${query}`,
      bounded(options),
    ),
    published,
  );
  const ref = view.selected?.ref;
  const listed = ref && view.lessons.find((item) => item.ref.id === ref.id);
  if (
    view.projectId !== options.projectId ||
    new Set(view.lessons.map((item) => item.ref.id)).size !==
      view.lessons.length ||
    (ref &&
      (ref.id !== selected?.id ||
        ref.revision !== selected.revision ||
        ref.authority !== selected.authority ||
        ref.kind !== selected.kind ||
        listed?.ref.revision !== ref.revision ||
        listed.ref.authority !== ref.authority ||
        listed.title !== view.selected?.title))
  )
    throw new StationHttpError(
      409,
      'The published lesson changed. Refresh the Project.',
    );
  return view;
}
