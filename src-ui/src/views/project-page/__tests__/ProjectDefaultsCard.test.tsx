/** @vitest-environment jsdom */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ProjectDefaultsCard } from '../ProjectDefaultsCard';

const scope = {
  apiBase: 'https://station.example.test',
  authorityKey: 'operator-fixture',
};
const readAccounts = vi.hoisted(() =>
  vi.fn(() => ({
    data: {
      activeProfileRef: 'active',
      accounts: [
        { ref: null, label: 'Default account' },
        { ref: 'active', label: 'Active account' },
        { ref: 'assigned', label: 'Project account' },
      ],
    },
  })),
);
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: readAccounts,
}));
vi.mock('../../../components/chat-start/StartApprovalSummary', () => ({
  StartApprovalSummary: () => 'Ask first',
}));

test('chat defaults show the selected engine, model, provider, account and approvals', () => {
  const onChange = vi.fn();
  const defaults = {
    agent: {
      slug: agentId('docs-agent'),
      name: 'Docs helper',
      execution: { credentialProfileRef: 'assigned' },
    },
    engineLabel: 'Fixture engine',
    modelLabel: 'Fixture model',
    providerLabel: 'Fixture provider',
    externalEngine: true,
    engineConnectionId: 'engine-connection',
    approvals: {},
  };
  const { rerender } = render(
    <ProjectDefaultsCard defaults={defaults} onChange={onChange} />,
  );

  expect(readAccounts).toHaveBeenCalledWith('engine-connection', scope, true);
  for (const value of [
    'Fixture engine',
    'Fixture model',
    'Fixture provider',
    'Project account',
    'Ask first',
  ])
    expect(screen.getByText(value)).toBeTruthy();
  expect(screen.queryByText('Active account')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  expect(onChange).toHaveBeenCalledOnce();

  rerender(
    <ProjectDefaultsCard
      defaults={{ ...defaults, agent: { ...defaults.agent, execution: {} } }}
      onChange={onChange}
    />,
  );
  expect(screen.getByText('Active account')).toBeTruthy();
  expect(screen.queryByText('Project account')).toBeNull();
});

test('while the accounts are read the Account row holds its line', () => {
  readAccounts.mockReturnValueOnce({
    data: undefined,
    isPending: true,
  } as never);
  render(
    <ProjectDefaultsCard
      defaults={{
        agent: { slug: agentId('docs-agent'), name: 'Docs helper' },
        // Only an external engine has engine accounts to read.
        externalEngine: true,
        engineConnectionId: 'engine-connection',
        approvals: {},
      }}
      onChange={() => {}}
    />,
  );
  expect(screen.getByText('Account')).toBeTruthy();
  expect(screen.getByText('Checking')).toBeTruthy();
});
