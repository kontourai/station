import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_PRESETS,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import {
  agentId,
  delegateTask,
  type ExecutionTarget,
  environmentId,
  lookupDelegationAttempt,
  observeDelegatedTaskEvents,
} from '@kontourai/station-sdk/agent';
import { expect } from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import { exerciseReview } from './helpers/independent-task-review';
import {
  allocateLiveStation,
  type LiveStation,
  prepareLiveStationBuild,
  startStation,
  stopStation,
} from './helpers/live-station-task';
import {
  instanceHome,
  poll,
  startTempHomeInstance,
} from './live/helpers/station-instance.mjs';

/**
 * #484/#106 — two Station processes under one test operator.
 *
 * Two real server processes are booted from this checkout's committed source:
 * a CONTROLLER (the delegating Station) and a RECEIVER (the executing
 * Station), each in its own isolated home under its own STATION_ROOT with
 * non-default ports. Nothing here is an in-process Hono app, a spy, or a
 * fixture credential minted by the test: pairing runs the receiver's real
 * offer → request → operator-approval → exchange HTTP ceremony (kind
 * `delegation`), the resulting peer credential is saved through the
 * controller's real outbound peer-credential API, the receiver's offer is
 * configured through the real operator API `PUT /api/project-contributions/
 * offer`, and the delegation goes through the controller's real
 * `POST /api/orchestration/delegations` with `workspace.kind =
 * 'project-portable'`.
 *
 * THE CONTROLLER HOLDS NO OFFER. Per the controller/receiver admission
 * split, only the receiver admits the portable intent, so every refusal
 * below is exercised through the real peer hop and asserted by the typed
 * refusal CODE (`receiver_execution_*`) and exact status — never a bare 4xx.
 *
 * The ONLY modeled component is the model behind the turn: the receiver's
 * muse engine runs `STATION_E2E_MUSE_PROVIDER=echo`, muse's own key-less
 * provider. Echo output (`echo: <unique token>`) proves the PROVIDER
 * executed; it cannot prove the OS working directory, so the provider output
 * is kept strictly separate from (a) the DECLARED receipt
 * (`handle.resolution.environmentId` + resolved `workspace.cwd`) and (b) an
 * ACTUAL launch observation: a read-only PATH shim records the argv and cwd
 * of every muse process launch and then `exec`s the real binary. Launches
 * are counted per request (deltas), with the current turn's unique token in
 * the argv tying an observation to THIS turn.
 *
 * Operator credentials are read ONLY from each fixture's isolated home,
 * never from the operator's real home, and the receiver's operator secret is
 * never shared with the controller or the peer credential.
 *
 * Unsupported-peer (old receiver without `portableExecutionOffers`) is
 * deliberately NOT VERIFIED here: it needs a genuinely older receiver build,
 * and fabricating one would weaken the check, not prove it.
 *
 * #485 opt-in attempt claims ride the same harness: `attemptId` creates go
 * through the controller's real peer forward, concurrent/redelivered same-key
 * requests join instead of executing again, mismatched intent conflicts, and
 * the authorized exact-attempt lookup (SAME receiver peer credential, never
 * an operator credential) resolves a GENUINELY lost ACK — a controlled
 * loopback proxy forwards the create once, observes the upstream 200, then
 * destroys the client connection unsent, so the test knows only the attempt
 * id and recovers the actual task AND the real initial turn via lookup
 * alone — with wrong-grant, operator, and revoked-grant lookups disclosing
 * nothing. There is no controller-side lookup in this slice, so
 * the lookup assertions address the receiver directly; frontend/controller
 * tracking of the projection remains next-slice work.
 *
 * #2875 slice 1 rides the same harness: a `project-portable-prepared`
 * create naming the controller's published review commit runs one echo turn in the
 * execution root with a path-free "matched when checked" receipt; one naming
 * the controller's different real commit refuses with the typed mismatch
 * code, no provider effect, and the code recorded on the attempt claim.
 * Plain portable and plain directory dispatch are the receipt-free controls.
 * A genuinely older receiver (no `executionPreparation`) is NOT VERIFIED
 * here for the same reason as above; the sender gate is unit-tested.
 */

const execFileAsync = promisify(execFile);
const NODE_BIN = process.execPath.replace(/\/node$/, '');
const ARTIFACT_DIR =
  process.env.PORTABLE_PROOF_ARTIFACT_DIR ??
  join(tmpdir(), 'portable-receiver-live-proof-artifacts');

/** The canonical remote BOTH fixture checkouts declare. Local-only; never fetched. */
const FIXTURE_REMOTE =
  'https://git-fixture.example.test/portable-proof/repo.git';
const OTHER_REMOTE =
  'https://git-fixture.example.test/portable-proof/other.git';
/** Canonicalized forms (Station strips scheme and .git); what offers compare. */
const FIXTURE_REMOTE_CANONICAL = 'git-fixture.example.test/portable-proof/repo';
const OTHER_REMOTE_CANONICAL = 'git-fixture.example.test/portable-proof/other';
const RECEIVER_SLUG = 'receiver-local-alias';
const CONTROLLER_SLUG = 'portable-source';
const EXECUTION_ROOT_PATH = 'service/inner';

const KNOWN_PORTABLE_REFUSAL_CODES = [
  'receiver_execution_not_offered',
  'receiver_execution_unavailable',
  'receiver_execution_authority_changed',
  'receiver_execution_forwarding_refused',
] as const;
type PortableRefusalCode = (typeof KNOWN_PORTABLE_REFUSAL_CODES)[number];

// --- Guaranteed teardown state (registered BEFORE any await) --------------
const ownedRoots: string[] = [];
const ownedCleanups: Array<{ label: string; run: () => Promise<unknown> }> = [];
let anyTestFailed = false;
let setupError: Error | undefined;
let fixture: ProofFixture | undefined;
// The completed portable task id from the continuation test, reused by
// the post-withdrawal continuation refusal below (serial suite order).
let continuedTaskId: string | undefined;
// The serial revocation case reads the same accepted review claim.
const reviewAttemptId = attemptIdFor('published-review');
// The opt-in attempt claim proven by the attempt tests below (serial suite
// order): the exact attempt id, prompt, receiver task, and initial turn,
// reused by the redelivery and mismatch tests.
let claimedAttemptId: string | undefined;
let claimedPrompt: string | undefined;
let claimedTaskId: string | undefined;
let claimedTurnId: string | undefined;
let evidenceDestination: string | undefined;
/** Incremental, non-secret run metadata — written even on partial setup. */
const runInfo: Record<string, unknown> = {};
const ownedLogs: Array<{ label: string; path: string }> = [];

async function run(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  return execFileAsync(file, args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    encoding: 'utf8',
  });
}

interface ApiResult {
  status: number;
  payload: any;
  setCookie?: string;
}

async function api(
  base: string,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(options.body === undefined
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...options.headers,
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(20_000),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // status-only endpoints
  }
  const setCookie = response.headers.get('set-cookie') ?? undefined;
  return { status: response.status, payload, setCookie };
}

function operatorHeaders(credential: string): Record<string, string> {
  return { Authorization: `Bearer ${credential}` };
}

/**
 * Mints a Station's LOCAL operator device session over HTTP: per-boot
 * local-grant secret → launcher capability → ui-bootstrap exchange, exactly
 * as the launcher's browser runs it. The resulting session is bound
 * `home-possession` at mint, which is the identity the offer leaf's
 * `canManage` derives from. The secret and the credential both live inside
 * the fixture home; the operator's real home is never touched.
 */
async function mintLocalOperatorCredential(
  home: string,
  apiBase: string,
  uiOrigin: string,
): Promise<string> {
  const secret = (
    await readFile(join(home, 'runtime', 'local-grant.secret'), 'utf8')
  ).trim();
  const minted = await api(
    apiBase,
    'POST',
    '/.well-known/station/v1/pairing/mint-ui-bootstrap',
    {
      body: { secret, purpose: 'launcher' },
      headers: { Origin: uiOrigin },
    },
  );
  expect(minted.status, JSON.stringify(minted.payload)).toBe(200);
  const bootstrapped = await api(
    apiBase,
    'POST',
    '/.well-known/station/v1/pairing/ui-bootstrap',
    {
      body: { token: (minted.payload as JsonRecord).token as string },
      headers: { Origin: uiOrigin },
    },
  );
  expect(bootstrapped.status, JSON.stringify(bootstrapped.payload)).toBe(200);
  const credential = (
    (bootstrapped.setCookie ?? '')
      .split(';')[0]
      ?.split('=')
      .slice(1)
      .join('=') ?? ''
  ).trim();
  expect(
    credential.length,
    `${apiBase} did not mint a local ui-bootstrap device session`,
  ).toBeGreaterThan(0);
  return credential;
}

/**
 * Sanitized launch environment for a fixture Station: OS launch inputs only,
 * HOME/TMP/XDG pointed INSIDE the fixture root, model credentials and any
 * inherited STATION_* configuration dropped.
 */
function stationEnvironment(root: string, extra: NodeJS.ProcessEnv = {}) {
  const lab = localLabEnvironment() as NodeJS.ProcessEnv;
  const homeInsideRoot = join(root, 'posix-home');
  const tmpInsideRoot = join(root, 'tmp');
  mkdirSync(homeInsideRoot, { recursive: true });
  mkdirSync(tmpInsideRoot, { recursive: true });
  return {
    ...lab,
    HOME: homeInsideRoot,
    USERPROFILE: homeInsideRoot,
    TMPDIR: tmpInsideRoot,
    TMP: tmpInsideRoot,
    TEMP: tmpInsideRoot,
    XDG_CONFIG_HOME: join(homeInsideRoot, '.config'),
    XDG_CACHE_HOME: join(homeInsideRoot, '.cache'),
    XDG_DATA_HOME: join(homeInsideRoot, '.local', 'share'),
    STATION_LOG_LEVEL: 'error',
    OTEL_SDK_DISABLED: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
    PATH: `${NODE_BIN}${delimiter}${lab.PATH ?? process.env.PATH ?? ''}`,
    ...extra,
  };
}

async function createFixtureCheckout(
  directory: string,
  remote: string,
  innerDirs: string[] = [],
) {
  mkdirSync(directory, { recursive: true });
  await run('git', ['init', '--initial-branch', 'main'], { cwd: directory });
  await run('git', ['config', 'user.email', 'portable-proof@example.test'], {
    cwd: directory,
  });
  await run('git', ['config', 'user.name', 'Portable Proof'], {
    cwd: directory,
  });
  await run('git', ['remote', 'add', 'origin', remote], { cwd: directory });
  let nested = directory;
  for (const segment of innerDirs) {
    nested = join(nested, segment);
    mkdirSync(nested, { recursive: true });
  }
  writeFileSync(join(nested, 'PROOF.md'), 'portable receiver proof\n');
  await run('git', ['add', '-A'], { cwd: directory });
  await run('git', ['commit', '-m', 'portable proof fixture'], {
    cwd: directory,
  });
}

interface JsonRecord {
  [key: string]: unknown;
}

interface ProofFixture {
  root: string;
  controller: LiveStation;
  receiver: LiveStation;
  receiverHome: string;
  receiverInstanceId: string;
  controllerOperator: string;
  receiverOperator: string;
  receiverLocalCredential: string;
  controllerEnv: NodeJS.ProcessEnv;
  receiverEnv: NodeJS.ProcessEnv;
  controllerHome: string;
  receiverCheckout: string;
  receiverExecutionRoot: string;
  identity: JsonRecord;
  portableProjectId: string;
  resourceId: string;
  receiverLocalProjectId: string;
  museAgentSlug: string;
  receiverEnvironmentId: string;
  delegationCredential: string;
  delegationScope: string;
  peerDeviceId: string;
  offerConfig: JsonRecord;
  museExecLaunches: () => Promise<Array<{ cwd: string; argv: string[] }>>;
}

// Only the GitHub response is synthetic. The real Flow settings, board and
// local-file assignment provider executables run under the controller.
const FLOW_ISSUE = 'github:portable-proof/repo#593';
function configureFlowBoard(
  checkout: string,
  environment: NodeJS.ProcessEnv,
  root: string,
) {
  const repo = { owner: 'portable-proof', name: 'repo' };
  // The test origin is deliberately outside GitHub. Flow falls back to the
  // package repository metadata to identify the configured tracker.
  writeFileSync(
    join(checkout, 'package.json'),
    JSON.stringify({
      private: true,
      repository: 'https://github.com/portable-proof/repo.git',
    }),
  );
  const settings = join(checkout, 'context', 'settings');
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, 'backlog-provider-settings.json'),
    JSON.stringify({
      schema_version: '1.0',
      defaults: {
        work_item_provider: { kind: 'github', repo },
        board_provider: {
          kind: 'github_project',
          board: { owner: repo.owner, number: 1 },
        },
      },
    }),
  );
  const issue = {
    number: 593,
    title: 'Exercise the portable handoff',
    body: '',
    state: 'OPEN',
    id: 'issue-593',
    url: 'https://github.com/portable-proof/repo/issues/593',
    repository: { name: repo.name, owner: { login: repo.owner } },
    labels: { nodes: [] },
  };
  const pageInfo = { hasNextPage: false, endCursor: null };
  const item = {
    id: 'board-593',
    content: issue,
    fieldValues: { nodes: [{ field: { name: 'Status' }, name: 'Ready' }] },
  };
  const response = {
    data: {
      organization: { projectV2: { items: { nodes: [item], pageInfo } } },
      repository: { issues: { nodes: [issue], pageInfo } },
    },
  };
  const dir = join(root, 'flow-board-fixture');
  mkdirSync(dir);
  const gh = join(dir, 'gh');
  writeFileSync(
    gh,
    [
      '#!/usr/bin/env node',
      'const [command,kind,flag,query,...vars]=process.argv.slice(2);',
      'if (command!=="api" || kind!=="graphql" || flag!=="-f" || !query.trim().startsWith("query=") || !query.includes("projectV2(") || query.includes("mutation") || !vars.includes("org=portable-proof") || !vars.includes("projectNumber=1") || !vars.includes("repoOwner=portable-proof") || !vars.includes("repoName=repo")) process.exit(2);',
      'process.stdout.write(' + JSON.stringify(JSON.stringify(response)) + ');',
      '',
    ].join('\n'),
  );
  chmodSync(gh, 0o755);
  environment.PATH = dir + delimiter + environment.PATH;
}

async function buildFixture(): Promise<ProofFixture> {
  // The nested fixture's tsx IPC socket must fit Darwin's Unix socket path.
  const root = mkdtempSync(join(tmpdir(), 'peer-'));
  // Register the root the moment it exists, before anything can fail.
  ownedRoots.push(root);

  const controllerCheckout = join(root, 'controller', CONTROLLER_SLUG);
  const receiverCheckout = join(root, 'receiver', 'checkout-elsewhere');
  await createFixtureCheckout(controllerCheckout, FIXTURE_REMOTE, [
    'service',
    'inner',
  ]);
  // Publish a single ref out of band. Station checks B's existing checkout,
  // and A's later work must never become the input by following HEAD.
  const source = { cwd: controllerCheckout };
  const bundle = join(root, 'review.bundle');
  await run('git', ['branch', 'review'], source);
  await run('git', ['bundle', 'create', bundle, 'refs/heads/review'], source);
  writeFileSync(join(controllerCheckout, 'private.md'), 'unpublished draft');
  await run('git', ['add', 'private.md'], source);
  await run('git', ['commit', '-m', 'unpublished replacement'], source);
  await run('git', ['clone', '--branch', 'review', bundle, receiverCheckout]);
  await run('git', ['remote', 'set-url', 'origin', FIXTURE_REMOTE], {
    cwd: receiverCheckout,
  });
  expect(existsSync(join(receiverCheckout, 'private.md'))).toBe(false);
  const receiverExecutionRoot = realpathSync(
    join(receiverCheckout, ...EXECUTION_ROOT_PATH.split('/')),
  );

  // Muse launch observation shim: append-only JSONL of {cwd, argv}, then
  // exec the REAL muse binary. Read-only observation; the provider path is
  // intact. The record is serialized by node (JSON.stringify of the exact
  // cwd + argv array), never by shell interpolation — quotes, spaces, and
  // newlines in continuation args cannot corrupt it. One bounded record
  // per launch (64 args, 1024 chars each); this file's ONLY writer is this
  // shim, so every line is an owned launch record and parses strictly.
  const museRealBinary = process.env.STATION_TEST_MUSE_BINARY;
  if (!museRealBinary || !isAbsolute(museRealBinary))
    throw new Error(
      'STATION_TEST_MUSE_BINARY must name the full path to the Muse program for this journey.',
    );
  const museLaunchLog = join(root, 'muse-launch-observations.jsonl');
  const shimDir = join(root, 'muse-observation-shim');
  mkdirSync(shimDir, { recursive: true });
  const shimPath = join(shimDir, 'muse');
  writeFileSync(
    shimPath,
    [
      '#!/bin/sh',
      `STATION_MUSE_LAUNCH_LOG='${museLaunchLog}' node -e 'const fs=require("node:fs");fs.appendFileSync(process.env.STATION_MUSE_LAUNCH_LOG,JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(1,65).map((a)=>String(a).slice(0,1024))})+"\\n");' -- "$@"`,
      `exec '${museRealBinary.replaceAll("'", "'\\''")}' "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(shimPath, 0o755);

  // Ports/homes for the two Stations: two separate canonical allocations,
  // each an isolated sibling home/root outside 3141/3000.
  const controllerLive = await allocateLiveStation(
    'station-portable-proof-controller-',
    'portable-controller',
  );
  const receiverPorts = await allocateLiveStation(
    'station-portable-proof-receiver-',
    'portable-receiver',
  );
  if (receiverPorts.serverPort === controllerLive.serverPort)
    throw new Error('port allocation collided between the two Stations');

  // The receiver's instance name MUST land in the runner-owned namespace the
  // muse echo containment gate accepts (`/^e2e-smoke-live-[a-z0-9]+-[a-z0-9]+$/`
  // in src-server/providers/adapters/muse-adapter.ts) — that gate plus the
  // CLI-spawned `--temp-home` marker is what authorizes the echo provider.
  const receiverInstanceId = `e2e-smoke-live-rcv-${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  const controllerEnv = stationEnvironment(join(root, 'controller'));
  const receiverEnv = stationEnvironment(join(root, 'receiver'), {
    STATION_E2E_MUSE_PROVIDER: 'echo',
    // Presence-only fixture credential: muse's readiness derivation requires
    // a credential to EXIST, and the echo provider never uses it (no key,
    // no network). Synthetic value inside the fixture environment only.
    META_API_KEY: 'e2e-echo-fixture-presence-only-key',
    PATH: `${shimDir}${delimiter}${NODE_BIN}${delimiter}${
      (controllerEnv.PATH as string) ?? ''
    }`,
  });

  configureFlowBoard(controllerCheckout, controllerEnv, root);
  // START the boot, register its cleanup BEFORE awaiting, then await — so a
  // partial or failed boot still gets a stop attempt in the guaranteed
  // afterAll lifecycle.
  ownedLogs.push(
    { label: 'controller-station', path: join(root, 'controller-station.log') },
    { label: 'receiver-station', path: join(root, 'receiver-station.log') },
    {
      label: 'muse-launch-observations',
      path: join(root, 'muse-launch-observations.jsonl'),
    },
  );
  await prepareLiveStationBuild(controllerLive, controllerEnv);
  const controllerBoot = startStation(controllerLive, false, {
    environment: controllerEnv,
    logFile: join(root, 'controller-station.log'),
  });
  ownedCleanups.push({
    label: `controller ${controllerLive.instance}`,
    run: () => stopStation(controllerLive, { environment: controllerEnv }),
  });
  await controllerBoot;
  runInfo.controller = {
    instance: controllerLive.instance,
    api: controllerLive.api,
    ui: controllerLive.ui,
  };

  const receiverBoot = startTempHomeInstance({
    root: process.cwd(),
    instance: receiverInstanceId,
    serverPort: receiverPorts.serverPort,
    uiPort: receiverPorts.uiPort,
    logPath: join(root, 'receiver-station.log'),
    env: receiverEnv,
    // `--temp-home` is REQUIRED here: the muse echo containment gate trusts
    // the CLI-spawned STATION_HOME_SOURCE marker, so the receiver must be
    // booted with the launcher's own throwaway home, not a `--base` home.
    home: undefined as unknown as string,
  });
  ownedCleanups.push({
    label: `receiver ${receiverInstanceId}`,
    run: async () => {
      const booted = (await receiverBoot.catch(() => null)) as {
        stop: () => Promise<unknown>;
      } | null;
      if (booted) await booted.stop();
    },
  });
  await receiverBoot;
  const receiverHome = instanceHome(process.cwd(), receiverInstanceId);
  const receiver: LiveStation = {
    api: `http://127.0.0.1:${receiverPorts.serverPort}`,
    home: receiverHome,
    instance: receiverInstanceId,
    serverPort: receiverPorts.serverPort,
    ui: `http://127.0.0.1:${receiverPorts.uiPort}`,
    uiPort: receiverPorts.uiPort,
  };
  runInfo.receiver = {
    instance: receiverInstanceId,
    api: receiver.api,
    ui: receiver.ui,
  };

  const controllerOperator = readE2EOperatorCredential(controllerLive.home);
  const receiverOperator = readE2EOperatorCredential(receiverHome);
  const receiverLocalCredential = await mintLocalOperatorCredential(
    receiverHome,
    receiver.api,
    receiver.ui,
  );
  expect(receiverLocalCredential).not.toBe(receiverOperator);

  // --- Controller side: real Project with the fixture portable identity.
  // NO controller offer: the controller/receiver split means only the
  // receiver admits, and the harness asserts that absence below.
  const created = await api(controllerLive.api, 'POST', '/api/projects', {
    body: {
      name: 'Portable Source',
      slug: CONTROLLER_SLUG,
      workingDirectory: controllerCheckout,
    },
    headers: operatorHeaders(controllerOperator),
  });
  expect(created.status, JSON.stringify(created.payload)).toBe(201);
  const prepared = await api(
    controllerLive.api,
    'POST',
    `/api/projects/${CONTROLLER_SLUG}/identity/prepare`,
    { headers: operatorHeaders(controllerOperator) },
  );
  expect(prepared.status, JSON.stringify(prepared.payload)).toBe(200);
  const identityView = (prepared.payload as JsonRecord).data as JsonRecord;
  const identity = identityView.identity as JsonRecord;
  // Inspect the PREPARE result: the portable id and the primary resource
  // must be real before anything downstream can be trusted.
  expect(typeof identity.id).toBe('string');
  expect((identity.id as string).length).toBeGreaterThan(0);
  const repos = identity.repos as Array<JsonRecord>;
  expect(repos.length).toBe(1);
  const resourceId = repos[0]!.id as string;
  expect(resourceId).toBe(FIXTURE_REMOTE_CANONICAL);

  // --- Receiver side: SAME portable identity, DIFFERENT slug and local path,
  // attached through the real attach API (which verifies the checkout's git
  // remote against the identity's canonical remote).
  const attached = await api(receiver.api, 'POST', '/api/projects/attach', {
    body: {
      name: 'Receiver Local Alias',
      slug: RECEIVER_SLUG,
      workingDirectory: receiverCheckout,
      identity,
    },
    headers: operatorHeaders(receiverOperator),
  });
  expect(attached.status, JSON.stringify(attached.payload)).toBe(201);
  const attachData = (attached.payload as JsonRecord).data as JsonRecord;
  const association = attachData.association as JsonRecord;
  const receiverLocalProjectId = association.localProjectId as string;

  // Nested execution root, set through the real identity API.
  const rooted = await api(
    receiver.api,
    'PUT',
    `/api/projects/${RECEIVER_SLUG}/identity/execution-root`,
    {
      body: {
        expectedIdentity: identity,
        expectedLocalProjectId: receiverLocalProjectId,
        executionRoot: { repoId: resourceId, path: EXECUTION_ROOT_PATH },
      },
      headers: operatorHeaders(receiverOperator),
    },
  );
  expect(rooted.status, JSON.stringify(rooted.payload)).toBe(200);

  // --- Receiver offer through the REAL operator API (the ONLY offer).
  const receiverIdentity = await api(
    receiver.api,
    'GET',
    `/api/projects/${RECEIVER_SLUG}/identity`,
    { headers: operatorHeaders(receiverOperator) },
  );
  expect(receiverIdentity.status).toBe(200);
  const offered = await api(
    receiver.api,
    'PUT',
    '/api/project-contributions/offer',
    {
      body: {
        portableProjectId: identity.id,
        localProjectId: receiverLocalProjectId,
        resourceId,
        expected: null,
        enabled: true,
      },
      headers: operatorHeaders(receiverLocalCredential),
    },
  );
  expect(offered.status, JSON.stringify(offered.payload)).toBe(200);
  const offerConfig = (offered.payload as JsonRecord).data as JsonRecord;

  // --- Receiver pairing ceremony (kind delegation), entirely over HTTP.
  const scope = pairingScopePresetString('delegation');
  const offer = await api(receiver.api, 'POST', '/api/pairing/offers', {
    body: { endpoint: receiver.api, scope, kind: 'delegation' },
    headers: operatorHeaders(receiverOperator),
  });
  expect(offer.status, JSON.stringify(offer.payload)).toBe(201);
  const offerData = offer.payload as JsonRecord;
  const pairingRequest = await api(
    receiver.api,
    'POST',
    '/.well-known/station/v1/pairing/request',
    {
      body: {
        deviceName: 'Portable proof controller',
        showsMatchNumber: true,
        offerId: offerData.offerId,
        proof: offerData.challenge,
      },
      headers: { Origin: receiver.ui },
    },
  );
  expect(pairingRequest.status, JSON.stringify(pairingRequest.payload)).toBe(
    202,
  );
  const requestData = pairingRequest.payload as JsonRecord;
  const confirmed = await api(
    receiver.api,
    'POST',
    `/api/pairing/requests/${encodeURIComponent(
      requestData.requestId as string,
    )}/confirm`,
    {
      headers: operatorHeaders(receiverOperator),
      body: { matchNumber: requestData.matchNumber },
    },
  );
  expect(confirmed.status, JSON.stringify(confirmed.payload)).toBe(200);
  const exchanged = await api(
    receiver.api,
    'POST',
    '/.well-known/station/v1/pairing/exchange',
    {
      body: {
        offerId: offerData.offerId,
        proof: offerData.challenge,
        requestId: requestData.requestId,
      },
      headers: { Origin: receiver.ui },
    },
  );
  expect(exchanged.status, JSON.stringify(exchanged.payload)).toBe(200);
  const exchangeData = exchanged.payload as JsonRecord;
  const delegationCredential = exchangeData.credential as string;
  const peerDeviceId = (exchangeData.device as JsonRecord | undefined)
    ?.id as string;
  expect(delegationCredential).toBeTruthy();
  expect(peerDeviceId).toBeTruthy();
  // The paired credential is a DELEGATION device credential, never the
  // receiver's operator secret.
  expect(delegationCredential).not.toBe(receiverOperator);

  // --- Receiver public handshake: capability + environment identity.
  const handshake = await api(receiver.api, 'GET', '/.well-known/station/v1');
  expect(handshake.status).toBe(200);
  const handshakeData = handshake.payload as JsonRecord;
  const receiverEnvironmentId = handshakeData.environmentId as string;
  expect(receiverEnvironmentId).toBeTruthy();
  const capabilities = handshakeData.capabilities as JsonRecord;
  expect(capabilities.portableExecutionOffers).toBe(true);
  expect(capabilities.delegationAttemptClaims).toBe(true);
  expect(capabilities.executionPreparation).toBe(true);

  // --- Controller: save the outbound peer credential through its REAL API.
  const savedPeer = await api(
    controllerLive.api,
    'POST',
    '/api/environments/peers',
    {
      body: {
        environmentId: receiverEnvironmentId,
        apiBase: receiver.api,
        credential: delegationCredential,
        scope,
        label: 'Portable proof receiver',
      },
      headers: operatorHeaders(controllerOperator),
    },
  );
  expect(savedPeer.status, JSON.stringify(savedPeer.payload)).toBe(201);

  // --- Receiver: materialize the muse engine's agent (canonical path).
  // The materialize route answers 200/201 once applied, or 202 while
  // runtime activation is still pending reconciliation ("the durable write
  // has landed and the runtime has NOT caught up yet"). Delegating on a
  // 202 races activation: the first delegate failed with a generic 400
  // twice on cold boots, then passed identically once reconciled — the
  // harness had awaited the materialize RESPONSE, not the activation. So
  // a 202 here gates on the served catalog instead: GET /api/agents/:slug
  // names `catalogState: 'reconciling'` mid-refresh, and its absence with
  // a 200 means the runtime has caught up with the durable write. A READ
  // gate only — re-POSTing is not a probe (every POST re-marks the
  // mutation pending and answers 202 again). Bounded; a timeout fails
  // loudly as a missing prerequisite, never a silent pass.
  const materialized = await api(
    receiver.api,
    'POST',
    '/agents/materialize-engine',
    { body: { engineId: 'muse' }, headers: operatorHeaders(receiverOperator) },
  );
  expect([200, 201, 202], JSON.stringify(materialized.payload)).toContain(
    materialized.status,
  );
  const museAgentSlug = (
    (materialized.payload as JsonRecord).data as JsonRecord
  ).slug as string;
  expect(museAgentSlug).toBeTruthy();
  if (materialized.status === 202) {
    await poll(
      'the materialized muse agent to serve stably',
      60_000,
      async () => {
        const served = await api(
          receiver.api,
          'GET',
          `/api/agents/${encodeURIComponent(museAgentSlug)}`,
          { headers: operatorHeaders(receiverOperator) },
        );
        if (served.status !== 200) return false;
        const body = served.payload as JsonRecord;
        if (body?.success !== true) return false;
        if ((body as JsonRecord).catalogState === 'reconciling') return false;
        return (
          ((body.data as JsonRecord | undefined)?.slug as
            | string
            | undefined) === museAgentSlug
        );
      },
    );
  }

  const museExecLaunches = async () => {
    if (!existsSync(museLaunchLog)) return [];
    const lines = (await readFile(museLaunchLog, 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0);
    // Strict oracle: the ONLY writer of this file is the observation shim
    // above, so EVERY line is an owned launch record. A malformed line is
    // a test failure, never skipped — skipping would let negative
    // no-effect counts miss actual launches hiding in torn records.
    const launches: Array<{ cwd: string; argv: string[] }> = [];
    for (const line of lines) {
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        throw new Error(`malformed muse launch record: ${line.slice(0, 200)}`);
      }
      if (
        typeof entry !== 'object' ||
        entry === null ||
        typeof (entry as { cwd?: unknown }).cwd !== 'string' ||
        !Array.isArray((entry as { argv?: unknown }).argv) ||
        !(entry as { argv: unknown[] }).argv.every(
          (arg) => typeof arg === 'string',
        )
      ) {
        throw new Error(`malformed muse launch record: ${line.slice(0, 200)}`);
      }
      const record = entry as { cwd: string; argv: string[] };
      if (record.argv[0] === 'exec') launches.push(record);
    }
    return launches;
  };

  return {
    root,
    controller: controllerLive,
    receiver,
    receiverHome,
    receiverInstanceId,
    controllerOperator,
    receiverOperator,
    receiverLocalCredential,
    controllerEnv,
    receiverEnv,
    controllerHome: controllerLive.home,
    receiverCheckout,
    receiverExecutionRoot,
    identity,
    portableProjectId: identity.id as string,
    resourceId,
    receiverLocalProjectId,
    museAgentSlug,
    receiverEnvironmentId,
    delegationCredential,
    delegationScope: scope,
    peerDeviceId,
    offerConfig,
    museExecLaunches,
  };
}

// ---------------------------------------------------------------------------
// Guaranteed lifecycle: afterAll runs even when tests fail; every owned
// runtime and root is registered BEFORE the await that creates it.
// ---------------------------------------------------------------------------

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
test.afterEach(({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) anyTestFailed = true;
});

test.afterAll(async () => {
  // 1. Stop every owned runtime in reverse registration order, remembering
  // which stops did not confirm.
  const unconfirmed: string[] = [];
  let stopError: unknown;
  for (const cleanup of [...ownedCleanups].reverse()) {
    try {
      await cleanup.run();
    } catch (error) {
      stopError = error;
      unconfirmed.push(cleanup.label);
    }
  }
  // 2. Independently confirm no owned listener remains: probe each recorded
  // port and expect the connection to be refused.
  const liveStations = [fixture?.controller, fixture?.receiver].filter(
    (live): live is LiveStation => Boolean(live),
  );
  for (const live of liveStations) {
    try {
      await fetch(
        `http://127.0.0.1:${live.serverPort}/.well-known/station/v1`,
        {
          signal: AbortSignal.timeout(2_000),
        },
      );
      unconfirmed.push(`port ${live.serverPort} still accepting`);
    } catch {
      // refused/timed out = stopped
    }
  }
  // 3. Preserve evidence UNTIL every owned process stop is confirmed — and
  // whenever any test failed. Only non-secret artifacts: station logs, the
  // muse launch observation ledger, and non-secret run metadata (ports,
  // ids). Fixture homes (credentials, key material) are never copied.
  if (anyTestFailed || setupError || unconfirmed.length > 0 || stopError) {
    try {
      mkdirSync(ARTIFACT_DIR, { recursive: true });
      const stamp = `${String(runInfo.receiver ? (runInfo.receiver as JsonRecord).instance : 'partial-setup')}-${Date.now()}`;
      evidenceDestination = join(ARTIFACT_DIR, stamp);
      mkdirSync(evidenceDestination, { recursive: true });
      for (const log of ownedLogs) {
        if (existsSync(log.path))
          cpSync(log.path, join(evidenceDestination, `${log.label}.log`));
      }
      writeFileSync(
        join(evidenceDestination, 'run-meta.json'),
        JSON.stringify(
          {
            outcome: setupError
              ? 'setup-failure'
              : anyTestFailed
                ? 'test-failure'
                : 'cleanup-unconfirmed',
            unconfirmed,
            controllerHasOffer: null,
            ...runInfo,
          },
          null,
          2,
        ),
      );
    } catch (copyError) {
      console.error('evidence preservation failed', copyError);
    }
  }
  // 4. Remove temporary roots ONLY when every stop confirmed and no test
  // failed. Never touch anything outside this run's mkdtemp roots.
  if (!anyTestFailed && unconfirmed.length === 0 && !stopError) {
    for (const root of ownedRoots)
      rmSync(root, { recursive: true, force: true });
  }
  ownedCleanups.length = 0;
  const preserveNote =
    evidenceDestination ??
    ownedRoots[ownedRoots.length - 1] ??
    'unknown location';
  fixture = undefined;
  if (stopError || unconfirmed.length > 0)
    throw new Error(
      `Failed to stop an owned fixture runtime (${unconfirmed.join(', ') || 'unknown'}); diagnostic homes preserved at ${preserveNote}`,
      { cause: stopError },
    );
});

function delegationTarget(
  fixture: ProofFixture,
  overrides: {
    portableProjectId?: string;
    resourceId?: string;
    environmentId?: string;
  } = {},
) {
  return {
    environment: {
      kind: 'saved',
      id: overrides.environmentId ?? fixture.receiverEnvironmentId,
    },
    agent: fixture.museAgentSlug,
    workspace: {
      kind: 'project-portable',
      portableProjectId:
        overrides.portableProjectId ?? fixture.portableProjectId,
      resourceId: overrides.resourceId ?? fixture.resourceId,
    },
  };
}

/** #2875: the portable target plus a git-commit version requirement. */
function preparedDelegationTarget(
  fixture: ProofFixture,
  commit: string,
): ExecutionTarget {
  return {
    environment: {
      kind: 'saved',
      id: environmentId(fixture.receiverEnvironmentId),
    },
    agent: agentId(fixture.museAgentSlug),
    workspace: {
      kind: 'project-portable-prepared',
      portableProjectId: fixture.portableProjectId,
      resourceId: fixture.resourceId,
      preparation: {
        protocol: 'station.execution-preparation/v1',
        mode: 'existing-realization',
        version: { scheme: 'git-commit', value: commit },
        guarantees: ['version-matched-when-checked'],
      },
    },
  };
}

async function delegateFromController(
  fixture: ProofFixture,
  target: JsonRecord,
  prompt = 'portable proof negative control',
): Promise<ApiResult> {
  // ONE POST per invocation — never an automatic dispatch retry. Readiness
  // is the fixture's read-only served-catalog gate in buildFixture (the
  // materialized agent serves stably before any test dispatches), not a
  // retry loop here: a catalog-refresh 400 fails loudly as an unmet
  // prerequisite. Callers that intentionally send duplicates (redelivery,
  // race) issue each request explicitly.
  return api(fixture.controller.api, 'POST', '/api/orchestration/delegations', {
    body: { prompt, target, clientTurnId: attemptIdFor('dispatch') },
    headers: operatorHeaders(fixture.controllerOperator),
  });
}

/** Assert the EXACT typed refusal contract on the wire. */
function expectPortableRefusal(
  refused: ApiResult,
  code: PortableRefusalCode,
  message: string,
): void {
  expect(refused.status, JSON.stringify(refused.payload)).toBe(403);
  expect((refused.payload as JsonRecord).code).toBe(code);
  expect((refused.payload as JsonRecord).error).toBe(message);
}

function attemptIdFor(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function delegateAttemptFromController(
  fixture: ProofFixture,
  target: JsonRecord | ExecutionTarget,
  attemptId: string,
  prompt: string,
): Promise<ApiResult> {
  // ONE POST per invocation — never an automatic dispatch retry (a 409
  // duplicate outcome is an answer, not a failure, and is never re-sent by
  // this helper). Readiness is the fixture's read-only served-catalog gate
  // in buildFixture. Callers that intentionally send duplicates (redelivery,
  // the race test) issue each request explicitly.
  return api(fixture.controller.api, 'POST', '/api/orchestration/delegations', {
    body: { prompt, target, attemptId, clientTurnId: attemptId },
    headers: operatorHeaders(fixture.controllerOperator),
  });
}

/**
 * Authorized exact-attempt lookup against the ACTUAL executing receiver.
 * There is no controller-side lookup in this slice: the controller serves
 * only its own local claim store, so the lookup goes to the receiver over
 * the SAME delegation peer credential the claim is keyed by (never an
 * operator or browser credential). Frontend/controller tracking of the
 * projection remains next-slice work.
 */
async function lookupAttemptOnReceiver(
  fixture: ProofFixture,
  attemptId: string,
  credential: string,
): Promise<ApiResult> {
  return api(
    fixture.receiver.api,
    'GET',
    `/api/orchestration/delegations/attempts/${encodeURIComponent(attemptId)}`,
    { headers: operatorHeaders(credential) },
  );
}

/**
 * TRUE lost acknowledgement: forwards exactly ONE POST to the controller's
 * real delegations route, waits for the upstream answer, then destroys the
 * client connection WITHOUT sending any response bytes when the forward
 * produced the 200 dispatch answer — the client observes a socket error and
 * never learns the task handle, while the claim executed exactly once
 * upstream. A non-200 upstream answer is relayed verbatim (and reported) so
 * a missing prerequisite still fails loudly with its real cause instead of
 * masquerading as a lost ACK. The proxy owns an ephemeral loopback port,
 * serves the single request, and is closed before returning — no owned
 * listener outlives the call.
 */
async function postAttemptThroughLostAckProxy(
  fixture: ProofFixture,
  target: JsonRecord,
  attemptId: string,
  prompt: string,
): Promise<{
  forwards: number;
  upstreamStatus: number;
  clientThrew: boolean;
  relayed: unknown;
}> {
  const upstreamBase = fixture.controller.api;
  const operatorHeader = operatorHeaders(fixture.controllerOperator);
  let forwards = 0;
  let upstreamStatus = 0;
  const server = createServer((req, res) => {
    forwards += 1;
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      void (async () => {
        try {
          const upstream = await fetch(
            `${upstreamBase}/api/orchestration/delegations`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: operatorHeader.Authorization ?? '',
              },
              body: Buffer.concat(chunks).toString('utf8'),
              signal: AbortSignal.timeout(20_000),
            },
          );
          upstreamStatus = upstream.status;
          const text = await upstream.text();
          if (upstream.status === 200) {
            // The forward executed exactly once upstream; the ACK is lost
            // on the wire — the client gets a socket error, never the 200.
            req.socket.destroy();
            return;
          }
          res.writeHead(upstream.status, {
            'content-type': 'application/json',
          });
          res.end(text);
        } catch {
          if (!res.writableEnded) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ proxyError: 'upstream unreachable' }));
          }
        }
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('lost-ACK proxy did not bind a loopback port');
  let clientThrew = false;
  let relayed: unknown = null;
  try {
    relayed = await api(
      `http://127.0.0.1:${address.port}`,
      'POST',
      '/api/orchestration/delegations',
      {
        body: { prompt, target, attemptId, clientTurnId: attemptId },
        headers: operatorHeaders(fixture.controllerOperator),
      },
    );
  } catch {
    clientThrew = true;
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  return { forwards, upstreamStatus, clientThrew, relayed };
}

/**
 * Resolve an attempt SOLELY from its known id: poll the authorized lookup
 * until it reports `accepted` with the real task AND initial turn. The
 * claim may still be preparing while the first turn starts, so a single
 * immediate read is not the oracle — convergence to accepted is.
 */
async function pollLookupAccepted(
  fixture: ProofFixture,
  attemptId: string,
): Promise<JsonRecord> {
  let view: JsonRecord | undefined;
  await poll('the lost-ACK lookup to accept', 240_000, async () => {
    const lookedUp = await lookupAttemptOnReceiver(
      fixture,
      attemptId,
      fixture.delegationCredential,
    );
    if (lookedUp.status !== 200) return false;
    const data = (lookedUp.payload as JsonRecord).data as
      | JsonRecord
      | undefined;
    if (data?.state !== 'accepted') return false;
    view = data;
    return true;
  });
  if (!view) throw new Error('the lost-ACK lookup never accepted');
  return view;
}

/** Collect turnIds from durable turn.started evidence inside an events payload. */
function collectTurnStartedIds(payload: unknown): string[] {
  const ids: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (value && typeof value === 'object') {
      const row = value as Record<string, unknown>;
      if (row.method === 'turn.started' && typeof row.turnId === 'string')
        ids.push(row.turnId);
      for (const entry of Object.values(row)) visit(entry);
    }
  };
  visit(payload);
  return ids;
}

/** Captured per-request no-effect oracle: launch delta + usage delta. */
interface EffectBaseline {
  launches: number;
  usageByModel: JsonRecord;
}

async function captureEffectBaseline(
  fixture: ProofFixture,
): Promise<EffectBaseline> {
  const usage = await api(fixture.receiver.api, 'GET', '/api/analytics/usage', {
    headers: operatorHeaders(fixture.receiverLocalCredential),
  });
  expect(usage.status, JSON.stringify(usage.payload)).toBe(200);
  const stats = ((usage.payload as JsonRecord).data ?? {}) as JsonRecord;
  return {
    launches: (await fixture.museExecLaunches()).length,
    usageByModel: (stats.byModel ?? {}) as JsonRecord,
  };
}

async function assertNoProviderEffect(
  fixture: ProofFixture,
  baseline: EffectBaseline,
): Promise<void> {
  const launches = await fixture.museExecLaunches();
  expect(
    launches.length - baseline.launches,
    'muse exec launched after a refusal',
  ).toBe(0);
  // Captured DELTA of the receiver's model usage counters: identical before
  // and after the refusal. (Lifetime emptiness is NOT the oracle; the turn
  // in the positive test may legitimately create rows.)
  const usage = await api(fixture.receiver.api, 'GET', '/api/analytics/usage', {
    headers: operatorHeaders(fixture.receiverLocalCredential),
  });
  expect(usage.status).toBe(200);
  const stats = ((usage.payload as JsonRecord).data ?? {}) as JsonRecord;
  expect((stats.byModel ?? {}) as JsonRecord).toEqual(baseline.usageByModel);
}

test.describe
  .serial('portable receiver live proof (#484/#106)', () => {
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      // Two Station boots plus the full offer/pairing chain exceed the
      // default 30s hook timeout; the setup gets its own explicit budget.
      testInfo.setTimeout(600_000);
      try {
        fixture = await buildFixture();
      } catch (error) {
        setupError = error as Error;
        throw error;
      }
      // The controller MUST NOT hold an offer: the controller/receiver split
      // means sender-side admission would mask receiver refusals. Read the
      // controller's fixture config and assert the contribution scope absent.
      const controllerConfig = JSON.parse(
        await readFile(
          join(fixture.controllerHome, 'config', 'app.json'),
          'utf8',
        ),
      ) as JsonRecord;
      expect(controllerConfig.contribution ?? null).toBeNull();
    });

    test('Fleet checks the exact remote Project, honors a pause, and resumes without launching the comparison', async () => {
      test.setTimeout(120_000);
      const current = fixture!;
      const local = await mintLocalOperatorCredential(
        current.controllerHome,
        current.controller.api,
        current.controller.ui,
      );
      const sender = operatorHeaders(local);
      const receiver = operatorHeaders(current.receiverLocalCredential);
      const peer = operatorHeaders(current.delegationCredential);
      const baseline = await captureEffectBaseline(current);
      const policy = '/api/project-contributions/capacity';
      const query = '/api/project-contributions/query';
      const placement = '/api/project-contributions/placement';
      const preview = '/api/feature-previews/station-fleet-dashboard';
      const offer = {
        portableProjectId: current.portableProjectId,
        resourceId: current.resourceId,
      };
      const identity = await api(
        current.controller.api,
        'GET',
        `/api/projects/${CONTROLLER_SLUG}/identity`,
        { headers: sender },
      );
      expect(identity.status).toBe(200);
      const peers = await api(
        current.controller.api,
        'GET',
        '/api/environments/peers',
        { headers: sender },
      );
      expect(peers.status).toBe(200);
      const { environmentId, updatedAt } = peers.payload.data.find(
        (row: JsonRecord) =>
          row.environmentId === current.receiverEnvironmentId,
      );
      const input = {
        ...offer,
        projectSlug: CONTROLLER_SLUG,
        localProjectId: identity.payload.data.association.localProjectId,
        destinations: [{ environmentId, updatedAt }],
        agentId: current.museAgentSlug,
      };
      const compare = () =>
        api(current.controller.api, 'POST', placement, {
          headers: sender,
          body: input,
        });
      expect((await compare()).status).toBe(404);
      for (const [base, headers] of [
        [current.controller.api, sender],
        [current.receiver.api, receiver],
      ] as const) {
        const enabled = await api(base, 'PUT', preview, {
          headers,
          body: { enabled: true },
        });
        expect(enabled.status, JSON.stringify(enabled.payload)).toBe(200);
      }
      const before = await api(current.receiver.api, 'GET', policy, {
        headers: receiver,
      });
      expect(before.status).toBe(200);
      expect(before.payload.data).toMatchObject({
        active: 0,
        draining: false,
        maxConcurrent: null,
      });
      const read = await api(current.receiver.api, 'POST', query, {
        headers: peer,
        body: offer,
      });
      expect(read.status).toBe(200);
      expect(read.payload.data).not.toHaveProperty('runnerCapacity');
      const check = await compare();
      expect(check.status, JSON.stringify(check.payload)).toBe(200);
      expect(check.payload.data).toMatchObject({
        recommendedId: environmentId,
        candidates: [
          { environmentId, outcome: 'available', capacity: { active: 0 } },
        ],
      });
      const change = (expectedRevision: number, draining: boolean) =>
        api(current.receiver.api, 'PUT', policy, {
          headers: receiver,
          body: {
            expectedRevision,
            draining,
            maxConcurrent: draining ? 1 : null,
          },
        });
      const paused = await change(before.payload.data.revision, true);
      expect(paused.status).toBe(200);
      expect((await change(before.payload.data.revision, false)).status).toBe(
        409,
      );
      const blocked = await compare();
      expect(blocked.payload.data).toMatchObject({
        recommendedId: null,
        candidates: [{ outcome: 'draining', capacity: { available: 0 } }],
      });
      const refused = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
      );
      expect(refused.status, JSON.stringify(refused.payload)).toBe(403);
      expect(refused.payload.code).toBe('receiver_draining');
      await assertNoProviderEffect(current, baseline);
      const resumed = await change(paused.payload.data.revision, false);
      expect(resumed.status).toBe(200);
      expect((await compare()).payload.data.recommendedId).toBe(environmentId);
      for (const [base, headers] of [
        [current.controller.api, sender],
        [current.receiver.api, receiver],
      ] as const) {
        expect(
          (
            await api(base, 'PUT', preview, {
              headers,
              body: { enabled: false },
            })
          ).status,
        ).toBe(200);
      }
    });

    test('Flow races two requests for one issue, starts one real receiver turn and releases the exact claim', async () => {
      test.setTimeout(600_000);
      const current = fixture!;
      const base = current.controller.api;
      const headers = operatorHeaders(
        await mintLocalOperatorCredential(
          current.controllerHome,
          base,
          current.controller.ui,
        ),
      );
      const receiver = operatorHeaders(current.receiverLocalCredential);
      const preview = '/api/feature-previews/station-fleet-dashboard';
      const stations = [
        [base, headers],
        [current.receiver.api, receiver],
      ] as const;
      const project = `/api/projects/${CONTROLLER_SLUG}`;
      const list = project + '/work-items';
      const endpoint = list + '/assignments';
      const get = async (path: string) => {
        const reply = await api(base, 'GET', path, { headers });
        expect(reply.status, JSON.stringify(reply.payload)).toBe(200);
        return reply.payload.data;
      };
      const claim = () =>
        get(list + '/claim?subjectId=' + encodeURIComponent(FLOW_ISSUE));
      const act = (body: unknown) =>
        api(base, 'POST', endpoint, { headers, body });
      for (const [origin, auth] of stations) {
        expect(
          (
            await api(origin, 'PUT', preview, {
              headers: auth,
              body: { enabled: true },
            })
          ).status,
        ).toBe(200);
      }
      try {
        const board = await get(list);
        expect(board.providers).toContainEqual(
          expect.objectContaining({
            identity: expect.objectContaining({ kind: 'flow-agents-github' }),
            available: true,
            items: [
              expect.objectContaining({
                workItemRef: FLOW_ISSUE,
                status: 'ready',
              }),
            ],
          }),
        );
        const localProjectId = (await get(project + '/identity')).association
          .localProjectId;
        const { environmentId, updatedAt } = (
          await get('/api/environments/peers')
        ).find(
          (row: JsonRecord) =>
            row.environmentId === current.receiverEnvironmentId,
        );
        expect(await claim()).toMatchObject({ state: 'free' });
        const baseline = await captureEffectBaseline(current);
        const send = () =>
          act({
            action: 'send',
            input: {
              requestId: randomUUID(),
              localProjectId,
              portableProjectId: current.portableProjectId,
              resourceId: current.resourceId,
              workItemRef: FLOW_ISSUE,
              agentId: current.museAgentSlug,
              environmentId,
              peerUpdatedAt: updatedAt,
            },
          });
        const responses = await Promise.all([send(), send()]);
        expect(
          responses.map((row) => row.status).sort(),
          JSON.stringify(responses),
        ).toEqual([200, 409]);
        const accepted = responses.find((row) => row.status === 200)!.payload
          .data;
        expect(accepted).toMatchObject({
          state: 'accepted',
          workItemRef: FLOW_ISSUE,
          environmentId,
          taskId: expect.stringMatching(/^task:/),
          turnId: expect.any(String),
        });
        const held = await claim();
        expect(held).toMatchObject({
          state: 'claimed',
          actor: {
            host: environmentId,
            runtime: 'station',
            sessionId: expect.any(String),
          },
        });
        const lookup = await pollLookupAccepted(current, held.actor.sessionId);
        expect(lookup).toMatchObject({
          taskId: accepted.taskId,
          turnId: accepted.turnId,
        });
        await poll(
          'the matched receiver turn to release its Flow claim',
          240_000,
          async () => {
            const checked = await act({
              action: 'check',
              requestId: accepted.requestId,
              localProjectId,
            });
            expect(checked.status, JSON.stringify(checked.payload)).toBe(200);
            return checked.payload.data.state === 'closed';
          },
        );
        expect(
          await get(
            endpoint + '?localProjectId=' + encodeURIComponent(localProjectId),
          ),
        ).toEqual([
          expect.objectContaining({
            requestId: accepted.requestId,
            state: 'closed',
            outcome: 'completed',
            turnId: accepted.turnId,
            taskId: accepted.taskId,
          }),
        ]);
        expect(await claim()).toMatchObject({ state: 'free' });
        const launches = (await current.museExecLaunches()).slice(
          baseline.launches,
        );
        expect(launches).toHaveLength(1);
        expect(launches[0]!.cwd).toBe(current.receiverExecutionRoot);
        expect(launches[0]!.argv).toContain('echo');
        expect(
          launches[0]!.argv.some((arg) =>
            arg.includes('portable-proof/repo#593'),
          ),
        ).toBe(true);
      } finally {
        for (const [origin, auth] of stations)
          expect(
            (
              await api(origin, 'PUT', preview, {
                headers: auth,
                body: { enabled: false },
              })
            ).status,
          ).toBe(200);
      }
    });

    test('delegates a project-portable turn and completes it on the receiver via the echo provider', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const turnToken = `portable-proof-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;

      const delegated = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        `Return this token unchanged: ${turnToken}`,
      );
      expect(delegated.status, JSON.stringify(delegated.payload)).toBe(200);
      const handle = (delegated.payload as JsonRecord).data as JsonRecord;
      const resolution = handle.resolution as JsonRecord;
      const taskId = handle.taskId as string;
      expect(taskId).toBeTruthy();

      // DECLARED receipt: the receiver's own environment resolved it. (The
      // handle is the RECEIVER's projection of the task, so its environment
      // names the receiver by id; `kind` is the receiver's self-view.)
      expect(handle.environment).toMatchObject({
        id: current.receiverEnvironmentId,
      });
      expect(resolution.environmentId).toBe(current.receiverEnvironmentId);
      const workspace = resolution.workspace as JsonRecord;
      expect(workspace?.cwd).toBe(current.receiverExecutionRoot);

      // ACTUAL launch observation: exactly ONE new muse exec, spawned INSIDE
      // the receiver's nested execution root, carrying THIS turn's unique
      // token and the echo provider flag in its argv — the launch identity of
      // the current turn, matched on parsed argv elements only.
      await poll('the muse exec launch observation', 120_000, async () => {
        const launches = await current.museExecLaunches();
        return launches.some(
          (entry) =>
            entry.cwd === current.receiverExecutionRoot &&
            entry.argv.some((arg) => arg.includes(turnToken)),
        );
      });
      const launchesAfter = await current.museExecLaunches();
      const turnLaunches = launchesAfter.slice(baseline.launches);
      expect(turnLaunches.length).toBe(1);
      expect(turnLaunches[0]!.cwd).toBe(current.receiverExecutionRoot);
      expect(turnLaunches[0]!.argv).toContain('--provider');
      expect(turnLaunches[0]!.argv).toContain('echo');
      expect(turnLaunches[0]!.argv.some((arg) => arg.includes(turnToken))).toBe(
        true,
      );

      // PROVIDER output, read from the authoritative receiver conversation.
      const readReceiverSnapshot = async () => {
        const observed = await api(
          current.receiver.api,
          'GET',
          `/api/orchestration/delegations/${encodeURIComponent(taskId)}`,
          { headers: operatorHeaders(current.delegationCredential) },
        );
        return {
          status: observed.status,
          data: (observed.payload as JsonRecord)?.data as
            | JsonRecord
            | undefined,
          error: (observed.payload as JsonRecord)?.error,
        };
      };
      await poll(
        'the delegated turn to complete on the receiver',
        240_000,
        async () => {
          const data = await readReceiverSnapshot();
          return (
            data.status === 200 &&
            (data.data?.status === 'completed' ||
              data.data?.status === 'failed')
          );
        },
      );
      const receiverSnapshot = await readReceiverSnapshot();
      expect(receiverSnapshot.status, JSON.stringify(receiverSnapshot)).toBe(
        200,
      );
      expect(receiverSnapshot.data?.status).toBe('completed');
      expect(receiverSnapshot.data?.provider).toBe('muse');
      expect(receiverSnapshot.data?.projectSlug).toBe(RECEIVER_SLUG);

      const events = await api(
        current.receiver.api,
        'GET',
        `/api/orchestration/delegations/${encodeURIComponent(taskId)}/events`,
        { headers: operatorHeaders(current.delegationCredential) },
      );
      expect(events.status, JSON.stringify(events.payload)).toBe(200);
      const eventText = JSON.stringify(events.payload);
      expect(
        eventText,
        'the receiver conversation never recorded the echo provider answer; the echo output is kept separate from the declared receipt and the launch observation',
      ).toMatch(new RegExp(`echo:[\\s\\S]*${turnToken}`));

      // Controller convergence, with the exact lag samples preserved as
      // evidence (see the artifact report for the investigated cause).
      const convergence: Array<Record<string, unknown>> = [];
      let controllerSnapshot:
        | Awaited<ReturnType<typeof readControllerSnapshot>>
        | undefined;
      const readControllerSnapshot = async (): Promise<{
        status: number;
        data: JsonRecord | undefined;
        error: unknown;
      }> => {
        const observed = await api(
          current.controller.api,
          'GET',
          `/api/orchestration/delegations/${encodeURIComponent(taskId)}?environmentId=${encodeURIComponent(current.receiverEnvironmentId)}`,
          { headers: operatorHeaders(current.controllerOperator) },
        );
        return {
          status: observed.status,
          data: (observed.payload as JsonRecord)?.data as
            | JsonRecord
            | undefined,
          error: (observed.payload as JsonRecord)?.error,
        };
      };
      await poll('the controller snapshot to converge', 300_000, async () => {
        controllerSnapshot = await readControllerSnapshot();
        if (
          controllerSnapshot.status !== 200 ||
          (controllerSnapshot.data?.status !== 'completed' &&
            controllerSnapshot.data?.status !== 'failed')
        )
          convergence.push({
            at: new Date().toISOString(),
            taskId,
            environmentId: current.receiverEnvironmentId,
            via: 'controller',
            status: controllerSnapshot.status,
            error: controllerSnapshot.error,
          });
        return (
          controllerSnapshot.status === 200 &&
          (controllerSnapshot.data?.status === 'completed' ||
            controllerSnapshot.data?.status === 'failed')
        );
      });
      expect(
        controllerSnapshot?.data?.status,
        `the controller snapshot never converged; lag samples: ${JSON.stringify(convergence)}`,
      ).toBe('completed');
      console.log(
        `[portable-proof] controller convergence samples for ${taskId}: ${JSON.stringify(convergence)}`,
      );
    });

    // #2875 slice 1: version-matched execution on the receiver's existing
    // checkout. The requirement rides the real controller → receiver peer
    // hop as the `project-portable-prepared` variant with an attempt id; the
    // receiver's real git-commit adapter reads its own checkout.
    test('#2875 #6400 matches a published review revision to the receiver Agent and initial turn through the SDK', async () => {
      test.setTimeout(600_000);
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const source = { cwd: join(current.root, 'controller', CONTROLLER_SLUG) };
      const commit = (
        await run('git', ['rev-parse', 'refs/heads/review'], source)
      ).stdout.trim();
      const replacement = (
        await run('git', ['rev-parse', 'HEAD'], source)
      ).stdout.trim();
      expect(commit).not.toBe(replacement);
      const controller = {
        credential: current.controllerOperator,
        credentialOrigin: current.controller.api,
      };
      const peer = {
        credential: current.delegationCredential,
        credentialOrigin: current.receiver.api,
      };
      const turnToken = reviewAttemptId;
      const request = {
        target: preparedDelegationTarget(current, commit),
        attemptId: reviewAttemptId,
        prompt: `Review ${commit} at service/inner/PROOF.md:1. Report uncertainty. Reference ${turnToken}.`,
      };
      const handle = await delegateTask(
        current.controller.api,
        request,
        controller,
      );
      expect(handle.turnId).toBeTruthy();
      expect(handle.target).toEqual({
        kind: 'agent',
        id: current.museAgentSlug,
      });
      const resolution = handle.resolution;
      if (!resolution?.preparation) throw new Error('Missing revision receipt');
      expect(resolution.environmentId).toBe(current.receiverEnvironmentId);
      expect(resolution.workspace?.cwd).toBe(current.receiverExecutionRoot);
      // DECLARED receipt: path-free, "matched when checked", no setup.
      const preparation = resolution.preparation;
      expect(preparation).toMatchObject({
        protocol: 'station.execution-preparation/v1',
        mode: 'existing-realization',
        resourceId: current.resourceId,
        requested: { scheme: 'git-commit', value: commit },
        observed: { scheme: 'git-commit', value: commit },
        guarantee: 'version-matched-when-checked',
        trackedChanges: 'none',
        setup: 'not-performed',
      });
      expect(typeof preparation.untrackedFiles).toBe('number');
      expect(JSON.stringify(preparation)).not.toContain(
        current.receiverCheckout,
      );

      // ACTUAL launch in the checked checkout's execution root, THIS turn.
      await poll('the prepared muse exec launch', 120_000, async () =>
        (await current.museExecLaunches()).some(
          (entry) =>
            entry.cwd === current.receiverExecutionRoot &&
            entry.argv.some((arg) => arg.includes(turnToken)),
        ),
      );
      const turnLaunches = (await current.museExecLaunches()).slice(
        baseline.launches,
      );
      expect(turnLaunches.length).toBe(1);
      expect(turnLaunches[0]!.cwd).toBe(current.receiverExecutionRoot);

      const claim = await lookupDelegationAttempt(
        current.receiver.api,
        reviewAttemptId,
        peer,
      );
      expect(claim).toMatchObject({
        state: 'accepted',
        attemptId: reviewAttemptId,
        taskId: handle.taskId,
        turnId: handle.turnId,
        workspaceRevision: {
          resourceId: current.resourceId,
          scheme: 'git-commit',
          value: commit,
          // The claim retains admission time. The handle reports a fresh
          // check immediately before Session start.
          checkedAt: expect.any(String),
        },
      });
      expect(Date.parse(claim.workspaceRevision!.checkedAt)).toBeGreaterThan(0);
      expect(Date.parse(preparation.checkedAt)).toBeGreaterThan(0);
      const readReply = () =>
        observeDelegatedTaskEvents(
          current.controller.api,
          handle.taskId,
          { environmentId: current.receiverEnvironmentId },
          controller,
        );
      await poll('the prepared turn to complete', 240_000, async () => {
        const page = await readReply();
        return ['completed', 'failed', 'canceled'].includes(page.status);
      });
      const page = await readReply();
      expect(page).toMatchObject({
        status: 'completed',
        taskId: claim.taskId,
        sessionId: handle.sessionId,
        target: handle.target,
        provider: 'muse',
      });
      const replies = page.events.filter(
        (event) =>
          event.method === 'turn.completed' && event.turnId === claim.turnId,
      );
      expect(replies).toHaveLength(1);
      expect(replies[0]?.text).toContain('echo:');
      expect(replies[0]?.text).toContain(request.prompt);

      const settled = await captureEffectBaseline(current);
      await expect(
        delegateTask(current.controller.api, request, controller),
      ).rejects.toMatchObject({
        status: 409,
        code: 'delegation_attempt_exists',
      });
      await expect(
        delegateTask(
          current.controller.api,
          {
            ...request,
            target: preparedDelegationTarget(current, replacement),
          },
          controller,
        ),
      ).rejects.toMatchObject({
        status: 409,
        code: 'delegation_attempt_conflict',
      });
      expect(
        await lookupDelegationAttempt(
          current.receiver.api,
          reviewAttemptId,
          peer,
        ),
      ).toEqual(claim);
      await assertNoProviderEffect(current, settled);
    });

    test('#2875 a mismatched version refuses on the receiver before any provider effect', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      // A's unpublished replacement is absent from B's review checkout.
      const controllerHead = (
        await run('git', ['rev-parse', 'HEAD'], {
          cwd: join(current.root, 'controller', CONTROLLER_SLUG),
        })
      ).stdout.trim();
      const receiverHead = (
        await run('git', ['rev-parse', 'HEAD'], {
          cwd: current.receiverCheckout,
        })
      ).stdout.trim();
      expect(controllerHead).toMatch(/^[0-9a-f]{40}$/);
      expect(controllerHead).not.toBe(receiverHead);
      const baseline = await captureEffectBaseline(current);
      const attemptId = attemptIdFor('prepared-mismatch');
      const refused = await delegateAttemptFromController(
        current,
        preparedDelegationTarget(current, controllerHead),
        attemptId,
        'This turn must never reach a provider',
      );
      expect(refused.status, JSON.stringify(refused.payload)).toBe(403);
      expect((refused.payload as JsonRecord).code).toBe(
        'execution_preparation_version_mismatch',
      );
      expect((refused.payload as JsonRecord).error).toBe(
        'The offered Project resource is not at the requested version.',
      );
      // Copy is fixed: neither commit nor any path crosses the hop.
      const wire = JSON.stringify(refused.payload);
      expect(wire).not.toContain(receiverHead);
      expect(wire).not.toContain(current.receiverCheckout);
      await assertNoProviderEffect(current, baseline);
      // The refusal is recorded on the #485 claim and readable by lookup.
      const lookedUp = await lookupAttemptOnReceiver(
        current,
        attemptId,
        current.delegationCredential,
      );
      expect(lookedUp.status).toBe(200);
      expect((lookedUp.payload as JsonRecord).data).toMatchObject({
        state: 'refused',
        refusalCode: 'execution_preparation_version_mismatch',
      });
    });

    test('#2875 controls: plain portable and plain directory dispatch carry no preparation receipt', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const waitForCompletion = async (started: ApiResult) => {
        const taskId = ((started.payload as JsonRecord).data as JsonRecord)
          .taskId as string;
        expect(taskId).toBeTruthy();
        await poll(
          'the control turn to finish on the receiver',
          120_000,
          async () => {
            const response = await api(
              current.receiver.api,
              'GET',
              `/api/orchestration/delegations/${encodeURIComponent(taskId)}`,
              { headers: operatorHeaders(current.delegationCredential) },
            );
            const data = (response.payload as JsonRecord)?.data as
              | JsonRecord
              | undefined;
            return response.status === 200 && data?.status === 'completed';
          },
        );
      };
      const portable = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        `Return this token unchanged: portable-control-${Date.now()}`,
      );
      expect(portable.status, JSON.stringify(portable.payload)).toBe(200);
      const portableResolution = (
        (portable.payload as JsonRecord).data as JsonRecord
      ).resolution as JsonRecord;
      expect(portableResolution.environmentId).toBe(
        current.receiverEnvironmentId,
      );
      expect(portableResolution.preparation).toBeUndefined();
      await waitForCompletion(portable);

      const target = {
        environment: { kind: 'saved', id: current.receiverEnvironmentId },
        agent: current.museAgentSlug,
        workspace: { kind: 'directory', cwd: current.receiverExecutionRoot },
      };
      const prompt = `Return this token unchanged: directory-control-${Date.now()}`;
      const refused = await delegateFromController(current, target, prompt);
      expect(refused.status, JSON.stringify(refused.payload)).toBe(400);
      expect((refused.payload as JsonRecord).error).toContain(
        'choose a working folder',
      );

      const scopePath = `/api/pairing/devices/${encodeURIComponent(current.peerDeviceId)}/scope`;
      const headers = operatorHeaders(current.receiverOperator);
      const scope = PAIRING_SCOPE_PRESETS.delegation;
      const promoted = await api(current.receiver.api, 'POST', scopePath, {
        body: { scope: [...scope, PAIRING_SCOPE_CODING_EXEC] },
        headers,
      });
      expect(promoted.status, JSON.stringify(promoted.payload)).toBe(200);

      let directory: ApiResult;
      try {
        directory = await delegateFromController(current, target, prompt);
        expect(directory.status, JSON.stringify(directory.payload)).toBe(200);
        await waitForCompletion(directory);
      } finally {
        const restored = await api(current.receiver.api, 'POST', scopePath, {
          body: { scope },
          headers,
        });
        expect(restored.status, JSON.stringify(restored.payload)).toBe(200);
      }
      const directoryResolution = (
        (directory.payload as JsonRecord).data as JsonRecord
      ).resolution as JsonRecord;
      expect(directoryResolution.environmentId).toBe(
        current.receiverEnvironmentId,
      );
      expect((directoryResolution.workspace as JsonRecord).cwd).toBe(
        current.receiverExecutionRoot,
      );
      expect(directoryResolution.preparation).toBeUndefined();
    });

    test('continues a portable task under a fresh offer admission on the receiver', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const firstToken = `portable-proof-first-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const delegated = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        `Return this token unchanged: ${firstToken}`,
      );
      expect(delegated.status, JSON.stringify(delegated.payload)).toBe(200);
      const taskId = ((delegated.payload as JsonRecord).data as JsonRecord)
        .taskId as string;
      expect(taskId).toBeTruthy();
      // The first turn completes on the receiver before the follow-up.
      await poll(
        'the first delegated turn to complete on the receiver',
        240_000,
        async () => {
          const observed = await api(
            current.receiver.api,
            'GET',
            `/api/orchestration/delegations/${encodeURIComponent(taskId)}`,
            { headers: operatorHeaders(current.delegationCredential) },
          );
          const data = (observed.payload as JsonRecord)?.data as
            | JsonRecord
            | undefined;
          return (
            observed.status === 200 &&
            (data?.status === 'completed' || data?.status === 'failed')
          );
        },
      );
      continuedTaskId = taskId;

      // The follow-up goes through the CONTROLLER (saved peer credential)
      // to the receiver's continue route, which mints a FRESH admission
      // from the thread's own persisted marker — the body carries no
      // portable ids at all.
      const followToken = `portable-proof-continue-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const continued = await api(
        current.controller.api,
        'POST',
        `/api/orchestration/delegations/${encodeURIComponent(taskId)}/continue`,
        {
          body: {
            message: `Return this token unchanged: ${followToken}`,
            clientTurnId: followToken,
            environmentId: current.receiverEnvironmentId,
          },
          headers: operatorHeaders(current.controllerOperator),
        },
      );
      expect(continued.status, JSON.stringify(continued.payload)).toBe(200);

      // ACTUAL launch observation: the follow-up spawns a muse exec
      // INSIDE the receiver's nested execution root, carrying the
      // follow-up token. Token-scoped (not count-scoped), matched on the
      // strictly parsed launch records only — no regex fallback across
      // raw text, no skipped records.
      const followUpLaunch = async () => {
        const launches = await current.museExecLaunches();
        return launches.find(
          (entry) =>
            entry.cwd === current.receiverExecutionRoot &&
            entry.argv.some((arg) => arg.includes(followToken)),
        );
      };
      await poll(
        'the follow-up muse exec launch observation',
        120_000,
        async () => (await followUpLaunch()) !== undefined,
      );
      const observed = await followUpLaunch();
      expect(
        observed,
        'no launch record names the follow-up token in the receiver execution root',
      ).toBeTruthy();
      expect(observed!.cwd).toBe(current.receiverExecutionRoot);
      expect(observed!.argv.some((arg) => arg.includes(followToken))).toBe(
        true,
      );

      // PROVIDER output for the follow-up, from the receiver conversation.
      await poll(
        'the follow-up turn to complete on the receiver',
        240_000,
        async () => {
          const events = await api(
            current.receiver.api,
            'GET',
            `/api/orchestration/delegations/${encodeURIComponent(taskId)}/events`,
            { headers: operatorHeaders(current.delegationCredential) },
          );
          return (
            events.status === 200 &&
            JSON.stringify(events.payload).includes(followToken)
          );
        },
      );
      const events = await api(
        current.receiver.api,
        'GET',
        `/api/orchestration/delegations/${encodeURIComponent(taskId)}/events`,
        { headers: operatorHeaders(current.delegationCredential) },
      );
      expect(events.status, JSON.stringify(events.payload)).toBe(200);
      expect(JSON.stringify(events.payload)).toMatch(
        new RegExp(`echo:[\\s\\S]*${followToken}`),
      );
    });

    test('a lost create acknowledgement resolves to the exact task and turn via lookup alone', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const attemptId = attemptIdFor('claim-proof');
      const turnToken = `claim-proof-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const prompt = `Return this token unchanged: ${turnToken}`;

      // GENUINE response loss: ONE POST is forwarded to the controller's real
      // peer forward and executes there (the proxy observed the upstream
      // 200); the 200 response never reaches this client (socket destroyed),
      // so from here on the test knows ONLY the attempt id it chose — the
      // create response is never observed, never parsed, never asserted.
      const loss = await postAttemptThroughLostAckProxy(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        attemptId,
        prompt,
      );
      expect(loss.forwards).toBe(1);
      expect(
        loss.clientThrew,
        `expected the ACK to be lost; upstream answered ${loss.upstreamStatus} with ${JSON.stringify(loss.relayed)}`,
      ).toBe(true);
      expect(loss.upstreamStatus).toBe(200);

      // Resolve SOLELY from the known attempt id: the authorized lookup
      // converges to accepted with the ACTUAL task AND the real initial
      // turn — no re-POST, no second effect.
      const view = await pollLookupAccepted(current, attemptId);
      expect(view.attemptId).toBe(attemptId);
      const taskId = view.taskId as string;
      expect(taskId).toBeTruthy();
      const turnId = view.turnId as string;
      expect(typeof turnId).toBe('string');
      expect(turnId.length).toBeGreaterThan(0);
      // Session creation is not turn acceptance: the accepted turn id is the
      // real provider turn, not the task/session handle.
      expect(turnId).not.toBe(taskId);

      // ACTUAL launch observation: exactly ONE new muse exec, spawned INSIDE
      // the receiver's nested execution root, carrying THIS turn's unique
      // token — the opt-in create reached the actual receiver over the real
      // peer forward and executed there exactly once despite the lost ACK.
      await poll(
        'the claimed muse exec launch observation',
        120_000,
        async () => {
          const launches = await current.museExecLaunches();
          return launches.some(
            (entry) =>
              entry.cwd === current.receiverExecutionRoot &&
              entry.argv.some((arg) => arg.includes(turnToken)),
          );
        },
      );
      const launchesAfterCreate = await current.museExecLaunches();
      expect(launchesAfterCreate.length - baseline.launches).toBe(1);

      // The turn reaches a terminal state on the receiver; the FINAL
      // assertion requires completed (not merely terminal) with the exact
      // requested echo output — the poll below admits `failed` only as a
      // transient read, never as the verdict. The observed snapshot rides
      // the failure message (test output only, never a committed artifact).
      const readReceiverSnapshot = async () => {
        const observed = await api(
          current.receiver.api,
          'GET',
          `/api/orchestration/delegations/${encodeURIComponent(taskId)}`,
          { headers: operatorHeaders(current.delegationCredential) },
        );
        return {
          status: observed.status,
          data: (observed.payload as JsonRecord)?.data as
            | JsonRecord
            | undefined,
          raw: observed.payload,
        };
      };
      await poll(
        'the claimed turn to complete on the receiver',
        240_000,
        async () => {
          const snapshot = await readReceiverSnapshot();
          return (
            snapshot.status === 200 &&
            (snapshot.data?.status === 'completed' ||
              snapshot.data?.status === 'failed')
          );
        },
      );
      const receiverSnapshot = await readReceiverSnapshot();
      expect(receiverSnapshot.status, JSON.stringify(receiverSnapshot)).toBe(
        200,
      );
      expect(
        receiverSnapshot.data,
        `the claimed turn did not complete: ${JSON.stringify(receiverSnapshot)}`,
      ).toMatchObject({ status: 'completed' });

      // ...and it names a turn the receiver durably evidenced: the lookup's
      // turnId must appear in the conversation's turn.started evidence — and
      // the free echo fixture's EXACT requested output must be present in the
      // conversation, proving the provider executed the requested prompt.
      // (Failure detail rides the assertion message: test output only.)
      const claimedEvents = await api(
        current.receiver.api,
        'GET',
        `/api/orchestration/delegations/${encodeURIComponent(taskId)}/events`,
        { headers: operatorHeaders(current.delegationCredential) },
      );
      expect(claimedEvents.status, JSON.stringify(claimedEvents.payload)).toBe(
        200,
      );
      expect(
        JSON.stringify(claimedEvents.payload),
        'the receiver conversation never recorded the exact requested echo output',
      ).toMatch(new RegExp(`echo:[\\s\\S]*${turnToken}`));
      // The lookup's turnId must appear in the conversation's turn.started
      // evidence (reusing the events payload asserted above).
      const evidencedTurns = collectTurnStartedIds(claimedEvents.payload);
      expect(
        evidencedTurns,
        'the accepted turn id is not in the receiver turn evidence',
      ).toContain(turnId);

      // A second lookup (read-only, no re-POST, no provider invocation)
      // resolves identically, with no new launch.
      const relookedUp = await lookupAttemptOnReceiver(
        current,
        attemptId,
        current.delegationCredential,
      );
      expect(relookedUp.status).toBe(200);
      expect((relookedUp.payload as JsonRecord).data).toEqual(view);
      const launchesAfterLookup = await current.museExecLaunches();
      expect(launchesAfterLookup.length).toBe(launchesAfterCreate.length);

      claimedAttemptId = attemptId;
      claimedPrompt = prompt;
      claimedTaskId = taskId;
      claimedTurnId = turnId;
    });

    test('redelivered identical attempt joins instead of executing again', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      expect(
        claimedAttemptId,
        'the claim test must prove a claim first',
      ).toBeTruthy();
      const baseline = await captureEffectBaseline(current);
      const redelivered = await delegateAttemptFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        claimedAttemptId!,
        claimedPrompt!,
      );
      // Already accepted: the receiver names the one real task AND its real
      // initial turn — a lost ACK resolves here, never a second effect.
      expect(redelivered.status, JSON.stringify(redelivered.payload)).toBe(409);
      expect((redelivered.payload as JsonRecord).code).toBe(
        'delegation_attempt_exists',
      );
      expect((redelivered.payload as JsonRecord).attemptId).toBe(
        claimedAttemptId,
      );
      expect((redelivered.payload as JsonRecord).taskId).toBe(claimedTaskId);
      expect((redelivered.payload as JsonRecord).turnId).toBe(claimedTurnId);
      await assertNoProviderEffect(current, baseline);
    });

    test('concurrent identical attempts start exactly one session and one initial turn', async () => {
      test.setTimeout(600_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const attemptId = attemptIdFor('claim-race');
      const prompt = `Return this token unchanged: claim-race-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const target = delegationTarget(current) as unknown as JsonRecord;

      const outcomes = await Promise.all([
        delegateAttemptFromController(current, target, attemptId, prompt),
        delegateAttemptFromController(current, target, attemptId, prompt),
        delegateAttemptFromController(current, target, attemptId, prompt),
      ]);
      const winners = outcomes.filter((outcome) => outcome.status === 200);
      const joiners = outcomes.filter((outcome) => outcome.status === 409);
      // Exactly one create wins; every other identical request joins the
      // claim (pending while the winner runs, exists once it accepted).
      expect(winners.length).toBe(1);
      expect(joiners.length).toBe(outcomes.length - 1);
      for (const joiner of joiners) {
        expect((joiner.payload as JsonRecord).attemptId).toBe(attemptId);
        expect([
          'delegation_attempt_pending',
          'delegation_attempt_exists',
        ]).toContain((joiner.payload as JsonRecord).code);
      }
      const winnerTaskId = (
        (winners[0]!.payload as JsonRecord).data as JsonRecord
      ).taskId as string;
      for (const joiner of joiners) {
        if (
          (joiner.payload as JsonRecord).code === 'delegation_attempt_exists'
        ) {
          expect((joiner.payload as JsonRecord).taskId).toBe(winnerTaskId);
        }
      }

      // Exactly ONE session and ONE initial turn for the whole race.
      await poll('the single raced launch observation', 120_000, async () => {
        const launches = await current.museExecLaunches();
        return launches.length - baseline.launches >= 1;
      });
      // Let stragglers land, then assert no second effect ever started.
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      const launchesAfter = await current.museExecLaunches();
      expect(launchesAfter.length - baseline.launches).toBe(1);

      // The winner completes; the lookup names exactly its task.
      await poll(
        'the raced turn to complete on the receiver',
        240_000,
        async () => {
          const observed = await api(
            current.receiver.api,
            'GET',
            `/api/orchestration/delegations/${encodeURIComponent(winnerTaskId)}`,
            { headers: operatorHeaders(current.delegationCredential) },
          );
          const data = (observed.payload as JsonRecord)?.data as
            | JsonRecord
            | undefined;
          return (
            observed.status === 200 &&
            (data?.status === 'completed' || data?.status === 'failed')
          );
        },
      );
      const lookedUp = await lookupAttemptOnReceiver(
        current,
        attemptId,
        current.delegationCredential,
      );
      expect(lookedUp.status).toBe(200);
      expect((lookedUp.payload as JsonRecord).data).toMatchObject({
        attemptId,
        state: 'accepted',
        taskId: winnerTaskId,
      });
      // Exactly ONE initial turn for the whole race — launch counts alone
      // cannot prove this (the provider may reuse a process), so the durable
      // turn.started evidence is the oracle: one distinct turn id, and it is
      // the turn the accepted lookup names.
      const raceEvents = await api(
        current.receiver.api,
        'GET',
        `/api/orchestration/delegations/${encodeURIComponent(winnerTaskId)}/events`,
        { headers: operatorHeaders(current.delegationCredential) },
      );
      expect(raceEvents.status, JSON.stringify(raceEvents.payload)).toBe(200);
      const racedTurns = [
        ...new Set(collectTurnStartedIds(raceEvents.payload)),
      ];
      expect(
        racedTurns,
        `the race started ${racedTurns.length} distinct turns, not one`,
      ).toHaveLength(1);
      expect(((lookedUp.payload as JsonRecord).data as JsonRecord).turnId).toBe(
        racedTurns[0],
      );
    });

    test('mismatched intent under the same attempt key conflicts without effect', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      expect(
        claimedAttemptId,
        'the claim test must prove a claim first',
      ).toBeTruthy();
      const baseline = await captureEffectBaseline(current);
      const conflicted = await delegateAttemptFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
        claimedAttemptId!,
        `A DIFFERENT validated request under the same key: ${Date.now()}`,
      );
      expect(conflicted.status, JSON.stringify(conflicted.payload)).toBe(409);
      expect((conflicted.payload as JsonRecord).code).toBe(
        'delegation_attempt_conflict',
      );
      expect((conflicted.payload as JsonRecord).attemptId).toBe(
        claimedAttemptId,
      );
      // The conflict names no handle: the original claim stands undisclosed.
      expect((conflicted.payload as JsonRecord).taskId).toBeUndefined();
      expect((conflicted.payload as JsonRecord).turnId).toBeUndefined();
      await assertNoProviderEffect(current, baseline);
      // The original accepted claim is untouched by the mismatch.
      const lookedUp = await lookupAttemptOnReceiver(
        current,
        claimedAttemptId!,
        current.delegationCredential,
      );
      expect(lookedUp.status).toBe(200);
      expect((lookedUp.payload as JsonRecord).data).toEqual({
        attemptId: claimedAttemptId,
        state: 'accepted',
        taskId: claimedTaskId,
        turnId: claimedTurnId,
      });
    });

    test('wrong-grant and operator lookups disclose nothing', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      expect(
        claimedAttemptId,
        'the claim test must prove a claim first',
      ).toBeTruthy();
      // An operator credential is not a delegation peer grant: refused with
      // the typed caller code and no claim data.
      const operatorLookup = await lookupAttemptOnReceiver(
        current,
        claimedAttemptId!,
        current.receiverOperator,
      );
      expect(
        operatorLookup.status,
        JSON.stringify(operatorLookup.payload),
      ).toBe(403);
      expect((operatorLookup.payload as JsonRecord).code).toBe(
        'delegation_attempt_caller_unsupported',
      );
      expect((operatorLookup.payload as JsonRecord).taskId).toBeUndefined();
      expect((operatorLookup.payload as JsonRecord).turnId).toBeUndefined();

      // A DIFFERENT live delegation grant sees `none` under the same attempt
      // id — the tuple key never discloses another grant's task or turn.
      const offer = await api(
        current.receiver.api,
        'POST',
        '/api/pairing/offers',
        {
          body: {
            endpoint: current.receiver.api,
            scope: current.delegationScope,
            kind: 'delegation',
          },
          headers: operatorHeaders(current.receiverOperator),
        },
      );
      expect(offer.status, JSON.stringify(offer.payload)).toBe(201);
      const offerData = offer.payload as JsonRecord;
      const pairingRequest = await api(
        current.receiver.api,
        'POST',
        '/.well-known/station/v1/pairing/request',
        {
          body: {
            deviceName: 'Claim-proof second grant',
            showsMatchNumber: true,
            offerId: offerData.offerId,
            proof: offerData.challenge,
          },
          headers: { Origin: current.receiver.ui },
        },
      );
      expect(
        pairingRequest.status,
        JSON.stringify(pairingRequest.payload),
      ).toBe(202);
      const requestData = pairingRequest.payload as JsonRecord;
      const confirmed = await api(
        current.receiver.api,
        'POST',
        `/api/pairing/requests/${encodeURIComponent(requestData.requestId as string)}/confirm`,
        {
          headers: operatorHeaders(current.receiverOperator),
          body: { matchNumber: requestData.matchNumber },
        },
      );
      expect(confirmed.status, JSON.stringify(confirmed.payload)).toBe(200);
      const exchanged = await api(
        current.receiver.api,
        'POST',
        '/.well-known/station/v1/pairing/exchange',
        {
          body: {
            offerId: offerData.offerId,
            proof: offerData.challenge,
            requestId: requestData.requestId,
          },
          headers: { Origin: current.receiver.ui },
        },
      );
      expect(exchanged.status, JSON.stringify(exchanged.payload)).toBe(200);
      const exchangeData = exchanged.payload as JsonRecord;
      const secondCredential = exchangeData.credential as string;
      const secondDeviceId = (exchangeData.device as JsonRecord | undefined)
        ?.id as string;
      expect(secondCredential).toBeTruthy();
      expect(secondDeviceId).toBeTruthy();
      expect(secondDeviceId).not.toBe(current.peerDeviceId);

      const crossGrant = await lookupAttemptOnReceiver(
        current,
        claimedAttemptId!,
        secondCredential,
      );
      expect(crossGrant.status, JSON.stringify(crossGrant.payload)).toBe(200);
      expect((crossGrant.payload as JsonRecord).data).toEqual({
        attemptId: claimedAttemptId,
        state: 'none',
      });

      // And once that grant is revoked, its lookup is refused outright —
      // again with no claim data.
      const revoked = await api(
        current.receiver.api,
        'DELETE',
        `/api/pairing/devices/${encodeURIComponent(secondDeviceId)}`,
        { headers: operatorHeaders(current.receiverOperator) },
      );
      expect(revoked.status, JSON.stringify(revoked.payload)).toBe(200);
      const revokedLookup = await lookupAttemptOnReceiver(
        current,
        claimedAttemptId!,
        secondCredential,
      );
      expect(revokedLookup.status, JSON.stringify(revokedLookup.payload)).toBe(
        401,
      );
      expect((revokedLookup.payload as JsonRecord).taskId).toBeUndefined();
      expect((revokedLookup.payload as JsonRecord).turnId).toBeUndefined();

      // A duplicate create over the revoked grant never reaches a claim: it
      // is refused at authority, with no provider effect.
      const baseline = await captureEffectBaseline(current);
      const revokedCreate = await api(
        current.receiver.api,
        'POST',
        '/api/orchestration/delegations',
        {
          body: {
            prompt: claimedPrompt,
            target: delegationTarget(current) as unknown as JsonRecord,
            attemptId: claimedAttemptId,
            clientTurnId: claimedAttemptId,
          },
          headers: operatorHeaders(secondCredential),
        },
      );
      expect(revokedCreate.status, JSON.stringify(revokedCreate.payload)).toBe(
        401,
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('refuses an undeclared resource at the receiver, over the real peer hop', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      // The controller holds NO offer, so nothing sender-side can pre-refuse:
      // the wrong-resource intent reaches the RECEIVER, whose offer does not
      // declare the second resource.
      const refused = await delegateFromController(
        current,
        delegationTarget(current, {
          resourceId: OTHER_REMOTE_CANONICAL,
        }) as unknown as JsonRecord,
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
      // The same intent refused DIRECTLY at the receiver answers identically —
      // proving the controller relayed the receiver's own closed refusal.
      const direct = await api(
        current.receiver.api,
        'POST',
        '/api/orchestration/delegations',
        {
          body: {
            prompt: 'direct receiver check',
            clientTurnId: attemptIdFor('direct'),
            target: delegationTarget(current, {
              resourceId: OTHER_REMOTE_CANONICAL,
            }) as unknown as JsonRecord,
          },
          headers: operatorHeaders(current.delegationCredential),
        },
      );
      expectPortableRefusal(
        direct,
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('refuses an unknown portable project identity at the receiver', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const refused = await delegateFromController(
        current,
        delegationTarget(current, {
          portableProjectId: 'portable-id-never-offered',
        }) as unknown as JsonRecord,
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('joins on portable identity, not slug: an equal slug with a different identity cannot be offered', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      // A receiver-local project with the CONTROLLER's slug but a different
      // checkout (different remote, therefore a different manifest id). If
      // slug were the join, offering it under the controller's portable id
      // would have to succeed.
      const sameSlugCheckout = join(current.root, 'receiver', CONTROLLER_SLUG);
      await createFixtureCheckout(sameSlugCheckout, OTHER_REMOTE);
      const created = await api(current.receiver.api, 'POST', '/api/projects', {
        body: {
          name: 'Same slug, different identity',
          slug: CONTROLLER_SLUG,
          workingDirectory: sameSlugCheckout,
        },
        headers: operatorHeaders(current.receiverOperator),
      });
      expect(created.status, JSON.stringify(created.payload)).toBe(201);
      const prepared = await api(
        current.receiver.api,
        'POST',
        `/api/projects/${CONTROLLER_SLUG}/identity/prepare`,
        { headers: operatorHeaders(current.receiverOperator) },
      );
      expect(prepared.status, JSON.stringify(prepared.payload)).toBe(200);
      const otherIdentityView = (prepared.payload as JsonRecord)
        .data as JsonRecord;
      const otherId = (otherIdentityView.identity as JsonRecord).id as string;
      expect(otherId).not.toBe(current.portableProjectId);
      const otherProjectId = (
        (created.payload as JsonRecord).data as JsonRecord
      ).id as string;

      const refusedOffer = await api(
        current.receiver.api,
        'PUT',
        '/api/project-contributions/offer',
        {
          body: {
            portableProjectId: current.portableProjectId,
            localProjectId: otherProjectId,
            resourceId: OTHER_REMOTE_CANONICAL,
            expected: null,
            enabled: true,
          },
          headers: operatorHeaders(current.receiverLocalCredential),
        },
      );
      expect(refusedOffer.status, JSON.stringify(refusedOffer.payload)).toBe(
        404,
      );
      expect((refusedOffer.payload as JsonRecord).error).toBe(
        'Project contribution is unavailable.',
      );
    });

    test('refuses when the saved environment does not match the receiver handshake', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const peerLabel = 'Portable proof misnamed environment';
      // The controller must refuse before dispatch when a different Station
      // answers at the saved address.
      const misnamed = await api(
        current.controller.api,
        'POST',
        '/api/environments/peers',
        {
          body: {
            environmentId: 'portable-proof-wrong-environment',
            apiBase: current.receiver.api,
            credential: current.delegationCredential,
            scope: current.delegationScope,
            label: peerLabel,
          },
          headers: operatorHeaders(current.controllerOperator),
        },
      );
      expect(misnamed.status, JSON.stringify(misnamed.payload)).toBe(201);
      const refused = await delegateFromController(
        current,
        delegationTarget(current, {
          environmentId: 'portable-proof-wrong-environment',
        }) as unknown as JsonRecord,
      );
      expect(refused.status, JSON.stringify(refused.payload)).toBe(400);
      expect(refused.payload).toEqual({
        success: false,
        error: `Paired Station '${peerLabel}' is not ready: Identity mismatch · a different Station answers at this address`,
      });
      const removed = await api(
        current.controller.api,
        'DELETE',
        '/api/environments/peers/portable-proof-wrong-environment',
        { headers: operatorHeaders(current.controllerOperator) },
      );
      expect(removed.status, JSON.stringify(removed.payload)).toBe(200);
      await assertNoProviderEffect(current, baseline);
    });

    test('refuses with the unavailable code when the receiver checkout drifts off the offered resource', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      // Drift the receiver checkout away from the offered canonical remote
      // (fixture-local mutation only). The offer is still on, the association
      // is unchanged, but the resource can no longer verify as bound — the
      // receiver must refuse with the unavailable code, never re-target.
      await run('git', ['remote', 'remove', 'origin'], {
        cwd: current.receiverCheckout,
      });
      const refused = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_unavailable',
        'The offered Project resource is unavailable.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('refuses after the operator withdraws the offer', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const withdrawn = await api(
        current.receiver.api,
        'PUT',
        '/api/project-contributions/offer',
        {
          body: {
            portableProjectId: current.portableProjectId,
            localProjectId: current.receiverLocalProjectId,
            resourceId: current.resourceId,
            expected: current.offerConfig,
            enabled: false,
          },
          headers: operatorHeaders(current.receiverLocalCredential),
        },
      );
      expect(withdrawn.status, JSON.stringify(withdrawn.payload)).toBe(200);
      const refused = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('refuses a portable continue after the operator withdraws the offer', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      expect(
        continuedTaskId,
        'the continuation test must complete a portable task first',
      ).toBeTruthy();
      const baseline = await captureEffectBaseline(current);
      // The offer is withdrawn (previous test). The follow-up reaches the
      // receiver over the real peer hop, the receiver's fresh mint finds
      // no current offer, and the controller relays the receiver's own
      // closed refusal — same code and 403, never a bare 4xx — with no
      // provider effect.
      const refused = await api(
        current.controller.api,
        'POST',
        `/api/orchestration/delegations/${encodeURIComponent(continuedTaskId!)}/continue`,
        {
          body: {
            message: 'follow-up after withdrawal',
            clientTurnId: attemptIdFor('withdrawn'),
            environmentId: current.receiverEnvironmentId,
          },
          headers: operatorHeaders(current.controllerOperator),
        },
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_not_offered',
        'This Station does not currently offer execution for the requested Project resource.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('stops honoring a revoked peer credential with the typed authority refusal', async () => {
      test.setTimeout(120_000);
      test.fixme(setupError !== undefined, 'setup failed');
      const current = fixture!;
      const baseline = await captureEffectBaseline(current);
      const readClaim = () =>
        lookupDelegationAttempt(current.receiver.api, reviewAttemptId, {
          credential: current.delegationCredential,
          credentialOrigin: current.receiver.api,
        });
      expect(await readClaim()).toMatchObject({
        state: 'accepted',
        attemptId: reviewAttemptId,
      });
      const revoked = await api(
        current.receiver.api,
        'DELETE',
        `/api/pairing/devices/${encodeURIComponent(current.peerDeviceId)}`,
        { headers: operatorHeaders(current.receiverOperator) },
      );
      expect(revoked.status, JSON.stringify(revoked.payload)).toBe(200);

      await expect(readClaim()).rejects.toMatchObject({ status: 401 });

      // The SAME credential is refused by the receiver on the contribution
      // query it was previously authorized for — exact 401.
      const query = await api(
        current.receiver.api,
        'POST',
        '/api/project-contributions/query',
        {
          body: {
            portableProjectId: current.portableProjectId,
            resourceId: current.resourceId,
          },
          headers: operatorHeaders(current.delegationCredential),
        },
      );
      expect(query.status, JSON.stringify(query.payload)).toBe(401);

      // And the controller turns the peer's authority failure into the
      // actionable typed refusal — never a controller-local 401, never relayed
      // peer text, never a plain 400.
      const refused = await delegateFromController(
        current,
        delegationTarget(current) as unknown as JsonRecord,
      );
      expectPortableRefusal(
        refused,
        'receiver_execution_authority_changed',
        'Portable execution authority changed before forwarding.',
      );
      await assertNoProviderEffect(current, baseline);
    });

    test('#6400 returns a signed Plan review to its Task using only local operator credentials after peer revocation', async () => {
      test.setTimeout(300_000);
      const current = fixture!;
      const lookup = await lookupAttemptOnReceiver(
        current,
        reviewAttemptId,
        current.delegationCredential,
      );
      expect(lookup.status).toBe(401);
      await exerciseReview(current, CONTROLLER_SLUG);
    });
  });
