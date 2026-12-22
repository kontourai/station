/**
 * A launch over SSH may name the saved entry its caller reviewed
 * (`expectedSshProfileId`). A saved entry's id is minted once and a verified
 * entry never changes its host, Station or folder, so a different id is a
 * different destination.
 *
 * Real route, dispatch code, forwarder and saved-entry store. The SSH
 * connection is injected and the other Station's HTTP answers are stubbed: no
 * SSH process runs here.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { createRemoteStationForwarder } from '../../../services/remote-stations/remote-station-forwarder.js';
import { SshEnvironmentProfileStore } from '../../../services/ssh/ssh-environment-profile-store.js';
import type { SshEnvironmentView } from '../../../services/ssh/ssh-environment-service.js';
import { delegateTask } from '../../../tools/station-control-delegation.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const STUDIO = 'environment-studio';
const TUNNEL = 'http://127.0.0.1:45123';
const PEER = 'https://studio.example.test';
const REVIEWED_FOLDER = '/srv/reviewed';
const OTHER_FOLDER = '/srv/other';

const makeTempDir = trackTempDirs();
let launches: Array<{ origin: string; body: any }>;

beforeEach(() => {
  launches = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/.well-known/station/v1')
      return Response.json({
        environmentId: 'environment-here',
        capabilities: {},
      });
    if (
      url.pathname === '/api/orchestration/delegations' &&
      init?.method === 'POST'
    ) {
      launches.push({
        origin: url.origin,
        body: JSON.parse(String(init.body)),
      });
      return Response.json({
        success: true,
        data: {
          taskId: 'task:remote',
          sessionId: 'task:remote',
          status: 'dispatched',
        },
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function fixture() {
  const home = makeTempDir('ssh-dispatch-precondition-');
  const store = new SshEnvironmentProfileStore(home);
  await store.initialize();
  const save = async (folder: string) => {
    const { id } = await store.add({
      hostAlias: 'studio',
      remoteProjectPath: folder,
    });
    return verify(id, folder);
  };
  const verify = (id: string, folder: string) =>
    store.recordVerified(id, {
      environmentId: STUDIO,
      hostIdentity: 'host-studio',
      remoteHome: '/home/user',
      verifiedProjectPath: folder,
      workerProtocolVersion: 1,
    });
  const connected = (
    profile: SshEnvironmentView['profile'],
  ): SshEnvironmentView => ({
    profile,
    state: {
      phase: 'connected',
      localUrl: TUNNEL,
      instanceId: 'instance',
      bootId: 'boot',
      sha: 'revision',
      connectedAt: new Date().toISOString(),
    },
  });
  const connect = vi.fn(async (id: string) => {
    const saved = store.get(id)!;
    // As the real service does, connecting verifies and rewrites the entry.
    return connected(await verify(id, saved.verifiedProjectPath!));
  });
  let peerSaved = false;
  const forwarder = createRemoteStationForwarder({
    ssh: { list: () => store.list().map(connected), connect },
    peers: {
      get: () =>
        peerSaved
          ? ({
              environmentId: STUDIO,
              apiBase: PEER,
              scope: 'orchestration:operate',
              updatedAt: 7,
              credential: 'peer-credential',
              label: 'Studio',
            } as never)
          : null,
    },
  });
  const app = createOrchestrationRoutes(
    {} as never,
    {
      delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(home),
      eventBus: new EventBus(),
      logger: {
        debug: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
      },
      getUserId: () => 'operator',
      delegateTask: (input: Parameters<typeof delegateTask>[0]) =>
        delegateTask(input, undefined, forwarder),
    } as never,
  );
  const launch = (
    precondition: Record<string, unknown> = {},
    environment: object = { kind: 'saved', id: STUDIO },
  ) =>
    app.request('/delegations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        keyedTurnRequest({
          prompt: 'Review the intended checkout',
          target: { environment, agent: 'planner' },
          ...precondition,
        }),
      ),
    });
  return {
    store,
    save,
    verify,
    connect,
    launch,
    savePeer: () => {
      peerSaved = true;
    },
  };
}

async function expectRefused(response: Response) {
  expect(launches).toEqual([]);
  expect(response.status, await response.clone().text()).toBe(403);
  // The launcher offers its recovery by this code, the one a peer uses.
  expect(await response.json()).toMatchObject({
    success: false,
    code: 'receiver_execution_authority_changed',
  });
}

describe('POST /delegations with expectedSshProfileId', () => {
  test('refuses, before connecting, an entry replaced by another verified folder after the last read', async () => {
    const f = await fixture();
    const reviewed = await f.save(REVIEWED_FOLDER);
    // The browser's last read: exactly the entry it reviewed.
    expect(f.store.list().map(({ id }) => id)).toEqual([reviewed.id]);
    await f.store.remove(reviewed.id);
    await f.save(OTHER_FOLDER);

    await expectRefused(await f.launch({ expectedSshProfileId: reviewed.id }));
    expect(f.connect).not.toHaveBeenCalled();
  });

  test('refuses a removed entry instead of falling back to a direct peer', async () => {
    const f = await fixture();
    const reviewed = await f.save(REVIEWED_FOLDER);
    await f.store.remove(reviewed.id);
    f.savePeer();

    await expectRefused(await f.launch({ expectedSshProfileId: reviewed.id }));
  });

  test('refuses a target that resolves to this Station', async () => {
    const f = await fixture();
    const reviewed = await f.save(REVIEWED_FOLDER);

    await expectRefused(
      await f.launch(
        { expectedSshProfileId: reviewed.id },
        { kind: 'current' },
      ),
    );
  });

  test('launches an unchanged entry once in its folder, and a reconnect is not a change', async () => {
    const f = await fixture();
    const reviewed = await f.save(REVIEWED_FOLDER);
    await f.verify(reviewed.id, REVIEWED_FOLDER);

    const response = await f.launch({ expectedSshProfileId: reviewed.id });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      origin: TUNNEL,
      body: {
        target: { workspace: { kind: 'directory', cwd: REVIEWED_FOLDER } },
      },
    });
    // The precondition is this Station's own; the other Station never sees it.
    expect(launches[0]!.body).not.toHaveProperty('expectedSshProfileId');
  });

  test('without the field, launches in whichever folder is saved now, as before', async () => {
    const f = await fixture();
    const reviewed = await f.save(REVIEWED_FOLDER);
    await f.store.remove(reviewed.id);
    await f.save(OTHER_FOLDER);

    const response = await f.launch();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(launches.map(({ body }) => body.target.workspace.cwd)).toEqual([
      OTHER_FOLDER,
    ]);
  });
});
