/**
 * An added engine is started through the Windows launcher reader. Without it
 * every engine npm installs fails there with `spawn EINVAL`. The reader is
 * stood in for, so the engine's start is what runs, on every host.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const reader = vi.hoisted(() => ({
  cliInvocation: vi.fn((command: string, args: readonly string[]) => ({
    command,
    args: [...args],
  })),
}));
vi.mock('../../../providers/auth/windows-cli-invocation.js', () => reader);

import { ACPProcess } from '../acp-process.js';

const temp = trackTempDirs();

test('starts the program behind the launcher, with the engine’s own arguments', async () => {
  const dir = temp('acp-windows-launcher-');
  const script = join(dir, 'engine.js');
  const started = join(dir, 'started');
  writeFileSync(
    script,
    'require("node:fs").writeFileSync(process.argv[2], process.argv.slice(3).join(" "));\n',
  );
  reader.cliInvocation.mockImplementation((_command, args) => ({
    command: process.execPath,
    args: [script, started, ...args],
  }));
  const acp = new ACPProcess({
    // The launcher itself could not be started here either.
    command: script,
    args: ['acp', '--fixture'],
    cwd: dir,
    createClient: () => ({}) as never,
    resolveCommand: async () => script,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  await expect(acp.start()).rejects.toThrow();
  await acp.destroy();
  expect(reader.cliInvocation).toHaveBeenCalledWith(script, [
    'acp',
    '--fixture',
  ]);
  await vi.waitFor(() => expect(existsSync(started)).toBe(true));
});
