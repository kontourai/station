import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { gitPath } from '../../../__test-utils__/git-path.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGit } from '../../../utils/git-exec.js';
import { WorktreeProvisioningService } from '../../projects/worktree-provisioning-service.js';
import { CreateRequestClaims } from '../create-request-claims.js';

const temp = trackTempDirs();
afterEach(() => vi.useRealTimers());
test.each(
  [
    { cut: 'reserved', age: 0 },
    { cut: 'reserved', age: 210 * 24 * 60 * 60 * 1000 },
    { cut: 'starting', age: 0 },
    { cut: 'rejected', age: 0 },
  ]
    .flatMap((row) =>
      row.cut === 'starting'
        ? [{ ...row, changed: true }]
        : [false, true].map((changed) => ({ ...row, changed })),
    )
    .concat({ cut: 'provisioned', age: 0, changed: false }),
)(
  'SIGKILL after $cut (age=$age, changed=$changed): input conflicts while live and reclaims only after an unmarked owner dies',
  async ({ cut, age, changed }) => {
    const home = temp('create-owner-crash-');
    const kind =
      cut === 'provisioned' ? ('delegation' as const) : ('foreground' as const);
    const repoPath = join(home, 'repo');
    const git = async (...args: string[]) =>
      (await execGit(args, { cwd: repoPath })).stdout;
    if (cut === 'provisioned') {
      mkdirSync(repoPath);
      await git('init', '--quiet');
      await git(
        '-c',
        'user.name=Station Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-m',
        'base',
      );
    }
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        resolve(
          'src-server/services/orchestration/__tests__/fixtures/create-request-child.ts',
        ),
        home,
        cut,
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          STATION_HOME: home,
          STATION_INSTANCE: 'create-claim-crash-fixture',
        },
      },
    );
    const exit = once(child, 'exit');
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    try {
      await new Promise<void>((yes, no) => {
        const timeout = setTimeout(
          () => no(new Error(`Owner did not reach cut: ${stderr}`)),
          10_000,
        );
        child.stdout.on('data', (chunk) => {
          if (String(chunk).includes('READY')) {
            clearTimeout(timeout);
            yes();
          }
        });
        child.once('exit', () => {
          clearTimeout(timeout);
          no(new Error(`Owner exited before cut: ${stderr}`));
        });
        child.once('error', (error) => {
          clearTimeout(timeout);
          no(error);
        });
      });
      const effect = vi.fn(async (sessionId: string, canAdopt: boolean) => {
        if (cut === 'provisioned') {
          expect(canAdopt).toBe(true);
          const worktrees = await git('worktree', 'list', '--porcelain');
          const adopted = await new WorktreeProvisioningService().provision({
            repoPath,
            threadId: sessionId,
            providerKind: 'codex',
            isolation: { mode: 'worktree' },
            adoptUnstartedWorktree: canAdopt ? true : undefined,
          });
          expect(adopted).not.toBeNull();
          expect(worktrees).toContain(`worktree ${gitPath(adopted!.path)}`);
          expect(await git('worktree', 'list', '--porcelain')).toBe(worktrees);
        }
        return {
          ...(cut === 'provisioned'
            ? {
                taskId: sessionId,
                currentSessionId: sessionId,
                status: 'dispatched' as const,
                turnId: 'original-provider-turn',
              }
            : {}),
          conversationId: sessionId,
          sessionId,
          providerTurnId: 'original-provider-turn',
          target: { kind: 'agent' as const, id: agentId('agent') },
          resolution: {
            schemaVersion: 'station.execution-resolution/v1' as const,
            resolvedAt: '2026-11-01T00:00:00Z',
            environmentId: environmentId('station'),
            agentId: agentId('agent'),
            engine: { kind: 'station' as const },
            provider: 'station-agent' as const,
            modelLaunchPlan: {
              kind: 'engine-selected' as const,
              evidence: 'adapter-declared' as const,
            },
          },
        };
      });
      await expect(
        new CreateRequestClaims(home).run(
          {
            kind,
            principal: undefined,
            authority: sessionReadAuthorityFromRequest(
              'operator',
              undefined,
              undefined,
            ),
            requestKey: 'crash-key',
            intent: { message: 'changed input' },
            hasSessionStartRecord: () => false,
          },
          effect,
        ),
      ).rejects.toMatchObject({ code: 'create_request_conflict' });
      expect(effect).not.toHaveBeenCalled();
      child.kill('SIGKILL');
      await exit;
      if (age) {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + age);
      }
      const retryWithInput = new CreateRequestClaims(home).run(
        {
          kind,
          principal: undefined,
          authority: sessionReadAuthorityFromRequest(
            'operator',
            undefined,
            undefined,
          ),
          requestKey: 'crash-key',
          intent: { message: changed ? 'changed input' : 'original input' },
          hasSessionStartRecord: () => false,
        },
        effect,
      );
      if (cut === 'starting') {
        await expect(retryWithInput).rejects.toMatchObject({
          code: 'create_request_conflict',
        });
        expect(effect).not.toHaveBeenCalled();
      } else {
        await expect(retryWithInput).resolves.toMatchObject({
          providerTurnId: 'original-provider-turn',
        });
        expect(effect).toHaveBeenCalledOnce();
        return;
      }
      const retry = new CreateRequestClaims(home).run(
        {
          kind,
          principal: undefined,
          authority: sessionReadAuthorityFromRequest(
            'operator',
            undefined,
            undefined,
          ),
          requestKey: 'crash-key',
          intent: { message: 'original input' },
          hasSessionStartRecord: () => cut !== 'starting',
        },
        effect,
      );
      if (cut !== 'starting') {
        await expect(retry).resolves.toMatchObject({
          providerTurnId: 'original-provider-turn',
        });
        expect(effect).toHaveBeenCalledTimes(1);
      } else {
        await expect(retry).rejects.toMatchObject({
          code: 'create_request_indeterminate',
          message: expect.stringContaining(
            'Station cannot automatically reconcile',
          ),
        });
        expect(effect).not.toHaveBeenCalled();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
      await exit;
    }
  },
);
