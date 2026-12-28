import type { GitHubToolView } from '@kontourai/station-contracts/github-tool';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { findCliBinaryAsync } from '../../providers/auth/cli-auth.js';
import { mayRunCommandsOnHost } from '../../security/coding-authority.js';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import type { Installations } from '../../services/engines/installations.js';
import {
  GITHUB_TOOL,
  type GitHubTool,
} from '../../services/setup/github-tool.js';
import { isStationsGitHubTool } from '../../services/setup/station-tools.js';

const numberRequest = z.object({ number: z.string().min(1).max(64) }).strict();

/**
 * Fetching GitHub's own tool where it is missing: only for the Station
 * operator in person, who may also run commands on this computer.
 */
export function createGitHubToolRoutes({
  tool,
  installations,
  current,
  find = () => findCliBinaryAsync('gh'),
}: {
  tool: GitHubTool;
  installations: Installations;
  /** Whether this request's credential still stands. */
  current: (request: Request) => boolean;
  find?: () => Promise<string | null>;
}) {
  const app = new Hono();
  const allowed = (c: Context) =>
    current(c.req.raw) &&
    stationControlRequestAuthority(c.req.raw)?.kind !== 'caller' &&
    isOperatorActingInPerson(c.req.raw) &&
    mayRunCommandsOnHost(c.req.raw, grantedPairingScope(c));
  const refused = (c: Context) =>
    c.json(
      {
        success: false,
        code: 'operator_only',
        error: 'Complete this step from the Station operator’s device.',
      },
      403,
    );
  const view = async (): Promise<GitHubToolView> => {
    const [file, now] = await Promise.all([find(), installations.read()]);
    const active = installations.isActive();
    const ours = now.tool?.id === GITHUB_TOOL.id;
    return {
      ...(file
        ? { found: isStationsGitHubTool(file) ? 'station' : 'person' }
        : {}),
      version: tool.version,
      ...(tool.build ? { bytes: tool.build.bytes } : {}),
      number: now.number,
      ...(active && ours ? { received: tool.progress ?? 0 } : {}),
      ...(active && ours && now.state === 'ending' ? { ending: true } : {}),
      ...(active && !ours && now.tool ? { other: now.tool.name } : {}),
      ...(!active && tool.failure ? { failure: tool.failure } : {}),
    };
  };
  const answer = async (c: Context) =>
    c.json({ success: true, data: await view() });
  const conflict = async (c: Context, code: string, error: string) =>
    c.json({ success: false, code, error, data: await view() }, 409);
  const numberOf = async (c: Context) =>
    numberRequest.safeParse(await c.req.json().catch(() => null)).data?.number;

  app.get('/', async (c) => {
    if (!allowed(c)) return refused(c);
    return answer(c);
  });

  app.post('/', async (c) => {
    if (!allowed(c)) return refused(c);
    const number = (await numberOf(c)) ?? '';
    const now = await installations.read();
    const active = installations.isActive();
    // It is there by now, or a second press joins the first.
    if ((await find()) || (active && now.tool?.id === GITHUB_TOOL.id))
      return answer(c);
    if (active && now.tool)
      return conflict(
        c,
        'installation-running',
        `${now.tool.name} is being installed. Wait for it to finish.`,
      );
    if (!tool.build)
      return conflict(
        c,
        'no-build',
        'GitHub has no build of its tool for this computer.',
      );
    const accepted = await installations.download(number, {
      tool: GITHUB_TOOL,
      allowed: () => allowed(c),
      run: (signal) => tool.fetch(signal),
    });
    return accepted
      ? answer(c)
      : conflict(
          c,
          'installation-changed',
          'Something changed meanwhile. Choose Set up GitHub again.',
        );
  });

  app.delete('/', async (c) => {
    if (!allowed(c)) return refused(c);
    const number = (await numberOf(c)) ?? '';
    return (await installations.stop(number, () => allowed(c)))
      ? answer(c)
      : conflict(c, 'installation-changed', 'This is how it stands by now.');
  });

  return app;
}
