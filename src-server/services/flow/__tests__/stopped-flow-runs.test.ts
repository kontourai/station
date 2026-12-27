import { RETIRED_FLOW_DEFINITION_ID } from '@kontourai/station-contracts';
import type {
  AttentionItem,
  AttentionProjection,
  GateExceptionAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import { AttentionProjectionService } from '../../projects/attention-projection.js';
import { FlowRunService } from '../flow-run-service.js';
import { listStoppedFlowRuns } from '../stopped-flow-runs.js';
import {
  STOPPED_GATE as GATE,
  stopFlowRun as stop,
  writeFlowDefinition,
} from './helpers/stopped-flow-run.js';

const tempDir = trackTempDirs();

// Flow tells an old failure from a current one by its time, so runs are made
// on a clock that moves.
afterEach(() => {
  vi.useRealTimers();
});

function project(id?: string, names?: { title?: string; label?: string }) {
  const cwd = tempDir('stopped-flow-runs-');
  writeFlowDefinition(cwd, id, names);
  return cwd;
}

/** The Inbox over real runs, asked by a named reader through its real route. */
function inbox(
  flow: FlowRunService,
  projects: { slug: string; workingDirectory?: string }[],
  readers: Record<string, string[]>,
  cannotAccept: Record<string, string[]> = {},
) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  const projection = new AttentionProjectionService(
    { list: () => [] } as never,
    { listSessionReadModel: async () => [] } as never,
    flow,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { stoppedFlowRuns: () => listStoppedFlowRuns(flow, projects) },
  );
  const app = createAttentionRoutes(projection, {
    viewerReadableProjectSlugs: async (c) =>
      new Set(readers[c.req.header('x-reader') ?? ''] ?? []),
    viewerMayAcceptFlowException: async (c, projectSlug) =>
      !(cannotAccept[c.req.header('x-reader') ?? ''] ?? []).includes(
        projectSlug,
      ),
  });
  return {
    projection,
    /** What this reader is shown once the shared read has expired. */
    async shown(reader: string, later = 60_000) {
      vi.setSystemTime(Date.now() + later);
      const response = await app.request('/', {
        headers: { 'x-reader': reader },
      });
      return ((await response.json()) as { data: AttentionProjection }).data;
    },
  };
}

describe('a Flow run that is out of attempts', () => {
  test('waits for a person in the Inbox, without a chat behind it', async () => {
    const flow = new FlowRunService();
    const cwd = project('small-change', {
      title: 'Small change',
      label: 'Implement',
    });
    await stop(flow, cwd, 'run-1');
    const { shown } = inbox(
      flow,
      [{ slug: 'billing', workingDirectory: cwd }],
      {
        ada: ['billing'],
      },
    );

    const seen = await shown('ada');
    expect(seen.items).toHaveLength(1);
    const item = seen.items[0] as GateExceptionAttentionItem;
    expect(item).toMatchObject({
      kind: 'gate-exception',
      projectSlug: 'billing',
      title: 'Small change stopped at “Implement”',
      body: 'Missing: The change stays within the plan.',
      openHref: '/projects/billing/flow-console?run=run-1',
      source: { runId: 'run-1', gateId: GATE, projectSlug: 'billing' },
      missing: { description: 'The change stays within the plan.', more: 0 },
      step: { id: 'implement', label: 'Implement' },
      run: { id: 'run-1', title: 'Small change' },
    });
    expect(item.source).not.toHaveProperty('threadId');
    expect(item).not.toHaveProperty('sessionId');
    expect(seen).toMatchObject({
      pendingCount: 1,
      needsYouCount: 1,
      needsYouCountByProject: { billing: 1 },
    });
  });

  test('is shown and counted only for a person who may read its Project', async () => {
    const flow = new FlowRunService();
    const billing = project();
    const secret = project();
    // The same run id in two Projects is two runs.
    await stop(flow, billing, 'demo');
    await stop(flow, secret, 'demo');
    const { projection, shown } = inbox(
      flow,
      [
        { slug: 'billing', workingDirectory: billing },
        { slug: 'secret', workingDirectory: secret },
      ],
      { ada: ['billing', 'secret'], ben: ['billing'] },
    );

    const ada = await shown('ada');
    expect(new Set(ada.items.map(({ id }) => id)).size).toBe(2);
    // Accepting one must not show the other as accepted, also for a client
    // that has to build the key itself.
    expect(new Set(ada.items.map(requestInstanceKey)).size).toBe(2);
    const older = ada.items.map(({ requestInstanceId: _, ...item }) => item);
    expect(
      new Set(older.map((item) => requestInstanceKey(item as AttentionItem)))
        .size,
    ).toBe(2);
    expect(ada.needsYouCountByProject).toEqual({ billing: 1, secret: 1 });

    const ben = await shown('ben');
    expect(ben.items.map(({ projectSlug }) => projectSlug)).toEqual([
      'billing',
    ]);
    expect(ben).toMatchObject({
      pendingCount: 1,
      needsYouCount: 1,
      needsYouCountByProject: { billing: 1 },
    });
    expect(JSON.stringify(ben)).not.toContain('secret');

    expect((await shown('a stranger')).items).toEqual([]);
    // A caller nobody asked about is an unknown reader, not a trusted one.
    expect((await projection.list()).items).toEqual([]);
  });

  test('is sent to and counted for only the readers of its Project who may accept it', async () => {
    const flow = new FlowRunService();
    const billing = project();
    const payroll = project();
    await stop(flow, billing, 'run-1');
    await stop(flow, payroll, 'run-1');
    const { shown } = inbox(
      flow,
      [
        { slug: 'billing', workingDirectory: billing },
        { slug: 'payroll', workingDirectory: payroll },
      ],
      { ada: ['billing', 'payroll'], cleo: ['billing', 'payroll'] },
      { cleo: ['payroll'] },
    );
    expect((await shown('ada')).needsYouCountByProject).toEqual({
      billing: 1,
      payroll: 1,
    });
    // Cleo reads both Projects. Neither run records who started it, so there
    // is nothing that would make the one in payroll theirs.
    const cleo = await shown('cleo');
    expect(cleo.items).toMatchObject([
      { projectSlug: 'billing', viewerCanAccept: true },
    ]);
    expect(cleo.items).toHaveLength(1);
    expect(cleo).toMatchObject({
      pendingCount: 1,
      needsYouCount: 1,
      needsYouCountByProject: { billing: 1 },
    });
  });

  test('leaves when its exception is accepted, and says since when it waits', async () => {
    const flow = new FlowRunService();
    const cwd = project();
    await stop(flow, cwd, 'run-1');
    const { shown } = inbox(
      flow,
      [{ slug: 'billing', workingDirectory: cwd }],
      {
        ada: ['billing'],
      },
    );
    const [first] = (await shown('ada')).items;
    // The definition names neither itself nor its step beyond the id.
    expect(first).toMatchObject({
      title: 'small-change stopped at “implement”',
      step: { id: 'implement' },
      run: { id: 'run-1' },
    });
    const { transitions } = await flow.getRunConsole(cwd, 'run-1');
    expect(first).toMatchObject({
      stoppedAt: transitions.at(-1)?.at,
      updatedAt: transitions.at(-1)?.at,
    });

    // Nothing but a decision moves it on, so a snooze holds until then.
    await expect(flow.evaluate(cwd, 'run-1', GATE)).rejects.toThrow('blocked');
    expect((await shown('ada')).items[0]?.updatedAt).toBe(first?.updatedAt);

    await flow.acceptException(cwd, 'run-1', {
      gate: GATE,
      reason: 'Known, tracked elsewhere',
      authority: 'Ada',
    });
    // At once: not only when the shared read has expired.
    expect((await shown('ada', 0)).items).toEqual([]);
  });

  test('is the only kind of run that asks for a person', async () => {
    const flow = new FlowRunService();
    const cwd = project();
    await stop(flow, cwd, 'one-try-left', 'small-change', 2);
    await flow.startRun(cwd, { definition: 'small-change', runId: 'fresh' });
    const retired = project(RETIRED_FLOW_DEFINITION_ID);
    await stop(flow, retired, 'old', RETIRED_FLOW_DEFINITION_ID);
    const { shown } = inbox(
      flow,
      [
        { slug: 'billing', workingDirectory: cwd },
        { slug: 'old', workingDirectory: retired },
        { slug: 'no-folder' },
      ],
      { ada: ['billing', 'old', 'no-folder'] },
    );
    expect((await shown('ada')).items).toEqual([]);
  });

  test('is told from a run that Flow blocks for another reason', async () => {
    const flow = new FlowRunService();
    const cwd = project();
    await stop(flow, cwd, 'run-1');
    const projects = [{ slug: 'billing', workingDirectory: cwd }];
    expect(await listStoppedFlowRuns(flow, projects)).toHaveLength(1);
    const read = flow.getRunConsole.bind(flow);
    vi.spyOn(flow, 'getRunConsole').mockImplementation(async (...run) => {
      const flowConsole = await read(...run);
      return {
        ...flowConsole,
        gates: flowConsole.gates.map((gate) => ({
          ...gate,
          limit_exceeded: false,
        })),
      };
    });
    expect(await listStoppedFlowRuns(flow, projects)).toEqual([]);
  });

  test('is still shown when another Project cannot be read', async () => {
    const flow = new FlowRunService();
    const cwd = project();
    await stop(flow, cwd, 'run-1');
    const listRuns = flow.listRuns.bind(flow);
    vi.spyOn(flow, 'listRuns').mockImplementation(async (folder) => {
      if (folder === '/broken') throw new Error('unreadable');
      return listRuns(folder);
    });
    const warn = vi.fn();
    const runs = await listStoppedFlowRuns(
      flow,
      [
        { slug: 'broken', workingDirectory: '/broken' },
        { slug: 'billing', workingDirectory: cwd },
      ],
      { warn },
    );
    expect(runs.map(({ projectSlug }) => projectSlug)).toEqual(['billing']);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Could not list the Flow runs of a Project',
      { projectSlug: 'broken', error: 'unreadable' },
    );
  });
});
