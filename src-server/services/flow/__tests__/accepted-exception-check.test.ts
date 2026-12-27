import { acceptException, loadRun } from '@kontourai/flow';
import { FLOW_EXCEPTION_ACCEPTED_BY } from '@kontourai/station-contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FlowRunService } from '../flow-run-service.js';
import { listStoppedFlowRuns } from '../stopped-flow-runs.js';
import {
  STOPPED_GATE,
  stopFlowRun,
  writeFlowDefinition,
} from './helpers/stopped-flow-run.js';

let checksFail = false;

// Everything is Flow's own, except that a check can be made to fail.
vi.mock('@kontourai/flow', async (importOriginal) => {
  const flow = await importOriginal<typeof import('@kontourai/flow')>();
  return {
    ...flow,
    evaluateRun: (...args: Parameters<typeof flow.evaluateRun>) =>
      checksFail
        ? Promise.reject(new Error('EBUSY: the run is being written'))
        : flow.evaluateRun(...args),
  };
});

const tempDir = trackTempDirs();

async function stoppedRun(runId = 'run-1') {
  const cwd = tempDir('accepted-exception-');
  writeFlowDefinition(cwd);
  const flow = new FlowRunService();
  await stopFlowRun(flow, cwd, runId);
  const standing = async () => {
    const { state } = await loadRun(runId, cwd);
    return { status: state.status, step: state.current_step };
  };
  const readInbox = () =>
    listStoppedFlowRuns(flow, [{ slug: 'billing', workingDirectory: cwd }]);
  return { cwd, flow, standing, readInbox };
}

const decision = (authority: string) => ({
  gate: STOPPED_GATE,
  reason: 'Known, fixed in the next change',
  authority,
});

const STOPPED = { status: 'blocked', step: 'implement' };
const ACCEPTED = { status: 'accepted_by_exception', step: 'implement' };
const GOES_ON = { status: 'active', step: 'publish' };

describe('a run whose exception was accepted', () => {
  beforeEach(() => {
    checksFail = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('goes on at once', async () => {
    const { cwd, flow, standing, readInbox } = await stoppedRun();
    expect(await standing()).toEqual(STOPPED);
    await flow.acceptException(
      cwd,
      'run-1',
      decision(FLOW_EXCEPTION_ACCEPTED_BY),
    );
    expect(await standing()).toEqual(GOES_ON);
    expect(await readInbox()).toEqual([]);
  });

  test('keeps the exception when its check fails, and goes on by itself later', async () => {
    const { cwd, flow, standing, readInbox } = await stoppedRun();
    checksFail = true;
    await flow.acceptException(
      cwd,
      'run-1',
      decision(FLOW_EXCEPTION_ACCEPTED_BY),
    );
    expect(await standing()).toEqual(ACCEPTED);
    // Still failing: nobody is asked for a decision they have already taken.
    expect(await readInbox()).toEqual([]);
    expect(await standing()).toEqual(ACCEPTED);
    checksFail = false;
    const before = flow.decisionCount;
    await readInbox();
    expect(await standing()).toEqual(GOES_ON);
    expect(flow.decisionCount).toBeGreaterThan(before);
  });

  test('goes on when Station had stopped before it could check', async () => {
    const { cwd, standing, readInbox } = await stoppedRun();
    await acceptException('run-1', {
      cwd,
      ...decision(FLOW_EXCEPTION_ACCEPTED_BY),
    });
    expect(await standing()).toEqual(ACCEPTED);
    await readInbox();
    expect(await standing()).toEqual(GOES_ON);
  });

  test('is not brought back to life days later, nor read again', async () => {
    const { cwd, flow, standing, readInbox } = await stoppedRun();
    const settle = vi.spyOn(flow, 'settleAcceptedException');
    await acceptException('run-1', {
      cwd,
      ...decision(FLOW_EXCEPTION_ACCEPTED_BY),
    });
    vi.useFakeTimers({
      toFake: ['Date'],
      now: Date.now() + 2 * 24 * 60 * 60 * 1000,
    });
    await readInbox();
    expect(settle).not.toHaveBeenCalled();
    await flow.settleAcceptedException(cwd, 'run-1');
    expect(await standing()).toEqual(ACCEPTED);
  });

  test('is left alone when another tool accepted it', async () => {
    const { cwd, standing, readInbox } = await stoppedRun();
    await acceptException('run-1', { cwd, ...decision('release-bot') });
    await readInbox();
    expect(await standing()).toEqual(ACCEPTED);
  });
});
