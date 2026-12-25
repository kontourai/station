import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { StationRuntime } from '../station-runtime.js';

const makeTempDir = trackTempDirs();

type Retirement = { state: 'closed' | 'winding-down' | 'incomplete' };

/** A runtime whose Task search reader ends when the test says so. */
function runtimeWithReader() {
  const runtime = new StationRuntime({
    projectHomeDir: makeTempDir('station-runtime-search-shutdown-'),
    port: 43196,
    logLevel: 'error',
  }) as any;
  let ended!: (retirement: Retirement) => void;
  runtime.runtimeSearch = {
    stop() {},
    close: () =>
      new Promise<Retirement>((resolve) => {
        ended = resolve;
      }),
  };
  // The lease goes last, once every store is closed.
  const leaseReleased = vi.spyOn(runtime.stationHomeRuntimeLease, 'release');
  return {
    runtime,
    leaseReleased,
    ended: (retirement: Retirement) => ended(retirement),
  };
}

describe('the Task search reader at shutdown', () => {
  test('a reader slow to end holds up nothing else, and Station waits for it', async () => {
    const { runtime, leaseReleased, ended } = runtimeWithReader();
    const settled = vi.fn();
    const shutdown = runtime.shutdown().then(settled);
    await vi.waitFor(() => expect(leaseReleased).toHaveBeenCalledOnce());
    expect(settled).not.toHaveBeenCalled();
    ended({ state: 'closed' });
    await shutdown;
    expect(settled).toHaveBeenCalledOnce();
  });

  test('a reader that never ended is reported', async () => {
    const { runtime, leaseReleased, ended } = runtimeWithReader();
    const shutdown = runtime.shutdown();
    await vi.waitFor(() => expect(leaseReleased).toHaveBeenCalledOnce());
    ended({ state: 'winding-down' });
    await expect(shutdown).rejects.toThrow(
      'Task search reader shutdown pending',
    );
    runtime.runtimeSearch = undefined;
    await runtime.shutdown();
  });
});
