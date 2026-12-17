import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  discoverProjectTaskRoom,
  fetchProjectTaskRoomHistory,
  planProjectTaskRoomEdit,
  submitProjectTaskRoomBatch,
} from '@kontourai/station-sdk/client';
import { expect } from '@playwright/test';
import {
  funding,
  type Packet,
} from '../../examples/headless-agent/src/review-exchange';
import { taskReviewer } from '../../examples/headless-agent/src/task-review';

export async function exerciseReview(
  fixture: {
    root: string;
    controller: { api: string };
    receiver: { api: string };
    controllerOperator: string;
    receiverOperator: string;
    receiverEnvironmentId: string;
    museAgentSlug: string;
    museExecLaunches: () => Promise<{ cwd: string; argv: string[] }[]>;
  },
  projectId: string,
) {
  const api = fixture.controller.api;
  const auth = {
    credential: fixture.controllerOperator,
    credentialOrigin: api,
  };
  const request = async (
    origin: string,
    credential: string,
    path: string,
    method: string,
    body: unknown,
  ) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    expect(response.ok, value.error).toBe(true);
    return value.data;
  };
  const environment = (
    await (await fetch(`${api}/.well-known/station/v1`)).json()
  ).environmentId;
  expect(environment).not.toEqual(fixture.receiverEnvironmentId);
  const dbA = new DatabaseSync(join(fixture.root, 'source.sqlite'));
  const dbB = new DatabaseSync(join(fixture.root, 'reviewer.sqlite'));
  try {
    const source = {
      api,
      environment,
      credential: auth.credential,
      db: dbA,
      key: generateKeyPairSync('ed25519').privateKey,
    };
    const a = taskReviewer(source);
    const reviewer = {
      api: fixture.receiver.api,
      environment: fixture.receiverEnvironmentId,
      credential: fixture.receiverOperator,
      db: dbB,
      key: generateKeyPairSync('ed25519').privateKey,
    };
    const b = taskReviewer(reviewer);
    const preview = '/api/feature-previews/task-review';
    const { id: taskId } = await request(
      api,
      auth.credential,
      '/api/tasks',
      'POST',
      { projectId, title: 'PRIVATE-TASK-TITLE' },
    );
    const expires = Date.now() + 300_000;
    const yes = async () => true;
    await expect(a.invite(taskId, b.identity, expires, yes)).rejects.toThrow(
      'Enable Task review',
    );
    await request(api, auth.credential, preview, 'PUT', { enabled: true });
    const room = await discoverProjectTaskRoom(api, taskId, auth);
    expect(['opened', 'existing']).toContain(room.kind);
    async function edit(desiredText: string) {
      const plan = await planProjectTaskRoomEdit(
        api,
        taskId,
        {
          intentId: randomUUID(),
          desiredText,
          selection: { anchor: 0, focus: 0 },
        },
        auth,
      );
      if (plan.kind !== 'planned')
        throw new Error(`Edit planning failed: ${plan.kind}`);
      const result = await submitProjectTaskRoomBatch(
        api,
        taskId,
        { intentId: plan.intentId, intentDigest: plan.digest },
        auth,
      );
      expect(result).toMatchObject({ kind: 'committed', text: desiredText });
    }
    const text = 'Check the retry policy.\nCan a lost reply cause two charges?';
    await edit(text);
    const { id, packet: invitation } = await a.invite(
      taskId,
      b.identity,
      expires,
      async (preview) => {
        expect(preview.text).toBe(text);
        return true;
      },
    );
    const exchange: Packet[] = [invitation];
    const release = async (request: Packet) => {
      const grant = await a.release(id, request);
      exchange.push(request, grant);
      return grant;
    };
    const cwd = join(realpathSync(fixture.root), 'review-only');
    mkdirSync(cwd);
    const selection = { agent: fixture.museAgentSlug, cwd, funding } as const;
    const baseline = (await fixture.museExecLaunches()).length;
    await expect(
      b.start(invitation, a.identity, release, selection, yes),
    ).rejects.toThrow('Enable Task review');
    await request(reviewer.api, reviewer.credential, preview, 'PUT', {
      enabled: true,
    });
    await expect(
      b.start(
        invitation,
        a.identity,
        async () => {
          throw new Error('Source offline');
        },
        selection,
        yes,
      ),
    ).rejects.toThrow('Source offline');
    await expect(
      b.start(invitation, a.identity, release, selection, async () => false),
    ).rejects.toThrow('Execution canceled');
    expect(await fixture.museExecLaunches()).toHaveLength(baseline);
    expect(
      await b.start(
        invitation,
        a.identity,
        release,
        selection,
        async (preview) => {
          expect(preview).toMatchObject({ ...selection, text });
          return true;
        },
      ),
    ).toBe(id);
    const reopened = taskReviewer(reviewer);
    await expect(
      reopened.start(invitation, a.identity, release, selection, yes),
    ).rejects.toThrow('already attempted');
    let result: Packet | undefined;
    await expect
      .poll(
        async () => {
          result = await reopened.reply(
            id,
            { lines: [2], uncertainty: 'Echo only. No code was inspected.' },
            async (preview) => {
              expect(preview.answer).toContain('echo:');
              expect(preview.answer).toContain(text);
              return true;
            },
          );
          return Boolean(result);
        },
        { timeout: 120_000 },
      )
      .toBe(true);
    if (!result) throw new Error('Missing review');
    const launches = (await fixture.museExecLaunches()).slice(baseline);
    expect(launches).toHaveLength(1);
    expect(launches[0]?.cwd).toBe(cwd);
    expect(launches[0]?.argv).toContain('echo');
    for (const privateValue of [
      taskId,
      'PRIVATE-TASK-TITLE',
      fixture.root,
      auth.credential,
      reviewer.credential,
    ])
      expect(
        JSON.stringify([
          ...exchange,
          result,
          launches[0]?.argv.filter((arg) => arg.includes(text)),
        ]),
      ).not.toContain(privateValue);
    await expect(
      a.publish(id, { ...result, body: `${result.body} ` }, yes),
    ).rejects.toThrow('signature');
    await expect(a.publish(id, result, async () => false)).rejects.toThrow(
      'Import canceled',
    );
    expect((await a.publish(id, result, yes)).kind).toBe('committed');
    expect((await a.publish(id, result, yes)).kind).toBe('duplicate');
    const history = await fetchProjectTaskRoomHistory(api, taskId, {}, auth);
    if (history.kind !== 'available') throw new Error('Missing Task history');
    const posts = history.records.filter(
      (row) => row.body.kind === 'human-message' && row.body.text.includes(id),
    );
    expect(posts).toHaveLength(1);
    const message = posts[0]?.body;
    if (message?.kind !== 'human-message') throw new Error('Missing import');
    for (const part of [
      b.identity.environment,
      b.identity.key,
      selection.agent,
      'Plan lines 2',
      'Echo only',
      text,
    ])
      expect(message.text).toContain(part);
    const decision = await a.decide(id, result, 'reject', async (preview) => {
      expect(preview.plan).toBe(text);
      expect(preview.review.answer).toContain('echo:');
      expect(preview.text).not.toContain(text);
      return true;
    });
    expect(decision.kind).toBe('committed');
    const resumed = taskReviewer(source);
    const retry = await resumed.decide(id, result, 'reject', yes);
    expect(retry.kind).toBe('duplicate');
    expect(retry.receipt).toEqual(decision.receipt);
    await expect(resumed.decide(id, result, 'accept', yes)).rejects.toThrow(
      'Conflicting review decision',
    );
    const decided = await fetchProjectTaskRoomHistory(api, taskId, {}, auth);
    if (decided.kind !== 'available') throw new Error('Missing decision');
    const decisions = decided.records.filter(
      (row) =>
        row.body.kind === 'human-message' &&
        row.body.text.startsWith('Review rejected\n'),
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.body).toMatchObject({
      text: expect.stringContaining(`Review ${id} · SHA-256`),
    });
    await edit('Replacement revision');
    await expect(a.decide(id, result, 'reject', yes)).rejects.toThrow(
      'Plan changed',
    );
    await expect(a.publish(id, result, yes)).rejects.toThrow('Plan changed');
    const second = await a.invite(taskId, b.identity, expires, yes);
    await expect(
      b.start(
        second.packet,
        a.identity,
        (p) => a.release(second.id, p),
        selection,
        async (preview) => {
          a.revoke(preview.id);
          return true;
        },
      ),
    ).rejects.toThrow('revoked');
    expect(await fixture.museExecLaunches()).toHaveLength(baseline + 1);
  } finally {
    dbB.close();
    dbA.close();
  }
}
