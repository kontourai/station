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
import { STATION_OWNER_ONLY_SIGNED_IN } from '../../bootstrap/account-bound-device-gate.js';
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
  const viewed = vi.fn();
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
      viewed();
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

  const accept = (
    send: typeof fixture.operatorRequest,
    slug = 'review-project',
  ) =>
    send(`/api/projects/${slug}/flow/runs/run-1/exception`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gate: STOPPED_GATE,
        reason: 'Known, tracked elsewhere',
        authority: 'Fixture',
      }),
    });

  const nothing = {
    items: [],
    pendingCount: 0,
    needsYouCount: 0,
    needsYouCountByProject: {},
  };
  const pairing = fixture.security.devicePairing;
  const pairByCode = (deviceName: string, kind: 'device' | 'delegation') => {
    const offer = pairing.createOffer({
      endpoint: fixtureOrigin,
      scope: 'orchestration:read orchestration:operate',
      kind,
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName,
      source: 'pairing-code',
      requesterPosition: 'unproven',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
  };
  const browser = pairByCode('Paired browser', 'device');
  expect(pairing.credentialLocality(browser.credential)).toBeUndefined();
  // A member's own device and their session on an ordinary paired browser.
  for (const [person, slug] of [
    [reviewer, 'review-project'],
    [mover, 'private-project'],
  ] as const) {
    const projects = await fixture.request(person!, '/api/projects');
    expect(projects.status, await projects.clone().text()).toBe(200);
    expect(await projects.json()).toMatchObject({ data: [{ slug }] });
    for (const credential of [person!.credential, browser.credential]) {
      const asMember: typeof fixture.operatorRequest = (path, init) =>
        fixture.request({ ...person!, credential }, path, init);
      const refusal =
        credential === browser.credential
          ? STATION_OWNER_ONLY_SIGNED_IN
          : { error: { code: 'account_bound_device_route_forbidden' } };
      for (const response of [
        await asMember('/api/attention'),
        await accept(asMember),
      ]) {
        expect(response.status, await response.clone().text()).toBe(403);
        expect(await response.json()).toEqual(refusal);
      }
      expect(viewed).not.toHaveBeenCalled();
    }
  }

  // Another Station holds the owner's approval to run Tasks here, and still is
  // refused before the Inbox is even asked.
  const { credential } = pairByCode('Another Station', 'delegation');
  const station = await fixture.app.request(`${fixtureOrigin}/api/attention`, {
    headers: { Authorization: `Bearer ${credential}` },
  });
  expect(station.status).toBe(403);
  expect(viewed).not.toHaveBeenCalled();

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

  // The computer's own proof still acts as the owner with a member cookie.
  const atComputer: typeof fixture.operatorRequest = (path, init = {}) =>
    fixture.operatorRequest(path, {
      ...init,
      headers: { ...init.headers, Cookie: reviewer!.cookie },
    });
  expect((await read(atComputer('/api/attention'))).items).toMatchObject([
    { kind: 'gate-exception', viewerCanAccept: true },
  ]);
  expect((await accept(atComputer, 'private-project')).status).toBe(201);
  expect(await read(fixture.operatorRequest('/api/attention'))).toMatchObject(
    nothing,
  );
});
