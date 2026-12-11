import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { describe, expect, test } from 'vitest';
import { findPreferredPortBlock } from '../lib/free-ports.mjs';

const nonLoopbackAddress = Object.values(networkInterfaces())
  .flat()
  .find((address) => address?.family === 'IPv4' && !address.internal)?.address;

/**
 * Regression guard for a suite-wide flake.
 *
 * `findFreePortBlock` asks the OS for an ephemeral port and then probes the
 * `size - 1` ports above it. When the OS hands back a start near the top of the
 * ephemeral range, that walk runs past 65535 — and `server.listen()` rejects an
 * out-of-range port by throwing *synchronously*, so the `'error'` listener
 * never fires and the RangeError escapes as an unhandled rejection:
 *
 *   RangeError: options.port should be >= 0 and < 65536. Received 65536
 *
 * It surfaced as an unrelated integration test dying mid-run, which is the
 * expensive kind of failure to diagnose: the crash lands in whichever harness
 * happened to draw the unlucky port.
 */
describe('free-ports', () => {
  for (const [description, host] of [
    ['the wildcard address', '0.0.0.0'],
    ['another interface', nonLoopbackAddress],
  ]) {
    test.skipIf(!host)(
      `does not allocate a port held on ${description}`,
      async () => {
        const listener = createServer();
        await new Promise<void>((resolve, reject) => {
          listener.once('error', reject);
          listener.listen(0, host, resolve);
        });
        try {
          const address = listener.address();
          if (!address || typeof address === 'string')
            throw new Error('Expected an IPv4 listener');
          expect(await findPreferredPortBlock(address.port, 1)).not.toBe(
            address.port,
          );
        } finally {
          await new Promise<void>((resolve) => listener.close(() => resolve()));
        }
      },
    );
  }

  test('does not throw when a preferred block would run past the top of the range', async () => {
    // 65530 leaves only 6 ports below the ceiling, so a block of 8 must step
    // past it. Before the guard this threw RangeError instead of moving on.
    const start = await findPreferredPortBlock(65530, 8);
    expect(start + 7).toBeLessThanOrEqual(65535);
  });

  test('does not throw when the preferred start is itself out of range', async () => {
    const start = await findPreferredPortBlock(70000, 4);
    expect(start).toBeGreaterThan(0);
    expect(start + 3).toBeLessThanOrEqual(65535);
  });
});
