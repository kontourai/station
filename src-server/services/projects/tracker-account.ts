import { createHash, randomUUID } from 'node:crypto';
import type { TrackerSettings, TrackerTransport } from '@kontourai/flow-agents';
import { TASK_STATUSES } from '@kontourai/station-contracts/task-graph';
import type {
  TrackerAccount,
  TrackerCommand,
} from '@kontourai/station-contracts/work-item-provider';
import { z } from 'zod/v3';

/** Only Station-authored guidance crosses the route. Provider and keyring failures stay private. */
export class TrackerError extends Error {
  constructor(readonly publicMessage: string) {
    super(publicMessage);
  }
}
const text = z.string().trim().min(1).max(256);
const provider = z.enum(['linear', 'jira']);
const command = <T extends z.ZodRawShape>(fields: T) =>
  z.object({ provider, ...fields }).strict();
const slug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const credentials = {
  owner: text.toLowerCase(),
  board: text.toUpperCase().regex(/^[A-Z][A-Z0-9_]{0,31}$/),
  email: text.email().optional(),
  token: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
};
// Build the request schema at boot without loading Flow Agents.
const trackerStatus = z.enum(TASK_STATUSES).exclude(['triage', 'canceled']);
const preferences = {
  comments: z.boolean(),
  statuses: z.record(trackerStatus, text),
  stationOrigin: z
    .string()
    .max(400)
    .url()
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === value;
      } catch {
        return false;
      }
    })
    .optional(),
};
export const trackerCommand = z.discriminatedUnion('op', [
  command({ op: z.literal('connect'), ...credentials }),
  command({ op: z.literal('disconnect') }),
  command({ op: z.literal('account') }),
  command({ op: z.literal('configure'), account: text, ...preferences }),
  command({
    op: z.literal('search'),
    query: z.string().trim().max(160),
    cursor: z.string().min(1).max(8192).optional(),
  }),
  command({ op: z.literal('preview'), issue: text }),
  command({ op: z.literal('import'), issue: text, review: text }),
  command({ op: z.literal('task'), taskId: text }),
  command({ op: z.literal('send'), taskId: text, review: text, action: text }),
]);
const binding = z.object({
  provider,
  ...credentials,
  ...preferences,
  account: text,
  actorId: text,
  boardId: text,
});
type Binding = z.infer<typeof binding>;
type Login = Extract<TrackerCommand, { op: 'connect' }> | Binding;
export async function trackerKey(scope: string) {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  const key = new AsyncEntry(
    'io.kontourai.station.tracker',
    createHash('sha256').update(scope).digest('hex'),
    { linux: { store: 'secret-service' } },
  );
  return {
    read: () => key.getPassword(AbortSignal.timeout(15000)),
    write: (value: string) =>
      key.setPassword(value, AbortSignal.timeout(15000)),
    remove: () => key.deleteCredential(AbortSignal.timeout(15000)),
  };
}
async function boundedJson(response: Response) {
  if (!response.body || response.status === 204) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 4_194_304) {
      await reader.cancel();
      throw new TrackerError('Tracker response too large. Narrow your search.');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
function network(
  login: Login,
  send: typeof fetch,
  signal: AbortSignal,
): TrackerTransport {
  const { provider, owner, email, token } = login;
  const linear = provider === 'linear';
  if (
    linear
      ? !slug.test(owner)
      : !email ||
        !owner.endsWith('.atlassian.net') ||
        !slug.test(owner.slice(0, -'.atlassian.net'.length))
  )
    throw new TrackerError(
      'Use a Linear workspace slug or a Jira Cloud site such as acme.atlassian.net and your email.',
    );
  const base = linear
    ? 'https://api.linear.app/graphql'
    : `https://${owner}/rest/api/3/`;
  return async ({ method, url, body }, cancel) => {
    if (
      (linear ? url !== base : !url.startsWith(base)) ||
      new URL(url).href !== url
    )
      throw new TrackerError('Unexpected tracker destination.');
    const response = await send(url, {
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(12000),
        ...(cancel ? [cancel] : []),
      ]),
      method,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: linear
          ? token
          : `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status, body: null };
    }
    return { status: response.status, body: await boundedJson(response) };
  };
}

const state = z.object({ id: text, name: text });
const linearIdentity = z.object({
  errors: z.never().optional(),
  data: z.object({
    viewer: state,
    organization: z.object({ urlKey: text }),
    teams: z.object({
      nodes: z
        .array(
          z.object({
            id: text,
            key: text,
            states: z.object({
              nodes: z.array(state),
              pageInfo: z.object({ hasNextPage: z.literal(false) }),
            }),
          }),
        )
        .length(1),
    }),
  }),
});
async function identify(login: Login, transport: TrackerTransport) {
  const { owner, board } = login;
  if (login.provider === 'linear') {
    const reply = await transport({
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      body: {
        query:
          'query StationAccount($key: String!) { viewer { id name } organization { urlKey } teams(first: 2, filter: {key: {eq: $key}}) { nodes { id key states(first: 100) { nodes { id name } pageInfo { hasNextPage } } } } }',
        variables: { key: board },
      },
    });
    const { data } = linearIdentity.parse(reply.body);
    const team = data.teams.nodes[0]!;
    if (data.organization.urlKey !== owner || team.key !== board)
      throw new TrackerError('Workspace or team mismatch.');
    return {
      actor: data.viewer.name,
      actorId: data.viewer.id,
      boardId: team.id,
      states: team.states.nodes,
    };
  }
  const get = (path: string) =>
    transport({ method: 'GET', url: `https://${owner}/rest/api/3/${path}` });
  const [user, project, types] = await Promise.all([
    get('myself'),
    get(`project/${board}`),
    get(`project/${board}/statuses`),
  ]);
  const person = z
    .object({ accountId: text, displayName: text, active: z.literal(true) })
    .parse(user.body);
  const info = z
    .object({ id: text, key: z.literal(board) })
    .parse(project.body);
  const states = z
    .array(z.object({ statuses: z.array(state) }))
    .parse(types.body)
    .flatMap((t) => t.statuses);
  return {
    actor: person.displayName,
    actorId: person.accountId,
    boardId: info.id,
    states: [...new Map(states.map((s) => [s.id, s])).values()],
  };
}

export async function openTracker(input: {
  command: TrackerCommand;
  key: Awaited<ReturnType<typeof trackerKey>>;
  current: () => boolean;
  send: typeof fetch;
  signal: AbortSignal;
}) {
  const { command: c, key, current } = input;
  const raw = await key.read();
  if (!current()) throw new TrackerError('Station changed.');
  if (c.op === 'disconnect') {
    if (raw && !(await key.remove()))
      throw new TrackerError('Could not remove the saved account.');
    return;
  }
  if (!raw && c.op !== 'connect') {
    if (c.op === 'account') return;
    throw new TrackerError('Connect this tracker in Project Tasks first.');
  }
  if (raw && c.op === 'connect')
    throw new TrackerError('Disconnect the previous account first.');
  const login = c.op === 'connect' ? c : binding.parse(JSON.parse(raw!));
  if (login.provider !== c.provider)
    throw new TrackerError('Account mismatch.');
  const transport = network(login, input.send, input.signal);
  const identity = await identify(login, transport);
  const { owner, board, provider, token, email } = login;
  let saved: Binding =
    'account' in login
      ? login
      : {
          owner,
          board,
          provider,
          token,
          email,
          comments: false,
          statuses: {},
          account: randomUUID(),
          actorId: identity.actorId,
          boardId: identity.boardId,
        };
  if (saved.actorId !== identity.actorId || saved.boardId !== identity.boardId)
    throw new TrackerError(
      'The account or board changed. Reconnect before continuing.',
    );
  if (c.op === 'configure') {
    const ids = Object.values(c.statuses);
    if (
      saved.account !== c.account ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !identity.states.some((s) => s.id === id))
    )
      throw new TrackerError(
        'Choose a different current tracker state for each mapping.',
      );
    saved = {
      ...saved,
      account: randomUUID(),
      comments: c.comments,
      statuses: c.statuses,
      stationOrigin: c.stationOrigin,
    };
  }
  if (!current()) throw new TrackerError('Station changed.');
  if (c.op === 'connect' || c.op === 'configure')
    await key.write(JSON.stringify(saved));
  const { account, statuses, comments, stationOrigin } = saved;
  const view: TrackerAccount = {
    account,
    owner,
    board,
    actor: identity.actor,
    states: identity.states,
    statuses,
    comments,
    stationOrigin,
  };
  const map: TrackerSettings['status_map'] = {};
  for (const status of trackerStatus.options) {
    const id = statuses[status];
    if (id && identity.states.some((s) => s.id === id)) map[id] = status;
  }
  const settings: TrackerSettings = {
    ...(provider === 'linear'
      ? { kind: provider, workspace: owner, team: board }
      : { kind: provider, site: owner, project: board }),
    status_map: map,
    supported_operations: [],
    selection: {
      filters: {
        issue_state: 'all',
        include_labels: [],
        ready_statuses: [],
        exclude_statuses: [],
      },
      wip_policy: { prefer_finishing_active_work: false, active_statuses: [] },
    },
  };
  if (comments) settings.supported_operations?.push('comment');
  if (Object.keys(map).length)
    settings.supported_operations?.push('status_transition');
  const { createTrackerAdapters, trackerWorkItemRef } = await import(
    '@kontourai/flow-agents'
  );
  return {
    view,
    settings,
    reference: (issue: string) => trackerWorkItemRef(settings, issue),
    transport,
    adapter: createTrackerAdapters(settings, transport),
  };
}
