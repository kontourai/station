import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  fixtureOrigin,
  projectAuthorityFixture,
} from './helpers/project-authority-fixture.js';

test('the operator can write and read the Library, and account-bound members get a uniform refusal', async () => {
  const f = await projectAuthorityFixture();
  const base = (slug: string) => `/api/projects/${slug}/library`;
  const opened = base(f.project.slug);
  const privateProject = await f.projects.createProject({
    name: 'Private Project',
    slug: 'private',
    workingDirectory: f.checkout,
  });
  const write = await f.operatorRequest(`${opened}/uploads?path=note.txt`, {
    method: 'PUT',
    body: 'owner file',
  });
  expect(write.status, await write.clone().text()).toBe(201);
  expect(
    readFileSync(
      join(f.home, 'project-library', f.project.id, 'note.txt'),
      'utf8',
    ),
  ).toBe('owner file');
  const task = await f.graph.createTask({
    projectId: f.project.id,
    title: 'Review findings',
  });
  writeFileSync(join(f.checkout, 'report.txt'), 'kept task output');
  const keep = await f.operatorRequest(`/api/tasks/${task.id}/outputs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'keep-report',
      relativePath: 'report.txt',
      title: 'Report',
      declaredMediaType: 'text/plain',
    }),
  });
  expect(keep.status, await keep.clone().text()).toBe(201);
  const { data: output } = (await keep.json()) as { data: { id: string } };
  const outputPath = `/outputs/${output.id}/content`;
  const download = await f.operatorRequest(opened + outputPath);
  expect(download.status).toBe(200);
  expect(await download.text()).toBe('kept task output');

  const list = await f.operatorRequest(opened);
  expect(list.status, await list.clone().text()).toBe(200);
  expect(await list.json()).toMatchObject({
    data: {
      items: expect.arrayContaining([
        expect.objectContaining({ outputId: output.id }),
      ]),
    },
  });
  const content = await f.operatorRequest(
    `${opened}/uploads/content?path=note.txt`,
  );
  expect(content.status).toBe(200);
  expect(await content.text()).toBe('owner file');
  for (const [suffix, init] of [
    ['', {}],
    ['/uploads/content?path=note.txt', {}],
    ['/uploads?path=note.txt', { method: 'PUT', body: 'no' }],
    ['/uploads?path=note.txt', { method: 'DELETE' }],
    [outputPath, {}],
  ] as const) {
    const responses = await Promise.all(
      [f.project.slug, privateProject.slug, 'absent'].map((slug) =>
        f.request(f.people[0], `${base(slug)}${suffix}`, init),
      ),
    );
    expect(responses.map(({ status }) => status)).toEqual([403, 403, 403]);
    const bodies = await Promise.all(
      responses.map((response) => response.text()),
    );
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toMatchObject({
      error: { code: 'account_bound_device_route_forbidden' },
    });
  }
  expect(
    (
      await f.operatorRequest(`${opened}/uploads?path=note.txt`, {
        method: 'DELETE',
      })
    ).status,
  ).toBe(200);
});

test('a plain paired device gets one answer for every Project, with or without a member signed in', async () => {
  const f = await projectAuthorityFixture();
  const other = await f.projects.createProject({
    name: 'Private Project',
    slug: 'private',
    workingDirectory: f.checkout,
  });
  const pairing = f.security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: fixtureOrigin,
    scope: 'orchestration:read orchestration:operate',
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Ordinary test device',
    requesterPosition: 'unproven',
    source: 'same-origin',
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
  expect(pairing.credentialHasOwnerStanding(credential)).toBe(false);
  const path = (slug: string) => `/api/projects/${slug}/library`;
  expect((await f.operatorRequest(path(f.project.slug))).status).toBe(200);
  // Whether a Project exists is never told: each way of asking gets one
  // answer for all three. Without a sign-in that's the route's 404; with a
  // member signed in on the device, the person gate answers first, the same
  // for every address, and says signing out helps.
  const answers = new Map<string, Set<string>>();
  for (const cookie of [undefined, f.people[0].cookie]) {
    const asked = cookie ? 'signed in' : 'not signed in';
    answers.set(asked, new Set());
    for (const slug of [f.project.slug, other.slug, 'absent']) {
      const response = await f.app.request(fixtureOrigin + path(slug), {
        headers: {
          Origin: fixtureOrigin,
          Authorization: `Bearer ${credential}`,
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
      // Headers that could tell something belong to the answer too.
      const telling = [...response.headers.entries()]
        .filter(
          ([name]) => name === 'cache-control' || name.startsWith('x-station-'),
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => `${name}=${value}`)
        .join(';');
      answers
        .get(asked)!
        .add(`${response.status} ${telling}\n${await response.text()}`);
    }
  }
  const only = (asked: string) => {
    const seen = [...answers.get(asked)!];
    expect(seen, asked).toHaveLength(1);
    const [head, ...body] = seen[0]!.split('\n');
    const [status] = head!.split(' ');
    return { status: Number(status), body: JSON.parse(body.join('\n')) };
  };
  expect(only('not signed in')).toEqual({
    status: 404,
    body: { success: false, error: 'Project not found' },
  });
  expect(only('signed in')).toMatchObject({
    status: 403,
    body: { success: false, code: 'station_owner_only' },
  });
});
