import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { executeOwnedCommand } from '../../../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EnvironmentSecurityService } from '../environment-security-service.js';

const writer = fileURLToPath(
  new URL('./fixtures/environment-record-writer.ts', import.meta.url),
);
const makeHome = trackTempDirs();

/**
 * Two real processes and the real writer. Windows can refuse to open a file
 * that is being replaced, and to replace one that is open, so this runs in the
 * Windows portable floor as well.
 */
test('reads keep answering while another process replaces the record, and neither side fails', {
  timeout: 60_000,
}, async () => {
  const homeDir = makeHome('station-identity-replaced-');
  const service = new EnvironmentSecurityService({ homeDir });
  const { environmentId } = await service.initialize();
  const before = await service.createPublicProof('nonce');

  let writing = true;
  const run = executeOwnedCommand(
    process.execPath,
    ['--import', 'tsx', writer, homeDir, '150'],
    spawn,
    'Identity record writer',
    { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true },
  );
  const written = run.completion.finally(() => {
    writing = false;
  });
  const signatures = new Set<string>();
  const readUntilWritten = async () => {
    while (writing) {
      const [handshake, proof] = await Promise.all([
        service.getPublicHandshake(),
        service.createPublicProof('nonce'),
      ]);
      expect(handshake.environmentId).toBe(environmentId);
      signatures.add(proof.signature);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  // Keep the home alive until the writer exits even when a reader fails.
  const [writerResult, ...readers] = await Promise.allSettled([
    written,
    ...Array.from({ length: 8 }, readUntilWritten),
  ]);

  for (const reader of readers) {
    if (reader.status === 'rejected') throw reader.reason;
  }
  if (writerResult.status === 'rejected') throw writerResult.reason;
  expect(writerResult.value).toMatchObject({ status: 0 });
  // The reads really overlapped the replacements, and saw them at once.
  expect(signatures.size).toBeGreaterThan(5);
  const after = await service.createPublicProof('nonce');
  expect(after.signature).not.toBe(before.signature);
});
