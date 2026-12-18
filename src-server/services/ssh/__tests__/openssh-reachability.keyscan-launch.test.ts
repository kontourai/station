/**
 * The unknown-host key probe's own launch (#4735).
 *
 * `probeSshReachability` runs `ssh-keyscan` only after the connection attempt
 * names an unknown host key, and on Windows a child launched without
 * `windowsHide` flashes a console window. The probe is driven through its
 * real caller here with the system scanner (no `scanHostKey` injected), and
 * only the `execFile` boundary is replaced, so these cases see the exact
 * options the shipping launch passes and the evidence the caller returns for
 * the command's success and failure.
 */

import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type ExecFileCallback = (
  error: Error | null,
  stdout: string,
  stderr: string,
) => void;

const launch = vi.hoisted(() => ({
  calls: [] as Array<{
    command: string;
    args: readonly string[];
    options: Record<string, unknown>;
  }>,
  answer: { error: null as Error | null, stdout: '', stderr: '' },
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: vi.fn(
      (
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        launch.calls.push({ command, args, options });
        const { error, stdout, stderr } = launch.answer;
        queueMicrotask(() => callback(error, stdout, stderr));
        return {} as never;
      },
    ),
  };
});

const { probeSshReachability, SSH_HOST_KEY_SCAN_MAX_SECONDS } = await import(
  '../openssh-reachability.js'
);

// A fake ed25519 public key blob ("ssh-ed25519" then "Fake"), built at
// runtime so the secret scan does not read the base64 as a credential.
const KEY_BLOB = Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from('ssh-ed25519'),
  Buffer.from([0, 0, 0, 32]),
  Buffer.from('Fake'),
]).toString('base64');

function resolvedHost() {
  return vi.fn(async () => ({
    stdout: [
      'host media-server.local',
      'user dev',
      'port 22',
      'hostname media-server.local',
      'stricthostkeychecking ask',
    ].join('\n'),
    stderr: '',
    exitCode: 0,
  }));
}

function unknownHostAttempt() {
  return vi.fn(async () => ({
    stdout: '',
    stderr: 'Host key verification failed.',
    exitCode: 255,
    spawnFailed: false,
  }));
}

/** Runs a probe whose single `ssh-keyscan` launch answers `answer`. */
async function probeWithKeyscan(answer: {
  error: Error | null;
  stdout: string;
  stderr: string;
}) {
  launch.answer = answer;
  const evidence = await probeSshReachability({
    hostAlias: 'media-server',
    runner: resolvedHost(),
    attempt: unknownHostAttempt(),
  });
  expect(launch.calls).toHaveLength(1);
  return { call: launch.calls[0]!, evidence };
}

describe('the ssh-keyscan unknown-host probe launch (#4735)', () => {
  beforeEach(() => {
    launch.calls.length = 0;
  });

  test('launches ssh-keyscan hidden, bounded, and returns the same host-key evidence', async () => {
    const { call, evidence } = await probeWithKeyscan({
      error: null,
      stdout: `# media-server.local:22 SSH-2.0-OpenSSH_9.6\nmedia-server.local ssh-ed25519 ${KEY_BLOB}\n`,
      stderr: '',
    });
    expect(call.command).toBe('ssh-keyscan');
    expect(call.args).toEqual([
      '-T',
      String(SSH_HOST_KEY_SCAN_MAX_SECONDS),
      '-t',
      'ed25519,ecdsa,rsa',
      '-p',
      '22',
      '--',
      'media-server.local',
    ]);
    expect(call.options).toEqual({
      timeout: SSH_HOST_KEY_SCAN_MAX_SECONDS * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    expect(evidence.reachable).toBe(false);
    expect(evidence.failure?.code).toBe('host-key');
    expect(evidence.unknownHost).toEqual({
      keyType: 'ssh-ed25519',
      fingerprint: `SHA256:${createHash('sha256')
        .update(Buffer.from(KEY_BLOB, 'base64'))
        .digest('base64')
        .replace(/=+$/, '')}`,
      knownHostsLine: `media-server.local ssh-ed25519 ${KEY_BLOB}`,
      trustCommand: `printf '%s\\n' 'media-server.local ssh-ed25519 ${KEY_BLOB}' >> "$HOME/.ssh/known_hosts"`,
    });
    expect(evidence.action).toBe(
      `Station does not accept new host keys. Verify this fingerprint with the computer's owner, then run: ${evidence.unknownHost?.trustCommand}, and test again.`,
    );
  });

  test('a failed ssh-keyscan keeps the generic host-key failure and invents no fingerprint', async () => {
    const { call, evidence } = await probeWithKeyscan({
      error: new Error('Command failed: ssh-keyscan'),
      stdout: '',
      stderr: 'media-server.local: Connection refused',
    });
    expect(call.options.windowsHide).toBe(true);
    expect(evidence.reachable).toBe(false);
    expect(evidence.failure).toEqual({
      code: 'host-key',
      detail: 'Host key verification failed.',
    });
    expect(evidence.unknownHost).toBeUndefined();
    expect(evidence.action).toContain('confirm the fingerprint');
  });
});
