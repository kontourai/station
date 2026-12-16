import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  executeOwnedProcess,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../../../scripts/lib/owned-process.mjs';
import { pairedRoomHosts } from './fixtures/project-room-continuity.js';

const worker = fileURLToPath(
  new URL('./fixtures/project-room-source.ts', import.meta.url),
);
const label = 'Project room mirror source';

test.skipIf(process.platform === 'win32').each(['standby', 'witness'] as const)(
  'survives lost %s acknowledgement, a source crash and a stale writer after takeover',
  { timeout: 60_000 },
  async (arbiter) => {
    const witnessed = arbiter === 'witness';
    const hosts = await pairedRoomHosts(witnessed);
    const intentId = randomUUID();
    const launch = (phase: 'first' | 'recovery') =>
      executeOwnedProcess(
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
        ],
        spawn,
        label,
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true },
      );
    async function event(run: ReturnType<typeof launch>) {
      const [message] = await Promise.race([
        once(run.child, 'message', { signal: AbortSignal.timeout(20_000) }),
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
        pid: run.child.pid,
      });
      expect(await hosts.status()).toMatchObject({
        phase: 'ready',
        version: witnessed ? 0 : 1,
      });
      expect(
        await run.forceTerminate({ onlyWhileLeaderUnreaped: true }),
      ).toMatchObject({ signalled: true });
      expect(await waitForSuiteSettlement(run, 5000)).toBe(true);
      expect(await run.completion).toMatchObject({ signal: 'SIGKILL' });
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
        pid: run.child.pid,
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
      run.child.send('try stale append');
      expect(await rejected).toEqual({
        event: 'fenced',
        status: 409,
        history: ['first', 'second'],
      });
      expect(await hosts.target.history()).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(await waitForSuiteSettlement(run, 5000)).toBe(true);
      expect(await run.completion).toMatchObject({ status: 0 });
    } finally {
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
