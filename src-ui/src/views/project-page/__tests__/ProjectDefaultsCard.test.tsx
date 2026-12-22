/** @vitest-environment jsdom */
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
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
const codex = {
  slug: agentId('docs-agent'),
  name: 'Docs helper',
  execution: { agentConnectionId: engineConnectionId('codex') },
};
const builtin = { slug: agentId('station-agent'), name: 'Station' };
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => [codex, builtin],
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => null,
}));
vi.mock('../../../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({ data: undefined }),
}));

test('built-in chat defaults omit the empty approval row', () => {
  render(
    <ProjectDefaultsCard
      defaults={{ agent: builtin, externalEngine: false, approvals: {} }}
      onChange={() => {}}
    />,
  );
  expect(screen.getByText('Station')).toBeTruthy();
  expect(screen.queryByText('Approvals')).toBeNull();
});

test('chat defaults show the selected engine, model, provider, account and approvals', () => {
  const onChange = vi.fn();
  const defaults = {
    agent: {
      ...codex,
      execution: { ...codex.execution, credentialProfileRef: 'assigned' },
    },
    engineLabel: 'Fixture engine',
    modelLabel: 'Fixture model',
    providerLabel: 'Fixture provider',
    externalEngine: true,
    engineConnectionId: 'codex',
    approvals: {},
  };
  const { rerender } = render(
    <ProjectDefaultsCard defaults={defaults} onChange={onChange} />,
  );

  expect(readAccounts).toHaveBeenCalledWith('codex', scope, true);
  for (const value of [
    'Fixture engine',
    'Fixture model',
    'Fixture provider',
    'Project account',
    'Approvals',
  ])
    expect(screen.getByText(value)).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Permissions: / })).toBeTruthy();
  expect(screen.queryByText('Active account')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  expect(onChange).toHaveBeenCalledOnce();

  rerender(
    <ProjectDefaultsCard
      defaults={{ ...defaults, agent: codex }}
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
