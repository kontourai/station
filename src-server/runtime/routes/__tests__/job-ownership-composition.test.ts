import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { expect, test } from 'vitest';
import { deviceLogin } from '../../../services/access/station-people.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import {
  agentOfConversationReader,
  composeJobOwnership,
} from '../job-ownership-composition.js';

const nobody = {
  memberPrincipalIds: () => [] as string[],
  groupPrincipalIds: () => [] as string[],
  localAccounts: () => 0,
  earlierGuests: () => false,
  recordedLogins: () => [] as string[],
};
const device = (over: object = {}) =>
  ({ id: 'd', kind: 'device', revokedAt: null, ...over }) as never;
const login = (subject: string) => ({
  principalBinding: { provider: 'tailscale-serve', subject },
});

function ownership({
  hosted = false,
  devices = [] as never[],
  hostLogin = undefined as string | undefined,
  people = {} as Partial<typeof nobody>,
  owners = {} as Record<string, { kind: string }>,
  guests = false,
  known = true,
  logins = [] as string[],
  here = [] as string[],
} = {}) {
  return composeJobOwnership({
    hosted,
    isOperatorOwnerId: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
    pairing: {
      listDevices: () => devices,
      unconfirmedDeviceIds: () => [],
      otherPeopleSeen: () => false,
      anothersLoginRemoved: () => false,
      ownLogin: () => hostLogin,
      whoseLogin: (name) => (logins.includes(name) ? 'owners' : 'open'),
      loginsHere: () => here,
      deviceOwner: (id) => owners[id],
      loginOfDevice: (id) => {
        const found = (devices as PairedDevice[]).find(
          (item) => item.id === id,
        );
        return found && deviceLogin(found);
      },
      isOperatorOwnedPrincipalId: (id) =>
        id === LOCAL_OPERATOR_PRINCIPAL_ID ||
        logins.some((name) => id === `human:tailscale-serve:${name}`),
      isOpenPrincipalId: () => false,
      earlierDevicesKnown: () => known,
    },
    people: { ...nobody, earlierGuests: () => guests, ...people },
  });
}

test('a hosted Station has no owner whose automations alone run', () => {
  expect(ownership({ hosted: true })).toBeUndefined();
});

test('somebody alone here stays alone with their own devices', () => {
  const alone = ownership({
    devices: [device(), device(login('me@example.test'))],
    hostLogin: 'me@example.test',
  })!;
  expect(alone.othersHere()).toBe(false);
  expect(alone.owner).toEqual({ userId: LOCAL_OPERATOR_PRINCIPAL_ID });
  expect(alone.isOwner(LOCAL_OPERATOR_PRINCIPAL_ID)).toBe(true);
  expect(alone.isOwner('human:tailscale-serve:sam@example.test')).toBe(false);
});

test.each([
  ['their device', { devices: [device(login('sam@example.test'))] }],
  [
    'a Project member',
    { people: { memberPrincipalIds: () => ['human:account:sam'] } },
  ],
  ['an account', { people: { localAccounts: () => 1 } }],
  [
    'a list that cannot be read',
    {
      people: {
        memberPrincipalIds: (): string[] => {
          throw new Error('EIO');
        },
      },
    },
  ],
])('%s means somebody else is here', (_what, facts) => {
  expect(ownership(facts)!.othersHere()).toBe(true);
});

test('a chat’s Agent is the one it was started with', async () => {
  const started: Record<string, Record<string, unknown>> = {
    'session-1': { agentSlug: 'writer' },
    'session-2': {},
  };
  const agentOf = agentOfConversationReader({
    currentConversationSessionId: (id) => id.replace('chat', 'session'),
    firstStartedMetadataOfThread: (id) => started[id],
  });
  expect(await agentOf('chat-1')).toBe('writer');
  expect(await agentOf('chat-2')).toBeUndefined();
  expect(await agentOf('chat-3')).toBeUndefined();
});

test('what an older Station recorded may be the owner’s', () => {
  const { mayBeOwners } = ownership({
    hostLogin: 'me@example.test',
    owners: { waiting: { kind: 'unconfirmed' }, sams: { kind: 'person' } },
  })!;
  // A phone that is gone, and a login nobody has answered for.
  expect(mayBeOwners!('human:device:gone')).toBe(true);
  expect(mayBeOwners!('human:tailscale-serve:me@example.test')).toBe(true);
  expect(mayBeOwners!('human:tailscale-serve:sam@example.test')).toBe(true);
  // Not one that waits for the owner to say whose it is, and nobody else's.
  expect(mayBeOwners!('human:device:waiting')).toBe(false);
  expect(mayBeOwners!('human:device:sams')).toBe(false);
  expect(mayBeOwners!('human:account:sam')).toBe(false);
  expect(ownership()!.mayBeOwners!('human:account:sam')).toBe(false);
});

test.each([
  ['nothing', {}, false],
  [
    'their own phones, one of them removed',
    {
      devices: [device(), device({ revokedAt: 1 })],
    },
    false,
  ],
  [
    'a removed phone of somebody else',
    {
      devices: [device({ revokedAt: 1, ...login('sam@example.test') })],
    },
    true,
  ],
  [
    'a removed phone on a login that is the owner’s',
    {
      devices: [device({ revokedAt: 1, ...login('me@home.test') })],
      logins: ['me@home.test'],
    },
    false,
  ],
  [
    'a login that only stands in chats',
    { here: ['sam@example.test'], hostLogin: 'me@example.test' },
    true,
  ],
  [
    'this computer’s own login in chats',
    { here: ['me@example.test'], hostLogin: 'me@example.test' },
    false,
  ],
  ['a guest of earlier', { guests: true }, true],
  ['nobody can say, the list of devices was lost', { known: false }, true],
  ['a connected Station', { devices: [device({ kind: 'delegation' })] }, true],
  [
    'one that is not connected any more',
    {
      devices: [device({ kind: 'delegation', revokedAt: 1 })],
    },
    true,
  ],
])('somebody else ever here, by %s', (_what, facts, ever) => {
  const alone = ownership(facts)!;
  // None of these is here now.
  expect(alone.othersHere()).toBe(false);
  expect(alone.othersEver!()).toBe(ever);
});
