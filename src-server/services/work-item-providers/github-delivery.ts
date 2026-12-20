import type {
  WorkItemCanonicalStatus,
  WorkItemMutationRequest,
} from '@kontourai/flow-agents';
import { parseGitHubWorkItemRef } from '@kontourai/station-contracts/work-item-provider';
import { z } from 'zod/v3';
import { execGitContextCommand } from '../../utils/git-exec.js';
import type { TrackerAuthority } from './tracker-delivery.js';

const selection = {
  filters: {
    issue_state: 'open' as const,
    include_labels: [],
    ready_statuses: [],
    exclude_statuses: [],
  },
  wip_policy: { prefer_finishing_active_work: true, active_statuses: [] },
};

const identity = z.object({
  login: z.string().min(1),
  id: z.number().int().positive(),
});
const commands = z.object({
  status: z.literal('rendered'),
  gh_commands: z.array(z.array(z.string())).length(1),
});

export async function githubDelivery(
  scope: TrackerAuthority,
  ref: string,
  repository: { owner: string; name: string },
  run: typeof execGitContextCommand = execGitContextCommand,
) {
  const parsed = parseGitHubWorkItemRef(ref);
  const repo = {
    owner: repository.owner.toLowerCase(),
    name: repository.name.toLowerCase(),
  };
  if (!parsed || parsed.owner !== repo.owner || parsed.repo !== repo.name)
    throw new Error('Project origin changed.');
  const command = async (args: string[]) => {
    if (!scope.current()) throw new Error('Authority changed.');
    const { stdout } = await run('gh', args, {
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
      windowsHide: true,
      signal: scope.signal,
      env: {
        GH_HOST: 'github.com',
        GH_PROMPT_DISABLED: '1',
        GH_NO_UPDATE_NOTIFIER: '1',
        GH_PAGER: '',
      },
    });
    return stdout;
  };
  const get = async (path: string): Promise<unknown> =>
    JSON.parse(await command(['api', '--hostname', 'github.com', path]));
  const account = async () => identity.parse(await get('user'));
  const person = await account();
  const slug = `${repo.owner}/${repo.name}`;
  const info = z
    .object({
      full_name: z.string(),
      archived: z.literal(false),
      has_issues: z.literal(true),
      permissions: z.object({
        push: z.boolean(),
        triage: z.boolean().optional(),
      }),
    })
    .parse(await get(`repos/${slug}`));
  if (info.full_name.toLowerCase() !== slug)
    throw new Error('Repository changed.');
  const { observeGithubWorkItem, createGithubMutationRenderer } = await import(
    '@kontourai/flow-agents'
  );
  async function observe(to_status?: WorkItemCanonicalStatus) {
    return observeGithubWorkItem(
      {
        settings: {
          work_item_provider: {
            kind: 'github',
            role: 'WorkItemProvider',
            repo,
            capabilities: ['issues', 'labels', 'comments'],
          },
          board_provider: {
            kind: 'github',
            role: 'BoardProvider',
            repo,
            board: { type: 'github_project', number: 0 },
            capabilities: [],
          },
          selection,
          mutation_policy: {
            conflict_policy: 'provider_wins_with_staleness_detection',
            status_transition_target: 'labels',
            supported_operations: ['status_transition', 'comment'],
          },
        },
        signal: scope.signal,
        work_item_ref: { id: ref },
        to_status,
      },
      (request) => {
        if (request.method !== 'GET') throw new Error('Unexpected board read.');
        return get(request.path);
      },
    );
  }
  const observed = await observe();
  if (
    observed.status !== 'observed' ||
    observed.item.source_provider.state !== 'OPEN'
  )
    throw new Error('Open GitHub issue required.');
  return {
    mayEdit: info.permissions.push || info.permissions.triage === true,
    actor: `@${person.login}`,
    actorId: String(person.id),
    observed,
    current: scope.current,
    async hasStatusLabel(to: WorkItemCanonicalStatus) {
      const label = `status:${to}`;
      const exact = await get(
        `repos/${slug}/labels/${encodeURIComponent(label)}`,
      ).catch(() => undefined);
      return z.object({ name: z.literal(label) }).safeParse(exact).success;
    },
    async prepare(input: WorkItemMutationRequest) {
      const rendered = await createGithubMutationRenderer().mutate(input, {
        observed: observed.observed,
        providerTarget: observed.target,
      });
      const [argv] = commands.parse(rendered).gh_commands;
      if (
        argv[0] !== 'issue' ||
        argv[1] !== (input.operation === 'comment' ? 'comment' : 'edit') ||
        argv[2] !== String(parsed?.number) ||
        argv[3] !== '--repo' ||
        argv[4] !== slug ||
        (input.operation === 'comment'
          ? argv.length !== 7 ||
            argv[5] !== '--body' ||
            !argv[6].endsWith(`\n${input.payload.body}`)
          : input.operation !== 'status_transition' ||
            argv.length !== 9 ||
            argv[5] !== '--remove-label' ||
            argv[6] !== `status:${input.base.status}` ||
            argv[7] !== '--add-label' ||
            argv[8] !== `status:${input.payload.to_status}`)
      )
        throw new Error('Wrong GitHub target.');
      return async () => {
        // Flow label plans are advisory. Check the issue again after the
        // potentially slow gate and kept-PR reads, before invoking gh.
        const latest = await observe();
        if (
          latest.status !== 'observed' ||
          latest.item.source_provider.state !== 'OPEN' ||
          latest.item.source_provider.node_id !==
            observed.item.source_provider.node_id ||
          latest.observed.status !== observed.observed.status ||
          !latest.supported_operations.some((op) => op === input.operation)
        )
          return 'rejected' as const;
        const viewer = await account().catch(() => undefined);
        if (!viewer || viewer.id !== person.id || viewer.login !== person.login)
          return 'rejected' as const;
        const out = await command(argv).catch(() => undefined);
        if (input.operation === 'comment') {
          const issue = `repos/${slug}/issues/${argv[2]}`;
          const url =
            out && URL.canParse(out.trim()) ? new URL(out.trim()) : undefined;
          if (
            url?.origin === 'https://github.com' &&
            url.pathname.toLowerCase() === `/${slug}/issues/${argv[2]}` &&
            /^#issuecomment-\d+$/.test(url.hash)
          )
            return 'succeeded' as const;
          // A timed-out write can still have landed. Accept only this actor's
          // exact rendered body (including Flow's idempotency marker).
          const comments = z
            .array(
              z.object({
                body: z.string(),
                user: z.object({ id: z.number() }).nullable(),
              }),
            )
            .max(100)
            .parse(await get(`${issue}/comments?per_page=100`));
          return comments.some(
            (row) => row.user?.id === person.id && row.body === argv[6],
          )
            ? ('succeeded' as const)
            : ('ambiguous' as const);
        }
        const after = await observe();
        return input.operation === 'status_transition' &&
          after.status === 'observed' &&
          after.item.source_provider.node_id ===
            observed.item.source_provider.node_id &&
          after.observed.status === input.payload.to_status
          ? ('succeeded' as const)
          : ('ambiguous' as const);
      };
    },
  };
}
