import { describe, expect, test } from 'vitest';
import { inboxRetryable, refreshInboxActionList } from '../inboxRetry';

const refusal = Object.assign(new Error('Forbidden'), {
  status: 403,
  stationEnvelope: true,
});
const outage = new TypeError('Failed to fetch');
const none = {
  inventory: null,
  tasks: null,
  remote: null,
  orchestration: null,
};

describe('the dock offers Retry only when asking again can help', () => {
  test('a healthy list is retryable', () => {
    expect(inboxRetryable(none)).toBe(true);
  });

  test.each(['inventory', 'tasks', 'remote', 'orchestration'] as const)(
    'a 403 on the %s read gives no Retry',
    (read) => {
      expect(inboxRetryable({ ...none, [read]: refusal })).toBe(false);
    },
  );

  test.each(['inventory', 'tasks', 'remote', 'orchestration'] as const)(
    'a transport failure on the %s read keeps Retry',
    (read) => {
      expect(inboxRetryable({ ...none, [read]: outage })).toBe(true);
    },
  );

  test('one refusal among transport failures still gives no Retry', () => {
    expect(
      inboxRetryable({ ...none, inventory: outage, orchestration: refusal }),
    ).toBe(false);
  });
});

describe('the overflow menu Refresh chats', () => {
  const action = { key: 'refresh-inbox' };

  test('is offered when the list can refresh and asking again can help', () => {
    expect(refreshInboxActionList(true, true, action)).toEqual([action]);
  });

  test('is withheld after a refusal asking again cannot change', () => {
    expect(refreshInboxActionList(true, false, action)).toEqual([]);
  });

  test('is withheld where the list cannot refresh at all', () => {
    expect(refreshInboxActionList(false, true, action)).toEqual([]);
  });
});
