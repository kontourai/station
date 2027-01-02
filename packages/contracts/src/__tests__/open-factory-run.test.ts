import { describe, expect, test } from 'vitest';
import {
  InvalidOpenFactoryRunRequestError,
  parseOpenFactoryRunCancelRequest,
  parseOpenFactoryRunLaunchRequest,
  parseOpenFactoryRunPreviewRequest,
  parseOpenFactoryRunResponseRequest,
} from '../open-factory-run.js';

const preview = {
  projectId: 'p1',
  mapping: { workers: { foreman: 'station.read-only-review' } },
  gates: {
    inspect: {
      maintainer_decision: {
        answers: ['approve', 'revise'],
        notesRequired: ['revise'],
      },
    },
  },
};

describe('Open Factory run request parsers', () => {
  test('defaults the revision to HEAD and keeps explicit bindings', () => {
    expect(parseOpenFactoryRunPreviewRequest(preview)).toEqual({
      ...preview,
      revision: 'HEAD',
      change: null,
    });
    expect(
      parseOpenFactoryRunPreviewRequest({
        ...preview,
        revision: 'refs/heads/main',
        change: { base: 'origin/main', head: 'a'.repeat(40) },
      }).change,
    ).toEqual({ base: 'origin/main', head: 'a'.repeat(40) });
  });

  test.each([
    [{ ...preview, extra: true }, 'body.extra'],
    [{ ...preview, revision: '-c' }, 'revision'],
    [{ ...preview, revision: 'HEAD^' }, 'revision'],
    [{ ...preview, revision: 'a..b' }, 'revision'],
    [{ ...preview, change: { base: 'x', head: 'y z' } }, 'change.head'],
    [{ ...preview, mapping: { workers: { '../x': 'h' } } }, 'worker name'],
    [
      { ...preview, mapping: { workers: { ['__proto__']: 'h' } } },
      'worker name',
    ],
    [
      { ...preview, gates: { ['__proto__']: { g: { answers: ['a'] } } } },
      'stage name',
    ],
    [
      { ...preview, gates: { s: { ['__proto__']: { answers: ['a'] } } } },
      'gate name',
    ],
    [{ ...preview, gates: { s: { g: { answers: ['a', 'a'] } } } }, 'repeat'],
    [
      {
        ...preview,
        gates: { s: { g: { answers: ['a'], notesRequired: ['b'] } } },
      },
      'not an answer',
    ],
    [{ ...preview, gates: { s: { g: { answers: [] } } } }, 'answers'],
  ])('refuses %j', (body, message) => {
    expect(() => parseOpenFactoryRunPreviewRequest(body)).toThrow(
      InvalidOpenFactoryRunRequestError,
    );
    expect(() => parseOpenFactoryRunPreviewRequest(body)).toThrow(message);
  });

  test('launch, response and cancel bodies are closed and bounded', () => {
    expect(() =>
      parseOpenFactoryRunLaunchRequest({
        grantId: 'short',
        reviewDigest: `sha256:${'0'.repeat(64)}`,
        idempotencyKey: 'launch-key-1',
      }),
    ).toThrow('grantId');
    expect(() =>
      parseOpenFactoryRunResponseRequest({
        requestId: 'response-1',
        expectedRevision: 1,
        stage: 's',
        attempt: 0,
        gate: 'g',
        answer: 'a',
      }),
    ).toThrow('attempt');
    expect(() =>
      parseOpenFactoryRunResponseRequest({
        requestId: 'response-1',
        expectedRevision: 1,
        stage: 's',
        attempt: 1,
        gate: 'g',
        answer: 'a',
        responder: 'someone-else',
      }),
    ).toThrow('body.responder');
    expect(() =>
      parseOpenFactoryRunCancelRequest({ expectedRevision: 1, reason: '   ' }),
    ).toThrow('blank');
  });
});

test('local execution does not accept endpoints, credentials, cloud tags or caller-supplied Task facts', () => {
  const local = {
    agentId: 'reviewer',
    modelId: 'widget:small',
    subject: { taskId: 'task-1', requiredAnswer: 'approve' },
  };
  const request = {
    ...preview,
    local,
    mapping: { workers: { foreman: 'station.local-ollama' } },
  };
  expect(parseOpenFactoryRunPreviewRequest(request).local).toEqual(local);
  for (const override of [
    { baseUrl: 'https://example.invalid' },
    { apiKey: 'value' },
    { modelId: 'widget:cloud' },
    { modelId: 'widget-cloud' },
    { agentId: 'ab345678-1234-4321-8321-123456789abc' },
    { subject: { ...local.subject, taskDigest: 'caller' } },
  ])
    expect(() =>
      parseOpenFactoryRunPreviewRequest({
        ...request,
        local: { ...local, ...override },
      }),
    ).toThrow(InvalidOpenFactoryRunRequestError);
});
