import { describe, expect, test } from 'vitest';
import { dispatchTarget, selectTaskDispatch } from '../taskDispatch';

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

describe('dispatchTarget', () => {
  test('hands back the Task when Dispatch is available, and null for every block', () => {
    expect(dispatchTarget(ready, undefined, false)).toBe(ready);
    expect(
      dispatchTarget({ ...ready, agentId: '' }, undefined, false),
    ).toBeNull();
    expect(
      dispatchTarget({ ...ready, status: 'done' }, undefined, false),
    ).toBeNull();
    expect(
      dispatchTarget(ready, { state: 'claimed-by-other' }, false),
    ).toBeNull();
    expect(dispatchTarget(ready, undefined, true)).toBeNull();
  });

  test('a finished Task is dispatchable once resumed to ready', () => {
    const finished = { agentId: 'agent-a', status: 'done' } as const;
    expect(dispatchTarget(finished, undefined, false)).toBeNull();
    expect(
      dispatchTarget({ ...finished, status: 'ready' }, undefined, false),
    ).toEqual({ agentId: 'agent-a', status: 'ready' });
  });
});
