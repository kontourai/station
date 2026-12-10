import type { ProjectAccessRefusalDetails } from '@kontourai/station-contracts/project-membership';
import { expect, test } from 'vitest';
import { shareAvailability } from '../taskShareAvailability';

type Input = Parameters<typeof shareAvailability>[0];
const off = { sharing: 'off', canEnable: true } as const;
const direct = { enable: 'direct' } as const;

test.each<[string, Partial<Input>, ReturnType<typeof shareAvailability>]>([
  [
    'pending',
    { pending: true },
    { kind: 'disabled', reason: 'Checking sharing…' },
  ],
  [
    'unsupported',
    { enablementStatus: 404 },
    {
      kind: 'disabled',
      reason: "This Station can't share Tasks. Update Station to share them.",
    },
  ],
  [
    'unavailable',
    { enablement: { enable: 'unavailable' } },
    {
      kind: 'disabled',
      reason: 'Sharing needs people added to this Station first.',
      fix: 'station-people',
    },
  ],
  [
    'direct',
    { enablement: direct, access: off },
    {
      kind: 'disabled',
      reason: 'Share this project first to share its Tasks.',
      fix: 'project-people',
    },
  ],
  [
    'sign-in',
    {
      enablement: {
        enable: 'operator-sign-in',
        signInUrl: 'https://station.test/sign-in',
      },
      access: off,
    },
    {
      kind: 'disabled',
      reason: 'Sign in as the Station owner to share this project.',
      fix: { signInUrl: 'https://station.test/sign-in' },
    },
  ],
  [
    'passkey',
    { enablement: { enable: 'operator-passkey' }, access: off },
    {
      kind: 'disabled',
      reason: 'Confirm with your passkey to share this project.',
      fix: 'project-people',
    },
  ],
  [
    'missing publication',
    { enablement: direct, publication: 'missing' },
    { kind: 'disabled', reason: "This Task can't be shared." },
  ],
  [
    '503 or network failure',
    { enablement: direct },
    {
      kind: 'disabled',
      reason: "Station couldn't check sharing.",
      fix: 'retry',
    },
  ],
  [
    'loaded publication',
    { enablement: direct, publication: 'loaded' },
    { kind: 'enabled' },
  ],
])(
  'uses the existing reads for the %s sharing reason',
  (_name, input, expected) => {
    expect(
      shareAvailability({
        pending: false,
        publication: 'unavailable',
        ...input,
      }),
    ).toEqual(expected);
  },
);

test.each<ProjectAccessRefusalDetails>([
  { sharing: 'undisclosed', canEnable: false },
  { sharing: 'on', canEnable: false },
])('hides Share after a $sharing access refusal', (access) => {
  expect(
    shareAvailability({
      pending: false,
      publication: 'loaded',
      enablement: direct,
      access,
    }),
  ).toEqual({ kind: 'hidden' });
});

test('a sign-in URL with a script scheme shows the reason without a link', () => {
  expect(
    shareAvailability({
      pending: false,
      publication: 'missing',
      access: off,
      enablement: {
        enable: 'operator-sign-in',
        signInUrl: 'javascript:alert(1)',
      },
    }),
  ).toEqual({
    kind: 'disabled',
    reason: 'Sign in as the Station owner to share this project.',
  });
});
