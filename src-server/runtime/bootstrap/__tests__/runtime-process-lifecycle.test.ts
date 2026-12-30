import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as events from '@kontourai/station-shared/lifecycle-events';
import { readLifecycleEvents } from '@kontourai/station-shared/lifecycle-events';
import { WindowsJournalOwnerError } from '@kontourai/station-shared/windows-file-security';
import { describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createRuntimeProcessLifecycle } from '../runtime-process-lifecycle.js';

const makeTempDir = trackTempDirs();

describe('runtime process lifecycle', () => {
  it('reports a refused start record once per generation and keeps trying to record later events', () => {
    const file = join(makeTempDir('station-life-owner-'), 'events.jsonl');
    const env = {
      STATION_LIFECYCLE_JOURNAL: file,
      STATION_INSTANCE_ID: 'phone',
      STATION_BUILD_SHA: 'a'.repeat(40),
      STATION_BOOT_ID: '11111111-1111-4111-8111-111111111111',
      STATION_SUPERVISOR_IPC: '1',
      STATION_SUPERVISOR_PID: '123',
      STATION_SUPERVISOR_GENERATION: '1',
    };
    const refused = () => {
      throw new WindowsJournalOwnerError(file);
    };
    const append = vi
      .spyOn(events, 'appendLifecycleEvent')
      .mockImplementationOnce(refused)
      .mockImplementationOnce(refused);
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const lifecycle = createRuntimeProcessLifecycle(env);
      lifecycle.observeGenerationStart();
      expect(lifecycle.journalOwnerMismatch).toBe(true);
      lifecycle.observeShutdown('SIGTERM');
      expect(report).toHaveBeenCalledTimes(1);
      expect(report.mock.calls[0]?.[1]).toContain(file);
      lifecycle.observeExit(0);
      expect(append).toHaveBeenCalledTimes(3);
      expect(readLifecycleEvents(file)).toMatchObject([
        { type: 'process_exit' },
      ]);
      const next = createRuntimeProcessLifecycle({
        ...env,
        STATION_SUPERVISOR_GENERATION: '2',
      });
      next.observeGenerationStart();
      expect(next.journalOwnerMismatch).toBe(false);
      expect(readLifecycleEvents(file).at(-1)?.type).toBe('started');
    } finally {
      report.mockRestore();
      append.mockRestore();
    }
  });

  it('records actual shutdown and exit evidence with the managed boot identity', () => {
    const file = join(
      mkdtempSync(join(tmpdir(), 'station-runtime-life-')),
      'events.jsonl',
    );
    const lifecycle = createRuntimeProcessLifecycle({
      STATION_LIFECYCLE_JOURNAL: file,
      STATION_INSTANCE_ID: 'phone',
      STATION_BUILD_SHA: 'a'.repeat(40),
      STATION_BOOT_ID: '11111111-1111-4111-8111-111111111111',
    });
    lifecycle.observeShutdown('SIGTERM');
    lifecycle.observeExit(0, null);
    expect(readLifecycleEvents(file)).toMatchObject([
      { type: 'shutdown_observed', reason: 'SIGTERM', sender: 'unknown' },
      { type: 'process_exit', exitCode: 0, signal: null, sender: 'unknown' },
    ]);
  });

  it.each([0, 7])(
    'records direct exit %s exactly once and suppresses duplicate explicit writes',
    (code) => {
      const file = join(
        mkdtempSync(join(tmpdir(), 'station-runtime-exit-')),
        'events.jsonl',
      );
      const lifecycle = createRuntimeProcessLifecycle({
        STATION_LIFECYCLE_JOURNAL: file,
        STATION_INSTANCE_ID: 'phone',
        STATION_BUILD_SHA: 'a'.repeat(40),
        STATION_BOOT_ID: '11111111-1111-4111-8111-111111111111',
      });
      const processEvents = new EventEmitter();
      lifecycle.installExitObserver(processEvents as any);
      processEvents.emit('exit', code);
      lifecycle.observeExit(code);
      expect(
        readLifecycleEvents(file).filter(
          (event) => event.type === 'process_exit',
        ),
      ).toHaveLength(1);
      expect(readLifecycleEvents(file).at(-1)).toMatchObject({
        type: 'process_exit',
        exitCode: code,
      });
    },
  );

  it.each([
    'supervisor_drain',
    'supervisor_disconnect',
    'stdout_epipe',
  ] as const)('persists the %s shutdown reason', (reason) => {
    const file = join(makeTempDir('station-runtime-reason-'), 'events.jsonl');
    const lifecycle = createRuntimeProcessLifecycle({
      STATION_LIFECYCLE_JOURNAL: file,
      STATION_INSTANCE_ID: 'phone',
      STATION_BUILD_SHA: 'a'.repeat(40),
      STATION_BOOT_ID: '11111111-1111-4111-8111-111111111111',
    });
    lifecycle.observeShutdown(reason);
    expect(readLifecycleEvents(file)).toMatchObject([
      { type: 'shutdown_observed', reason },
    ]);
  });
});
