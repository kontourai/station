import { describe, expect, test } from 'vitest';
import { selectTaskDispatch } from '../taskDispatch';

const ready = { agentId: 'agent-a', status: 'ready' } as const;

describe('selectTaskDispatch', () => {
  test('an unclaimed Task with an agent can be dispatched', () => {
    expect(
      selectTaskDispatch({ task: ready, claim: undefined, pending: false }),
    ).toBeNull();
    expect(
      selectTaskDispatch({
        task: ready,
        claim: { state: 'claimed-by-me' },
        pending: false,
      }),
    ).toBeNull();
  });

  test('names the first thing that blocks it, agent before status before claim', () => {
    const claim = { state: 'claimed-by-other' };
    expect(
      selectTaskDispatch({
        task: { agentId: '  ', status: 'done' },
        claim,
        pending: true,
      }),
    ).toBe('no-agent');
    expect(
      selectTaskDispatch({
        task: { agentId: 'agent-a', status: 'canceled' },
        claim,
        pending: true,
      }),
    ).toBe('finished');
    expect(selectTaskDispatch({ task: ready, claim, pending: true })).toBe(
      'claimed-by-other',
    );
    expect(
      selectTaskDispatch({ task: ready, claim: undefined, pending: true }),
    ).toBe('pending');
  });
});
