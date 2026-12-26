/**
 * A failed ACP start is settled (the chat may start another engine) only once
 * the engine's whole process tree is gone. Real processes: a stand-in engine
 * that starts a child, then exits before answering, as a broken CLI does.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { AcpAdapter } from '../adapters/acp-adapter.js';

const makeTempDir = trackTempDirs();

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test.skipIf(process.platform === 'win32')(
  'an engine that exits at launch and leaves a child settles only after the child is gone',
  async () => {
    const dir = makeTempDir('acp-failed-start-');
    const pidFile = join(dir, 'child.pid');
    const cli = join(dir, 'engine.cjs');
    writeFileSync(
      cli,
      `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
console.error('engine: broken install');
setTimeout(() => process.exit(1), 200);
`,
    );
    const adapter = new AcpAdapter({
      getConnections: async () => [
        {
          id: 'broken',
          name: 'Broken engine',
          command: process.execPath,
          args: [cli],
          enabled: true,
        } as unknown as ACPConnectionConfig,
      ],
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    try {
      const failure = await adapter
        .startSession({
          provider: 'acp',
          threadId: 'thread-broken-engine',
          cwd: dir,
          metadata: { connectionId: 'broken' },
        })
        .catch((error: unknown) => error);
      expect(existsSync(pidFile)).toBe(true);
      const child = Number(readFileSync(pidFile, 'utf8'));
      // Read at once: the start had already waited for the child.
      expect(running(child)).toBe(false);
      expect(failure).toMatchObject({
        name: 'SessionStartRefusedError',
        code: 'provider_session_start_failed',
      });
    } finally {
      await adapter.stopAll();
    }
  },
  30_000,
);
