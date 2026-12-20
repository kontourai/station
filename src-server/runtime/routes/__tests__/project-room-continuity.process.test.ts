import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import {
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../../../scripts/lib/owned-process.mjs';
import { listen, pairedRoomHosts } from './fixtures/project-room-continuity.js';

const worker = fileURLToPath(
  new URL('./fixtures/project-room-source.ts', import.meta.url),
);
const label = 'Project room mirror source';

test.each(['standby', 'witness'] as const)(
  'survives lost %s acknowledgement, a source crash and a stale writer after takeover',
  { timeout: 60_000 },
  async (arbiter) => {
    const witnessed = arbiter === 'witness';
    const hosts = await pairedRoomHosts(witnessed);
    const intentId = randomUUID();
    // The Windows Job launcher owns IPC. Hold each checkpoint on loopback
    // until the test kills the first writer or releases its replacement.
    const events = new EventEmitter();
    const control = new Hono();
    let release: (() => void) | undefined;
    let pid: number | undefined;
    control.post(`/${intentId}`, async (c) => {
      const body = await c.req.json();
      await new Promise<void>((resolve) => {
        release = resolve;
        events.emit('checkpoint', body);
      });
      return c.body(null, 204);
    });
    const callback = `${await listen(control)}/${intentId}`;
    const launch = (phase: 'first' | 'recovery') =>
      executeOwnedCommand(
        process.execPath,
        [
          '--import',
          'tsx',
          worker,
          hosts.sourceHome,
          hosts.sourcePath,
          intentId,
          phase,
          arbiter,
          callback,
        ],
        spawn,
        label,
        {
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
          onSpawn: (_child: unknown, identity: { pid: number }) => {
            pid = identity.pid;
          },
        },
      );
    async function event(run: ReturnType<typeof launch>) {
      const [message] = await Promise.race([
        once(events, 'checkpoint', { signal: AbortSignal.timeout(20_000) }),
        run.completion.then((result) => {
          throw new Error(
            `Mirror source exited before expected event: ${JSON.stringify(result)}`,
          );
        }),
      ]);
      return message;
    }
    let run = launch('first');
    try {
      expect(await event(run)).toEqual({
        event: 'published',
        pid,
      });
      expect(await hosts.status()).toMatchObject({
        phase: 'ready',
        version: witnessed ? 0 : 1,
      });
      if ('settlementEvidence' in run) {
        await run.forceTerminate();
        expect(run.settlementEvidence().barriers).toMatchObject({
          treeSettlementAcknowledged: true,
          settlementProven: true,
        });
      } else {
        expect(
          await run.forceTerminate({ onlyWhileLeaderUnreaped: true }),
        ).toMatchObject({ signalled: true });
        expect(await run.completion).toMatchObject({ signal: 'SIGKILL' });
      }
      expect(await waitForSuiteSettlement(run, 5000)).toBe(true);
      release?.();
      if (witnessed) {
        hosts.restartWitness!();
        expect(await hosts.witnessStatus!()).toMatchObject({
          role: 'witness',
          phase: 'ready',
          version: 1,
        });
        hosts.advance();
        await expect(hosts.target.mirror.tick()).rejects.toBeDefined();
        await expect(hosts.target.open()).rejects.toBeDefined();
      }
      run = launch('recovery');
      expect(await event(run)).toEqual({
        event: 'recovered',
        pid,
        seq: [1, 2],
        history: ['first', 'second'],
      });
      expect(await hosts.status()).toMatchObject({
        phase: 'ready',
        version: 3,
      });
      hosts.restartTarget();
      hosts.advance();
      await hosts.target.mirror.tick();
      expect(await hosts.status()).toMatchObject({ phase: 'active' });
      const next = await hosts.target.append({
        intentId: randomUUID(),
        text: 'third',
      });
      expect(next.data.seq).toBe(3);
      const rejected = event(run);
      release?.();
      expect(await rejected).toEqual({
        event: 'fenced',
        pid,
        status: 409,
        history: ['first', 'second'],
      });
      release?.();
      expect(await hosts.target.history()).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(await waitForSuiteSettlement(run, 5000)).toBe(true);
      expect(await run.completion).toMatchObject({ status: 0 });
    } finally {
      release?.();
      const cleanup = await terminateSuiteExecution(run, {
        processLabel: label,
        waitForSuiteSettlement,
        terminationGraceMs: 1500,
        terminationForceMs: 1500,
      });
      expect(cleanup).toMatchObject({ settled: true, errors: [] });
    }
  },
);
