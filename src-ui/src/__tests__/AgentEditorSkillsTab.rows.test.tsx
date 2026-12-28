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
    command: { enabled: true, name: 'note', global: false },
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
  expect(
    screen.getByText('Call it with /note · 3 runs · all agents'),
  ).toBeTruthy();
  expect(
    screen.getByText(/A command is a skill you call with “\/”/),
  ).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: /^Turn it on, or write a new skill/ })
      .getAttribute('href'),
  ).toBe('/skills');
  expect(screen.queryByText('0 runs · all agents')).toBeNull();
});

test('names the skills every agent also gets', () => {
  mountSkills();
  expect(screen.getByText(/Every agent also gets/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'summary' }).getAttribute('href'),
  ).toBe('/skills/summary');
});

test('stays read-only for an engine that takes a skill neither way', () => {
  const form = createEmptyAgentForm();
  form.skills = ['notes'];
  render(
    <NavigationProvider>
      <AgentEditorSkillsTab
        form={form}
        setForm={vi.fn()}
        locked={false}
        availableSkills={skills}
        onOpenAddModal={vi.fn()}
        finding={{
          capability: 'skills',
          engineId: 'unknown' as never,
          message: "It doesn't get your skills.",
        }}
      />
    </NavigationProvider>,
  );
  expect(screen.getByRole('status').textContent).toBe(
    "It doesn't get your skills.",
  );
  expect(screen.queryByRole('button', { name: 'Add skill' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove notes' })).toBeNull();
});
