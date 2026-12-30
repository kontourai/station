/** @vitest-environment jsdom */
import type { PluginRegistryTrust } from '@kontourai/station-contracts/registry-trust';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const recovery = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@kontourai/station-sdk', () => ({
  usePluginRecoveryPreviewQuery: () => ({
    data: recovery.data,
    refetch: async () => ({ data: recovery.data }),
    isFetching: false,
  }),
  useConfirmInterruptedPluginChangeMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
  usePluginRecoveryMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('../../../core/PermissionManager', () => ({
  usePermissions: () => ({ requestInstallConsent: vi.fn() }),
}));

import { InstallPreviewModal } from '../InstallPreviewModal';
import { PluginRecoveryPanel } from '../PluginRecoveryPanel';
import { PluginRegistryTrustSection } from '../PluginRegistryTrustSection';

afterEach(cleanup);

const digest = (fill: string) => `sha256:${fill.repeat(64)}`;
// The exact receipt shape the server persists in the activation plan.
const receipt = {
  version: 1 as const,
  policyScope: 'local',
  policyEpoch: 'epoch-7',
  policyFingerprint: digest('a'),
  registryKeyDigest: digest('b'),
  registryId: 'signed-tools',
  claimDigest: digest('c'),
  packageDigest: digest('d'),
  signer: { keyId: 'primary', spkiFingerprint: digest('e') },
};
const signed: PluginRegistryTrust = {
  state: 'verified',
  revision: digest('f'),
  receipt,
};

function section() {
  return screen.getByRole('region', { name: 'Source verification' });
}

test('a verified claim shows the persisted source, digest, signer, pin and policy outcome', () => {
  render(<PluginRegistryTrustSection trust={signed} context="preview" />);
  const region = within(section());
  const value = (term: string) =>
    region.getByText(term, { selector: 'dt' }).nextElementSibling?.textContent;
  expect(value('Source')).toBe(
    `Registry entry signed-toolsRegistry key ${digest('b')}`,
  );
  expect(value('Package digest')).toBe(digest('d'));
  expect(value('Signer')).toBe(`Key primaryFingerprint ${digest('e')}`);
  expect(value('Pin')).toBe(`${digest('f')}Claim ${digest('c')}`);
  expect(value('Policy')).toBe(
    `Signature verified with a key this policy trusts.Scope local, epoch epoch-7Fingerprint ${digest('a')}`,
  );
  expect(region.getByText(/Installing binds this exact claim and pin/));
});

test('an unsigned receipt names no signer and never claims a signature', () => {
  render(
    <PluginRegistryTrustSection
      trust={{ ...signed, receipt: { ...receipt, signer: null } }}
      context="installed"
    />,
  );
  const text = section().textContent ?? '';
  expect(text).toContain('Unsigned. No signer was verified.');
  expect(text).toContain(
    'Unsigned package accepted because the recorded policy did not require signatures.',
  );
  expect(text).toContain('This is the stored receipt, not a fresh check.');
  expect(text).not.toContain('Signature verified');
  expect(text).not.toContain('Fingerprint sha256:e');
});

test('an installation reports the recorded policy in the past tense', () => {
  render(<PluginRegistryTrustSection trust={signed} context="installed" />);
  const text = section().textContent ?? '';
  expect(text).toContain(
    'Signature verified with a key the recorded policy trusted.',
  );
  expect(text).not.toContain('this policy trusts');
});

test.each([
  [
    { state: 'none' } as const,
    'Station can’t confirm where this plugin came from.',
  ],
  [{ state: 'unavailable' } as const, 'could not be read'],
  [undefined, 'did not report source verification'],
])(
  'without a readable receipt (%o) it says so and shows no claim',
  (trust, says) => {
    render(<PluginRegistryTrustSection trust={trust} context="installed" />);
    const region = section();
    expect(region.textContent).toContain(says);
    expect(region.querySelector('dl')).toBeNull();
    expect(region.textContent).not.toMatch(
      /Signature verified|Installing binds/,
    );
  },
);

test('the install preview renders the claim the preview response carried', () => {
  render(
    <InstallPreviewModal
      previewData={{
        valid: true,
        components: [],
        conflicts: [],
        registryTrustRevision: signed.revision,
        registryTrust: signed,
      }}
      previewSkips={new Set()}
      installPending={false}
      onClose={vi.fn()}
      onToggleSkip={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  expect(section().textContent).toContain(digest('f'));
  expect(section().textContent).toContain('Key primary');
});

test('installation preview scopes each dependency to its own receipt', () => {
  render(
    <InstallPreviewModal
      previewData={{
        valid: true,
        components: [],
        conflicts: [],
        registryTrust: signed,
        dependencies: [
          {
            id: 'child',
            status: 'will-install',
            registryTrust: {
              ...signed,
              receipt: { ...receipt, registryId: 'child', signer: null },
            },
          },
          { id: 'local', status: 'installed' },
        ],
      }}
      previewSkips={new Set()}
      installPending={false}
      onClose={vi.fn()}
      onToggleSkip={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  const child = screen.getByRole('region', {
    name: 'Source verification for child',
  });
  expect(child.textContent).toContain('Registry entry child');
  expect(child.textContent).toContain('Unsigned. No signer was verified.');
  expect(section().textContent).toContain('Key primary');
  expect(
    screen.getByRole('region', { name: 'Source verification for local' })
      .textContent,
  ).toContain('Treat it as unverified.');
});

test('a preview with no verified claim says so instead of staying silent', () => {
  render(
    <InstallPreviewModal
      previewData={{
        valid: true,
        components: [],
        conflicts: [],
        registryTrust: { state: 'none' },
      }}
      previewSkips={new Set()}
      installPending={false}
      onClose={vi.fn()}
      onToggleSkip={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  expect(section().textContent).toContain(
    'Station can’t confirm where this plugin came from.',
  );
});

test('the recovery review shows the recovery view’s receipt, not the list row’s', async () => {
  recovery.data = {
    recoveryRevision: 'review-1',
    contentDigest: digest('d'),
    grantRevision: 'grant-1',
    registryTrustRevision: signed.revision,
    registryTrust: signed,
    permissions: { required: [], autoGranted: [], pendingConsent: [] },
    dependencies: [
      {
        id: 'child',
        registryTrust: {
          ...signed,
          receipt: { ...receipt, registryId: 'child' },
        },
      },
    ],
  };
  render(
    <PluginRecoveryPanel
      plugin={{
        name: 'signed-tools',
        displayName: 'Signed Tools',
        version: '1.0.0',
        hasBundle: false,
        installationReadiness: { state: 'pending', recovery: 'review' },
        // A stale list row must not stand in for the reviewed receipt.
        registryTrust: { state: 'none' },
      }}
      onRemove={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole('region', { name: 'Source verification' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review recovery' }));
  await waitFor(() => expect(section().textContent).toContain(digest('d')));
  expect(
    screen.getByRole('region', { name: 'Source verification for child' })
      .textContent,
  ).toContain('Registry entry child');
  expect(section().textContent).toContain(
    'Recorded when this installation was verified.',
  );
  expect(section().textContent).not.toContain('can’t confirm where');
  recovery.data = undefined;
});
