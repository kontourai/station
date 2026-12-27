import type { SessionFailedAttentionItem } from '@kontourai/station-contracts/attention';
import { describe, expect, test } from 'vitest';
import { explainSessionFailure } from '../attention';
import { clockTime } from '../relativeTime';
import { sessionFailureFacts } from '../sessionFailureFacts';

const NOW = Date.parse('2026-12-07T18:00:00.000Z');

const failed = (
  extra: Partial<SessionFailedAttentionItem> = {},
): SessionFailedAttentionItem => ({
  id: 'session-failed:t',
  kind: 'session-failed',
  title: 'Is Orca open source?',
  body: 'Usage limit reached for 5 hour.',
  createdAt: '2026-12-07T17:00:00.000Z',
  updatedAt: '2026-12-07T17:00:00.000Z',
  openHref: '/?chat=t&dock=open',
  source: { threadId: 't' },
  ...extra,
});

describe('sessionFailureFacts', () => {
  test('a usage limit with a provider retry instant says when it resets', () => {
    const at = '2026-12-08T00:33:59.000Z';
    expect(
      sessionFailureFacts(
        failed({ failure: { kind: 'quota_exhausted', retryAfter: at } }),
        NOW,
      ),
    ).toEqual([`Resets ${clockTime(Date.parse(at), NOW)}`]);
  });

  test('a reset already past reads in the past tense', () => {
    const at = '2026-12-07T17:30:00.000Z';
    expect(
      sessionFailureFacts(
        failed({ failure: { kind: 'rate_limited', retryAfter: at } }),
        NOW,
      ),
    ).toEqual([`Reset ${clockTime(Date.parse(at), NOW)}`]);
  });

  test('no retry instant, or a kind that is not a limit, shows no reset', () => {
    expect(
      sessionFailureFacts(
        failed({ failure: { kind: 'quota_exhausted' } }),
        NOW,
      ),
    ).toEqual([]);
    expect(
      sessionFailureFacts(
        failed({
          failure: {
            kind: 'engine_crashed',
            retryAfter: '2026-12-08T00:00:00.000Z',
          },
        }),
        NOW,
      ),
    ).toEqual([]);
    expect(
      sessionFailureFacts(failed({ body: 'Resets 10:30 PM' }), NOW),
    ).toEqual([]);
    expect(
      sessionFailureFacts(
        failed({ failure: { kind: 'rate_limited', retryAfter: 'Jan 1 2027' } }),
        NOW,
      ),
    ).toEqual([]);
  });

  test('folded earlier failures count every failure of the chat', () => {
    expect(
      sessionFailureFacts(failed({ earlierFailureCount: 1 }), NOW),
    ).toEqual(['Failed 2 times in this chat']);
  });
});

test('a chat whose engine session was lost says how to go on, with the recorded text under Details', () => {
  // The fields as the server sends them (attention-from-real-runs.test.ts).
  expect(
    explainSessionFailure(
      failed({
        body: 'No conversation found with session ID: 3333',
        failure: { kind: 'session_gone' },
        failureCode: 'engine-session-binding-dead',
      }),
    ),
  ).toEqual({
    cause:
      'The engine lost its session for this chat. Send your message again to go on.',
    details: 'No conversation found with session ID: 3333',
  });
});
