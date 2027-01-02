/**
 * What another Station may call here, and nothing else.
 *
 * A Station's connection holds "read" and "operate", which most routes ask
 * for, so a permission alone would open nearly all of them to it. This is the
 * list of what Stations really use. The sending side (the paired-chat tunnel)
 * and the receiving side (`station-connection-gate.ts`) read the same lines,
 * so one cannot drift from the other.
 *
 * Being listed is not being allowed: each handler still decides which chat,
 * work or file this connection may touch.
 *
 * Headers and body fields are not judged here either. Those that change what a
 * listed address does, and who holds them for a Station:
 * - another Station as the target (`environment`, `environmentId`): refused in
 *   `orchestration.ts`, so nothing is passed on to a third one;
 * - a folder: `working-directory-authority.ts`, and a Project's `cwd` stays
 *   inside its Project;
 * - approvals on `never`: `approval-authority.ts`. `auto` goes through;
 * - the kind of command: `isStationCommand` below;
 * - who began the work (`delegation`, `parentTaskId`): kept as a claim, which
 *   names a parent and decides nothing;
 * - `Last-Event-ID` on `/events`: where to go on in the one chat it names.
 * A new field of that sort needs its own rule in the handler.
 */
import {
  PAIRING_SCOPE_HOME_TRANSFER,
  PAIRING_SCOPE_INFERENCE_INVOKE,
  type PairingScope,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';

export type PeerChatBodyKind =
  | 'chat'
  | 'continue'
  | 'command'
  | 'inbox'
  | 'prepare'
  | 'reconcile'
  | 'upload'
  | 'empty';

export type PeerChatResponseKind = 'json' | 'content' | 'media' | 'events';

/**
 * Chats on a paired Station. Restoring a checkpoint is not one of them: it puts
 * back the whole folder, and so undoes what the owner or another chat changed
 * there since.
 */
interface PeerChatCall extends StationCall {
  response?: PeerChatResponseKind;
  body?: PeerChatBodyKind;
  localConversation?: boolean;
}

export const PEER_CHAT_CALLS: readonly PeerChatCall[] = [
  { method: 'GET', path: /^\/\.well-known\/station\/v1$/ },
  {
    method: 'GET',
    path: /^\/api\/(?:projects|agents|connections\/(?:agents|models))$/,
  },
  { method: 'GET', path: /^\/api\/agents\/[^/]+$/ },
  { method: 'GET', path: /^\/api\/settings\/managed-policy$/ },
  { method: 'GET', path: /^\/api\/conversations\/[^/]+\/open$/ },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/providers(?:\/[^/]+\/(?:commands|models))?$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/events$/,
    query: ['threadId'],
    // One chat's events, never everybody's.
    only: (query) => !!query.get('threadId'),
    response: 'events',
  },
  { method: 'GET', path: /^\/api\/orchestration\/sessions$/ },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/session-reads\/[^/]+\/turn-directory$/,
    query: ['cursor', 'turnLimit', 'includeCount'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/(?!read-model$)[^/]+$/,
    query: ['view', 'cursor', 'turnLimit'],
    // The whole session, as delegated work reads it, or a page of it. Any other
    // view is another answer.
    only: (query) => ['window-v1', null].includes(query.get('view')),
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/(?:sessions|conversations)\/[^/]+\/event-window$/,
    query: ['cursor', 'direction', 'turnLimit'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/content\/[^/]+$/,
    query: ['maxChars'],
    response: 'content',
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/(?:input-)?requests\/[^/]+$/,
    // Which time this request was asked; the route needs it.
    query: ['eventId'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/requests\/[^/]+\/content-binding$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/child-work\/[^/]+\/(?:transcript|instructions)$/,
    query: ['offset', 'limit'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/(?:checkpoint-restores|usage-limit)$/,
  },
  // The transcript's changed-files read names its history revision so each
  // revision is a distinct read; the receiver ignores it.
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/checkpoints$/,
    query: ['revision'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/conversations\/[^/]+\/(?:usage-tree|context-boundary\/[^/]+)$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/conversations\/[^/]+\/inbox$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/conversations\/[^/]+\/turn-deliveries\/[^/]+$/,
    query: ['projectSlug'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/commands\/receipts$/,
    query: ['threadId'],
  },
  { method: 'GET', path: /^\/api\/orchestration\/commands\/receipts\/[^/]+$/ },
  { method: 'POST', path: /^\/api\/orchestration\/chat$/, body: 'chat' },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/chat\/[^/]+\/continue$/,
    body: 'continue',
    localConversation: true,
  },
  { method: 'POST', path: /^\/api\/orchestration\/commands$/, body: 'command' },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/conversations\/[^/]+\/inbox$/,
    body: 'inbox',
    localConversation: true,
  },
  {
    method: 'DELETE',
    path: /^\/api\/orchestration\/conversations\/[^/]+\/inbox\/[^/]+$/,
    body: 'empty',
    localConversation: true,
  },
  { method: 'GET', path: /^\/api\/attachments\/[^/]+$/, response: 'media' },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/attachment-staging\/capability$/,
  },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/attachment-staging\/prepare$/,
    body: 'prepare',
  },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/attachment-staging\/reconcile$/,
    body: 'reconcile',
  },
  {
    method: 'PUT',
    path: /^\/api\/orchestration\/attachment-staging\/stage_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    body: 'upload',
  },
  {
    method: 'DELETE',
    path: /^\/api\/orchestration\/attachment-staging\/stage_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    body: 'empty',
  },
];

/** The kinds of command a Station may send about its own chats. */
const STATION_COMMANDS: ReadonlySet<string> = new Set([
  'interruptTurn',
  'steerTurn',
  'steerTurnOnce',
  'inspectSteerInput',
  'respondToRequest',
  'stopSession',
  'discardDraft',
]);

export const isStationCommand = (type: string): boolean =>
  STATION_COMMANDS.has(type);

/**
 * One call a Station may make. A parameter can change what an address does, so
 * each line names the ones Stations send, and any other is refused. A sender
 * that learns a new one leaves it out until the other Station has announced
 * that it knows it.
 */
interface StationCall {
  method: string;
  path: RegExp;
  query?: readonly string[];
  /** What the query must say for the call to be one a Station makes. */
  only?: (query: URLSearchParams) => boolean;
}

/** Delegated work, choosing where it runs, and what one Station shows another. */
const OTHER_CALLS: readonly StationCall[] = [
  ...[
    PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
    PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
    PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  ].map((path) => ({ method: 'POST', path: exactly(path) })),
  { method: 'GET', path: exactly(PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH) },
  // Delegated work.
  { method: 'POST', path: /^\/api\/orchestration\/delegations$/ },
  { method: 'POST', path: /^\/api\/orchestration\/delegations\/options$/ },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/delegations\/[^/]+$/,
    query: ['includeSettlement', 'settlementAttemptId'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/delegations\/attempts\/[^/]+$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/delegations\/[^/]+\/events$/,
    query: ['cursor', 'limit'],
  },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/delegations\/[^/]+\/(?:continue|respond|interrupt)$/,
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/read-model$/,
    query: ['limit'],
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/event-page$/,
    query: ['afterSequence', 'limit'],
  },
  {
    method: 'POST',
    path: /^\/api\/orchestration\/chat\/(?:background|delegated)$/,
  },
  // Choosing where work runs.
  { method: 'GET', path: /^\/api\/projects\/[^/]+$/ },
  { method: 'GET', path: /^\/api\/connections\/[^/]+$/ },
  {
    method: 'POST',
    path: /^\/api\/project-contributions\/query$/,
    query: ['includeRunnerCapacity'],
  },
  // Continuing a conversation here, and asking whether this access works.
  { method: 'POST', path: /^\/agents\/[^/]+\/conversation-imports$/ },
  { method: 'GET', path: /^\/api\/auth\/authority$/ },
  // Computers, usage and search across Stations.
  { method: 'GET', path: /^\/api\/system\/machine(?:-load)?$/ },
  {
    method: 'GET',
    path: /^\/api\/conversations\/search$/,
    query: ['query'],
  },
  {
    method: 'GET',
    path: /^\/api\/analytics\/usage-rollup$/,
    query: [
      'localOnly',
      'from',
      'to',
      'pageSize',
      'groupBy',
      'cursor',
      'drilldown',
      'includeAggregate',
    ],
    // Its own usage only: it must not ask a third Station on a second's behalf.
    only: (query) => query.get('localOnly') === '1',
  },
];

/**
 * One connection may carry these permissions beside delegated work, and each
 * opens only its own family.
 */
const SCOPED_CALLS: ReadonlyArray<StationCall & { scope: PairingScope }> = [
  ...['GET', 'POST'].map((method) => ({
    method,
    path: /^\/api\/inference\/[^/]+$/,
    scope: PAIRING_SCOPE_INFERENCE_INVOKE,
  })),
  {
    method: 'GET',
    path: /^\/(?:api\/connections\/model-inventory|v1\/models)$/,
    scope: PAIRING_SCOPE_INFERENCE_INVOKE,
  },
  {
    method: 'POST',
    path: /^\/v1\/(?:chat\/completions|messages)$/,
    // Sent by common clients of this interface, and read by nobody here.
    query: ['beta'],
    scope: PAIRING_SCOPE_INFERENCE_INVOKE,
  },
  ...['GET', 'POST', 'PUT', 'DELETE'].map((method) => ({
    method,
    path: /^\/api\/home-authority\/.+$/,
    scope: PAIRING_SCOPE_HOME_TRANSFER,
  })),
];

/**
 * Fixed addresses that share the shape of an `:id` line above, such as
 * `/api/agents/:slug`. The table's own test lists every route it lets through,
 * so a new one beside these cannot slip in unseen.
 */
const NOT_AN_ID: ReadonlySet<string> = new Set([
  '/api/agents/unattended-grants',
  '/api/connections/model-inventory',
  '/api/orchestration/sessions/loaded',
  '/api/projects/creation-requests',
  '/api/projects/icon-candidates',
  '/api/projects/repository-acquisitions',
  '/api/projects/run-locations',
]);

function exactly(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

/**
 * Whether another Station may make this call. `path` must be the router's own
 * (`c.req.path`), so nothing can be spelled one way here and another there.
 */
export function stationMayCall(call: {
  method: string;
  path: string;
  query: URLSearchParams;
  /** The permissions of the connection. */
  scope: string;
}): boolean {
  const { method, path, query, scope } = call;
  // Named twice, a parameter could be read one way here and another there.
  const names = [...query.keys()];
  if (new Set(names).size !== names.length) return false;
  const listed = (entry: StationCall) =>
    entry.method === method &&
    entry.path.test(path) &&
    names.every((name) => entry.query?.includes(name)) &&
    (entry.only?.(query) ?? true);
  if (
    SCOPED_CALLS.some(
      (entry) => listed(entry) && pairingScopeIncludes(scope, entry.scope),
    )
  )
    return true;
  return (
    !NOT_AN_ID.has(path) &&
    (PEER_CHAT_CALLS.some(listed) || OTHER_CALLS.some(listed))
  );
}
