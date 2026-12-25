import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { expect, test, vi } from 'vitest';
import {
  STOPPED_GATE,
  stopFlowRun,
  writeFlowDefinition,
} from '../../../services/flow/__tests__/helpers/stopped-flow-run.js';
import { FlowRunService } from '../../../services/flow/flow-run-service.js';
import { listStoppedFlowRuns } from '../../../services/flow/stopped-flow-runs.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import {
  fixtureOrigin,
  fixtureSupport,
  projectAuthorityFixture,
} from './helpers/project-authority-fixture.js';

/**
 * Real accounts through the real routes. The Inbox sends a stopped run only to
 * a person whose own press on "accept" the run's route would admit, so the two
 * are asked side by side: whoever is sent it gets 201, whoever is not, 403.
 */
test('the Inbox and the exception route agree about the owner, members of two Projects and another Station', async () => {
  const viewers: Parameters<AttentionProjectionService['list']>[1][] = [];
  fixtureSupport.attention = (flow, { flowRunProjects }) => {
    const projection = new AttentionProjectionService(
      { list: () => [] } as never,
      { listSessionReadModel: async () => [] } as never,
      flow,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { stoppedFlowRuns: () => listStoppedFlowRuns(flow, flowRunProjects!()) },
    );
    const list = projection.list.bind(projection);
    vi.spyOn(projection, 'list').mockImplementation((authority, viewer) => {
      viewers.push(viewer);
      return list(authority, viewer);
    });
    return projection;
  };
  const fixture = await projectAuthorityFixture();
  const elsewhere = join(fixture.home, '..', 'private');
  mkdirSync(elsewhere);
  const other = await fixture.projects.createProject({
    name: 'Private Project',
    slug: 'private-project',
    workingDirectory: elsewhere,
  });
  // One person stays in review-project; the other moves to private-project.
  const [reviewer, mover] = fixture.people;
  const membership = fixture.membership.service;
  const owned = {
    current: async () => ({
      principal: humanPrincipal('fixture', 'operator', 'Operator'),
      verifiedEmails: [],
    }),
    operator: async () => {},
  };
  const { scope } = await membership.enable(other.slug, other.id, owned);
  const invitation = await membership.invite(
    scope,
    {
      email: null,
      role: 'contributor',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    owned,
  );
  await membership.accept(invitation.token, {
    current: async () => ({ principal: mover!.principal, verifiedEmails: [] }),
    operator: async () => {},
  });
  const review = await membership.administration('review-project', owned);
  const old = review.members.find(
    ({ principal }) => principal.id === mover!.principal.id,
  );
  await membership.changeMember(
    review.scope,
    mover!.principal.id,
    old!.revision,
    { role: 'contributor', status: 'revoked' },
    owned,
  );
  for (const folder of [fixture.checkout, elsewhere]) {
    writeFlowDefinition(folder);
    await stopFlowRun(new FlowRunService(), folder, 'run-1');
  }
  const read = async (response: Response | Promise<Response>) => {
    const answered = await response;
    expect(answered.status, await answered.clone().text()).toBe(200);
    return ((await answered.json()) as { data: AttentionProjection }).data;
  };

  const accept = (send: typeof fixture.operatorRequest) =>
    send('/api/projects/review-project/flow/runs/run-1/exception', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gate: STOPPED_GATE,
        reason: 'Known, tracked elsewhere',
        authority: 'Fixture',
      }),
    });

  const readable = () => viewers.at(-1)?.readableProjectSlugs?.();
  const nothing = {
    items: [],
    pendingCount: 0,
    needsYouCount: 0,
    needsYouCountByProject: {},
  };
  // Each member, signed in to a browser the owner paired.
  for (const [person, slug] of [
    [reviewer, 'review-project'],
    [mover, 'private-project'],
  ] as const) {
    const asMember: typeof fixture.operatorRequest = (path, init = {}) =>
      fixture.operatorRequest(path, {
        ...init,
        headers: { ...(init.headers ?? {}), Cookie: person!.cookie },
      });
    expect(await read(asMember('/api/attention'))).toMatchObject(nothing);
    // Their Project filter answers on its own, whatever they may accept.
    expect(await readable()).toEqual(new Set([slug]));
    expect((await accept(asMember)).status).toBe(
      slug === 'review-project' ? 403 : 404,
    );
  }

  // Another Station holds the owner's approval to run Tasks here, and still is
  // refused before the Inbox is even asked.
  const pairing = fixture.security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: fixtureOrigin,
    scope: 'orchestration:read orchestration:operate',
    kind: 'delegation',
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Another Station',
    source: 'pairing-code',
    requesterPosition: 'unproven',
  });
  pairing.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  const { credential } = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
  const asked = viewers.length;
  const station = await fixture.app.request(`${fixtureOrigin}/api/attention`, {
    headers: { Authorization: `Bearer ${credential}` },
  });
  expect(station.status).toBe(403);
  expect(viewers).toHaveLength(asked);

  const owner = await read(fixture.operatorRequest('/api/attention'));
  expect(owner.items).toMatchObject([
    { kind: 'gate-exception', viewerCanAccept: true },
    { kind: 'gate-exception', viewerCanAccept: true },
  ]);
  expect(owner.needsYouCountByProject).toEqual({
    'private-project': 1,
    'review-project': 1,
  });
  expect((await accept(fixture.operatorRequest)).status).toBe(201);
  const after = await read(fixture.operatorRequest('/api/attention'));
  expect(after.needsYouCountByProject).toEqual({ 'private-project': 1 });
});
