// @vitest-environment jsdom

import type { Skill } from '@kontourai/station-contracts/catalog';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentEditorSkillsTab } from '../views/agent-editor/AgentEditorSkillsTab';
import { createEmptyAgentForm } from '../views/agent-editor/agentsViewUtils';

const skills: Skill[] = [
  {
    id: 'notes',
    name: 'notes',
    installed: true,
    origin: 'user',
    stats: { runs: 3, successes: 3, failures: 0, qualityScore: null },
  },
  {
    id: 'search',
    name: 'search',
    installed: true,
    origin: 'registry',
    statsUnavailable: 'read failed',
  },
  {
    id: 'summary',
    name: 'summary',
    installed: true,
    origin: 'package',
    command: { enabled: true, global: true },
  },
];
function mountSkills() {
  const form = createEmptyAgentForm();
  form.skills = ['notes', 'search'];
  render(
    <NavigationProvider>
      <AgentEditorSkillsTab
        form={form}
        setForm={vi.fn()}
        locked={false}
        availableSkills={skills}
        onOpenAddModal={vi.fn()}
      />
    </NavigationProvider>,
  );
}
afterEach(cleanup);

test('skills are rows with origin tags and run counts labelled all agents, never 0 when stats are unavailable', () => {
  mountSkills();
  expect(screen.getByRole('link', { name: 'notes' }).getAttribute('href')).toBe(
    '/skills/notes',
  );
  expect(screen.getByText('Written by you')).toBeTruthy();
  expect(screen.getByText('Added using Browse')).toBeTruthy();
  expect(screen.getByText('3 runs · all agents')).toBeTruthy();
  expect(screen.queryByText('0 runs · all agents')).toBeNull();
});

test('names the skills every agent also gets', () => {
  mountSkills();
  expect(screen.getByText(/Every agent also gets/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'summary' }).getAttribute('href'),
  ).toBe('/skills/summary');
});
