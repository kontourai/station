/**
 * @vitest-environment jsdom
 */

import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { DeviceOwnerCard } from '../react/DeviceOwnerCard';

/** A device connected with a code that waits for "This is my device". */
const waiting = (lastSeenFrom: 'tailnet' | 'lan' | null) =>
  ({
    id: 'tablet',
    name: 'Shared tablet',
    kind: 'device',
    scope: 'orchestration:read',
    createdAt: Date.UTC(2026, 9, 1, 12),
    revokedAt: null,
    lastSeenFrom,
    ownerConfirmation: 'unconfirmed',
    viewerCanAnswerOwner: true,
  }) as never;

test.each([
  [
    'last used over Tailscale',
    'tailnet',
    'Connected with a code, last used over Tailscale.',
  ],
  ['on the home network', 'lan', 'Connected with a code, no sign-in.'],
  ['never seen', null, 'Connected with a code, no sign-in.'],
] as const)(
  'Devices with access says how a phone came: %s',
  (_, lastSeenFrom, says) => {
    render(
      <DeviceOwnerCard
        device={waiting(lastSeenFrom)}
        busy={false}
        onDismiss={() => {}}
        onAnswer={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(
      screen.getByRole('region', { name: 'Whose is Shared tablet?' })
        .textContent,
    ).toContain(says);
  },
);
