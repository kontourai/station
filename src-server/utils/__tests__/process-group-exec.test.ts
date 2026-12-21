import { type ChildProcess, execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { killProcessTree } from '../process-group-exec.js';

vi.mock('node:child_process', { spy: true });
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  vi.mocked(execFile).mockClear();
  vi.mocked(execFile).mockImplementation(() => ({}) as ChildProcess);
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function child(overrides: Partial<ChildProcess> = {}): ChildProcess {
  return {
    pid: 41,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    ...overrides,
  } as ChildProcess;
}

test('Windows uses absolute System32 taskkill with a validated PID and no shell', () => {
  vi.stubEnv('SystemRoot', 'D:\\Windows');
  killProcessTree(child());
  const calls = vi.mocked(execFile).mock.calls;
  expect(calls).toHaveLength(1);
  expect(win32.isAbsolute(calls[0]![0])).toBe(true);
  expect(calls[0]).toEqual([
    'D:\\Windows\\System32\\taskkill.exe',
    ['/PID', '41', '/T', '/F'],
    { windowsHide: true, shell: false },
    expect.any(Function),
  ]);
});

test.each([
  { exitCode: 0 },
  { signalCode: 'SIGTERM' as const },
  { pid: 9.5 },
  { pid: 0 },
])(
  'Windows does not signal an exited handle or invalid PID %j',
  (overrides) => {
    const process = child(overrides);
    killProcessTree(process);
    expect(execFile).not.toHaveBeenCalled();
    expect(process.kill).not.toHaveBeenCalled();
  },
);
