import { describe, expect, test } from 'vitest';
import {
  changedTransferPathsSince,
  decideOrchestrationTransferScope,
  isOrchestrationTransferInput,
  isPackageJsonScriptsOnlyChange,
  runOrchestrationTransferGate,
} from '../check-prepush-orchestration-transfer.mjs';

describe('orchestration transfer pre-push scope', () => {
  test('requires the recorder and the full measured runtime closure', () => {
    for (const path of [
      'scripts/lib/transfer-capture-barrier.ts',
      'scripts/lib/transfer-capture-progress.ts',
      'scripts/lib/liveness-scale.mjs',
      'src-server/__test-utils__/http-transfer-recorder.ts',
      'src-server/providers/adapters/station-agent-adapter.ts',
      'src-server/routes/orchestration/orchestration.ts',
      'packages/sdk/src/client/http.ts',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'patches/dependency.patch',
    ])
      expect(isOrchestrationTransferInput(path)).toBe(true);
  });

  test('includes renamed and deleted input paths, and fails closed for unknown base', () => {
    const paths = changedTransferPathsSince('base', (() =>
      [
        'R100',
        'src-server/__test-utils__/http-transfer-recorder.ts',
        'docs/recorder-moved.md',
        'D',
        'scripts/orchestration-transfer-capture.ts',
      ].join('\0')) as any);
    expect(paths).toContain(
      'src-server/__test-utils__/http-transfer-recorder.ts',
    );
    expect(paths).toContain('scripts/orchestration-transfer-capture.ts');
    expect(
      decideOrchestrationTransferScope({
        baseSha: 'a'.repeat(40),
        changedPaths: paths,
      }).run,
    ).toBe(true);
    expect(
      decideOrchestrationTransferScope({ baseSha: '', changedPaths: [] }).run,
    ).toBe(true);
    expect(
      decideOrchestrationTransferScope({
        baseSha: 'a'.repeat(40),
        changedPaths: ['docs/guide.md'],
      }).run,
    ).toBe(false);
  });

  test('launches the gate with Node, hides Windows windows, and propagates failure', () => {
    const spawn = (command: string, args: string[], options: unknown) => {
      expect(command).toBe(process.execPath);
      expect(args).toEqual([
        'scripts/orchestration-transfer-gate.mjs',
        '--pre-push-verdict',
      ]);
      expect(options).toEqual({ stdio: 'inherit', windowsHide: true });
      return { status: 17 };
    };
    expect(runOrchestrationTransferGate(spawn as never)).toBe(17);
    expect(() =>
      runOrchestrationTransferGate((() => ({
        status: null,
        signal: 'SIGTERM',
      })) as never),
    ).toThrow('Orchestration transfer did not complete: SIGTERM');
    expect(() =>
      runOrchestrationTransferGate((() => ({
        status: null,
        error: new Error('gate could not start'),
      })) as never),
    ).toThrow('gate could not start');
  });

  test('excludes test files and docs under runtime prefixes (Lane A regression)', () => {
    const laneAFiles = [
      'src-server/runtime/conversation/__tests__/runtime-event-log.test.ts',
      '.github/labels.json',
      'scripts/main-guardian-incident.mjs',
      'src-server/services/projects/repository-provider-catalog.ts',
    ];
    for (const file of [
      ...laneAFiles,
      'src-server/providers/__tests__/claude-adapter.test.ts',
      'src-server/services/orchestration/event-bus.spec.ts',
      'src-server/routes/orchestration/README.md',
      'packages/sdk/src/client/http.test.ts',
    ]) {
      expect(isOrchestrationTransferInput(file), file).toBe(false);
    }
    expect(
      decideOrchestrationTransferScope({
        baseSha: 'a'.repeat(40),
        changedPaths: laneAFiles,
      }),
    ).toEqual({
      run: false,
      reason: 'this push changes no orchestration transfer input',
    });
    // Transfer capture fixtures under __test-utils__ remain measured inputs.
    expect(
      isOrchestrationTransferInput(
        'src-server/__test-utils__/orchestration-transfer-scenario.ts',
      ),
    ).toBe(true);
    expect(
      isOrchestrationTransferInput(
        'src-server/__test-utils__/http-transfer-recorder.ts',
      ),
    ).toBe(true);
  });

  test('ignores scripts-only package.json edits while failing closed on dependency or read errors', () => {
    const basePkg = JSON.stringify({
      name: 'station',
      scripts: { 'test:focused': 'old' },
      dependencies: { hono: '^4.0.0' },
    });
    const scriptsOnlyPkg = JSON.stringify({
      name: 'station',
      scripts: { 'test:focused': 'new' },
      dependencies: { hono: '^4.0.0' },
    });
    const depChangedPkg = JSON.stringify({
      name: 'station',
      scripts: { 'test:focused': 'old' },
      dependencies: { hono: '^4.1.0' },
    });

    const mockGit = (targetText: string) => (_cmd: string, args: string[]) =>
      args[1].startsWith('base:') ? basePkg : targetText;

    expect(
      isPackageJsonScriptsOnlyChange({
        baseSha: 'base',
        targets: ['head'],
        run: mockGit(scriptsOnlyPkg) as never,
      }),
    ).toBe(true);
    expect(
      isPackageJsonScriptsOnlyChange({
        baseSha: 'base',
        targets: ['head'],
        run: mockGit(depChangedPkg) as never,
      }),
    ).toBe(false);
    expect(
      isPackageJsonScriptsOnlyChange({
        baseSha: 'base',
        targets: ['head'],
        run: (() => {
          throw new Error('git failed');
        }) as never,
      }),
    ).toBe(false);

    expect(
      decideOrchestrationTransferScope({
        baseSha: 'a'.repeat(40),
        changedPaths: ['package.json'],
        packageJsonScriptsOnly: true,
      }).run,
    ).toBe(false);
    expect(
      decideOrchestrationTransferScope({
        baseSha: 'a'.repeat(40),
        changedPaths: ['package.json'],
        packageJsonScriptsOnly: false,
      }).run,
    ).toBe(true);
  });
});
