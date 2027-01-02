/**
 * RD-2: a schedule one of the operator's devices made before every device
 * resolved to the operator carries that device's own id. It stays the
 * operator's, also once that device is removed, and another person never
 * reads or changes it.
 */
import { describe, expect, test } from 'vitest';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { composeAgentSchedule } from '../agent-schedule-composition.js';

const OLD_PHONE = 'human:device:11111111-1111-4111-8111-111111111111';
const PERSON = 'human:tailscale-serve:someone@example.test';

function compose(
  requester: string,
  more: Partial<Parameters<typeof composeAgentSchedule>[0]> = {},
) {
  return composeAgentSchedule({
    store: undefined,
    threadInbox: undefined,
    scope: {} as never,
    orchestration: {
      canUserReadConversation: () => false,
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: () => false,
      canUserMutateSession: () => false,
      currentConversationSessionId: (id: string) => id,
      readUsageLimitRecovery: async () => undefined,
    } as never,
    hosted: false,
    isInternalRequest: () => false,
    isRequestPrincipalCurrent: () => true,
    requestUserId: () => requester,
    readAuthorityFor: () => ({ mode: 'personal' }) as never,
    tenantFor: () => undefined,
    dispatchActor: () => ({}) as never,
    agentProject: async () => undefined,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    // The runtime's rule: the operator, and a device of theirs, current or
    // removed (kept as a note once its record is gone).
    isOperatorOwnerId: (id) =>
      id === LOCAL_OPERATOR_PRINCIPAL_ID || id === OLD_PHONE,
    ...more,
  });
}

const context = { req: { raw: new Request('https://station.example.test/') } };
const madeByOldPhone = {
  id: 'job-1',
  createdBy: { userId: OLD_PHONE },
} as never;
// A job for a chat that has not started yet: decided by its creator.
const dedicatedByOldPhone = {
  id: 'job-3',
  createdBy: { userId: OLD_PHONE },
  target: { kind: 'dedicated' },
} as never;

describe('a schedule an old device of the operator made stays the operator’s (RD-2)', () => {
  test('the operator reads and changes it; another person does neither', () => {
    const operator = compose(LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(
      operator.mayReadAutomationJob(context as never, madeByOldPhone),
    ).toBe(true);
    expect(
      operator.admitAutomationJob(context as never, madeByOldPhone),
    ).toMatchObject({ ok: true });

    expect(
      operator.mayReadAutomationJob(context as never, dedicatedByOldPhone),
    ).toBe(true);

    const person = compose(PERSON);
    expect(person.mayReadAutomationJob(context as never, madeByOldPhone)).toBe(
      false,
    );
    expect(
      person.mayReadAutomationJob(context as never, dedicatedByOldPhone),
    ).toBe(false);
    expect(
      person.admitAutomationJob(context as never, madeByOldPhone),
    ).toMatchObject({ ok: false });
  });

  test('a person’s own schedule is theirs and the operator’s to manage; another person never reads it', () => {
    const theirs = { id: 'job-2', createdBy: { userId: PERSON } } as never;
    expect(compose(PERSON).mayReadAutomationJob(context as never, theirs)).toBe(
      true,
    );
    expect(
      compose(LOCAL_OPERATOR_PRINCIPAL_ID).mayReadAutomationJob(
        context as never,
        theirs,
      ),
    ).toBe(true);
    expect(
      compose(
        'human:tailscale-serve:another@example.test',
      ).mayReadAutomationJob(context as never, theirs),
    ).toBe(false);
  });
});

describe('a run that went to no chat, but to a file', () => {
  const another = 'human:tailscale-serve:another@example.test';
  const by = (userId?: string) =>
    ({ id: 'job-6', ...(userId ? { createdBy: { userId } } : {}) }) as never;
  const mayRead = (who: string, job: never, run: object) =>
    compose(who).mayReadAutomationRun(context as never, job, run as never);

  // `null` says so; an older entry says nothing, and its job has no target.
  test.each([{ runTarget: null }, {}])(
    'is for who set the automation up and for the owner, and for nobody else (%o)',
    (run) => {
      for (const [who, job, open] of [
        [LOCAL_OPERATOR_PRINCIPAL_ID, by(LOCAL_OPERATOR_PRINCIPAL_ID), true],
        [OLD_PHONE, by(LOCAL_OPERATOR_PRINCIPAL_ID), true],
        [PERSON, by(LOCAL_OPERATOR_PRINCIPAL_ID), false],
        [PERSON, by(PERSON), true],
        [LOCAL_OPERATOR_PRINCIPAL_ID, by(PERSON), true],
        [another, by(PERSON), false],
        // Nobody recorded.
        [LOCAL_OPERATOR_PRINCIPAL_ID, by(), true],
        [PERSON, by(), false],
      ] as const)
        expect(mayRead(who, job, run), who).toBe(open);
    },
  );

  test('stays closed when the automation goes to a chat they may read by now', () => {
    const shared = {
      id: 'job-7',
      createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      target: { kind: 'conversation', conversationId: 'shared' },
    } as never;
    const reader = compose(PERSON, {
      orchestration: {
        canUserReadConversation: () => true,
        ownerWritesInSomebodyElses: () => false,
        canUserEndSession: () => false,
        canUserMutateSession: () => false,
        currentConversationSessionId: (id: string) => id,
      } as never,
    });
    expect(reader.mayReadAutomationJob(context as never, shared)).toBe(true);
    expect(
      reader.mayReadAutomationRun(context as never, shared, {
        runTarget: null,
      } as never),
    ).toBe(false);
    // And only who can change it is asked to.
    expect(reader.admitAutomationJob(context as never, shared)).toMatchObject({
      ok: false,
    });
  });
});

describe('a schedule that won’t run is the owner’s to sort out', () => {
  const held = (target?: object) =>
    ({
      id: 'job-4',
      wontRun: 'another-person',
      createdBy: { userId: PERSON },
      ...(target ? { target } : {}),
    }) as never;
  const theirChat = { kind: 'conversation', conversationId: 'their-chat' };

  test('only the owner acts for the owner', () => {
    for (const [who, owner] of [
      [LOCAL_OPERATOR_PRINCIPAL_ID, true],
      [OLD_PHONE, true],
      [PERSON, false],
    ] as const)
      expect(compose(who).actsForOwner(context as never), who).toBe(owner);
    expect(
      compose(LOCAL_OPERATOR_PRINCIPAL_ID, {
        isRequestPrincipalCurrent: () => false,
      }).actsForOwner(context as never),
    ).toBe(false);
  });

  test('the owner sees it and may turn it off or delete it, whoever’s chat it was for; its runs stay private', () => {
    const owner = compose(LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(owner.mayReadAutomationJob(context as never, held(theirChat))).toBe(
      true,
    );
    expect(
      owner.admitAutomationJob(context as never, held(theirChat)),
    ).toMatchObject({ ok: true });
    expect(
      owner.mayReadAutomationRun(context as never, held(theirChat), {
        runTarget: theirChat,
      } as never),
    ).toBe(false);
    // One that runs is not theirs to see for that.
    expect(
      owner.mayReadAutomationJob(
        context as never,
        {
          id: 'job-5',
          createdBy: { userId: PERSON },
          target: theirChat,
        } as never,
      ),
    ).toBe(false);
    const another = compose('human:tailscale-serve:another@example.test');
    expect(another.mayReadAutomationJob(context as never, held())).toBe(false);
  });

  test('taking it over never writes in somebody else’s chat', async () => {
    const owner = compose(LOCAL_OPERATOR_PRINCIPAL_ID, {
      agentOfConversation: async (id) =>
        id === 'their-chat' ? 'writer' : undefined,
    });
    const take = (target?: object) =>
      owner.takeOver(context as never, held(target));
    const me = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };
    expect(await take()).toEqual({ owner: me });
    expect(await take(theirChat)).toEqual({
      owner: me,
      runTarget: { kind: 'dedicated', agent: 'writer' },
    });
    expect(
      await take({
        kind: 'dedicated',
        agent: 'writer',
        conversationId: 'its-old-chat',
      }),
    ).toEqual({
      owner: me,
      runTarget: { kind: 'dedicated', agent: 'writer' },
    });
    expect(
      await take({ kind: 'conversation', conversationId: 'unknown' }),
    ).toEqual({ refused: 'agent-unknown' });
  });

  test('nobody but the owner takes one over', async () => {
    expect(await compose(PERSON).takeOver(context as never, held())).toEqual({
      refused: 'not-the-owner',
    });
  });
});

test.each([
  [true, 403, 'chat-part-somebody-elses'],
  [false, undefined, undefined],
])(
  'the owner points an automation at a chat they may write in, never at one with somebody else’s part (%s)',
  (somebodyElses, status, code) => {
    const operator = compose(LOCAL_OPERATOR_PRINCIPAL_ID, {
      orchestration: {
        canUserReadConversation: () => true,
        canUserMutateSession: () => !somebodyElses,
        ownerWritesInSomebodyElses: () => somebodyElses,
        currentConversationSessionId: (id: string) => id,
      } as never,
    });
    const admitted = operator.admitAutomationTarget(context as never, {
      kind: 'conversation',
      conversationId: 'chat',
    });
    expect(admitted).toMatchObject(
      somebodyElses ? { ok: false, status, code } : { ok: true },
    );
  },
);

test('in a chat they may only end things in, the owner pauses and deletes an automation, and does not run or change it', () => {
  const operator = compose(LOCAL_OPERATOR_PRINCIPAL_ID, {
    orchestration: {
      canUserReadConversation: () => false,
      canUserMutateSession: () => false,
      canUserEndSession: () => true,
      ownerWritesInSomebodyElses: () => true,
      currentConversationSessionId: (id: string) => id,
    } as never,
  });
  const job = {
    id: 'job-9',
    createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
    target: { kind: 'conversation', conversationId: 'chat' },
  } as never;
  expect(operator.admitAutomationJob(context as never, job)).toMatchObject({
    ok: false,
    status: 404,
  });
  expect(operator.admitAutomationJob(context as never, job, true)).toEqual({
    ok: true,
  });
});
