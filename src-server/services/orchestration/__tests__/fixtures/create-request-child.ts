import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { WorktreeProvisioningService } from '../../../projects/worktree-provisioning-service.js';
import {
  CreateRequestClaims,
  markCreateRequestStarting,
  recordCreateRequestStartResult,
} from '../../create-request-claims.js';

const [home, cut] = process.argv.slice(2);
await new CreateRequestClaims(home).run(
  {
    kind: cut === 'provisioned' ? 'delegation' : 'foreground',
    principal: undefined,
    authority: sessionReadAuthorityFromRequest(
      'operator',
      undefined,
      undefined,
    ),
    sessionId:
      cut === 'starting' || cut === 'provisioned'
        ? undefined
        : 'resumed-session',
    requestKey: 'crash-key',
    intent: { message: 'original input' },
    hasSessionStartRecord: () => false,
  },
  async (id) => {
    if (cut === 'provisioned') {
      const metadata = await new WorktreeProvisioningService().provision({
        repoPath: join(home, 'repo'),
        threadId: id,
        providerKind: 'codex',
        isolation: { mode: 'worktree' },
      });
      if (!metadata)
        throw new Error('Crash fixture failed to provision its worktree');
    } else if (cut !== 'reserved') await markCreateRequestStarting(id);
    if (cut === 'rejected')
      await recordCreateRequestStartResult(id, 'rejected');
    process.stdout.write('READY\n');
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    throw new Error('Crash fixture was not killed');
  },
);
