// @vitest-environment jsdom

import type { Skill } from '@kontourai/station-contracts/catalog';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentEditorSkillsTab } from '../views/agent-editor/AgentEditorSkillsTab';
import {
  buildAgentPayload,
  buildAgentUpdatePayload,
  cloneableAgentFields,
  createEmptyAgentForm,
  createNewAgentForm,
  formFromAgent,
} from '../views/agent-editor/agentsViewUtils';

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

test('distinguishes global commands from assigned skills', () => {
  mountSkills();
  expect(screen.getByText(/Global commands available separately/)).toBeTruthy();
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

function Editor({
  item,
  saved,
}: {
  item: Skill;
  saved: (payload: ReturnType<typeof buildAgentPayload>) => void;
}) {
  const [form, setForm] = useState({
    ...createEmptyAgentForm(),
    slug: 'writer',
    name: 'Writer',
  });
  return (
    <NavigationProvider>
      <AgentEditorSkillsTab
        form={form}
        setForm={setForm}
        locked={false}
        stationSkills
        availableSkills={[item]}
        onOpenAddModal={vi.fn()}
      />
      <button
        type="button"
        onClick={() => saved(buildAgentPayload(form, { isCreating: true }))}
      >
        Save
      </button>
    </NavigationProvider>
  );
}
test('inherit snapshots visible sources, preserves them on copy, and clears without rebinding a replacement', () => {
  const original = { ...skills[0]!, sourceId: 'a'.repeat(64) };
  const saved = vi.fn();
  const { rerender } = render(<Editor saved={saved} item={original} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Inherit current skills (1)' }),
  );
  expect(screen.getByRole('link', { name: 'notes' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const captured = saved.mock.calls[0]![0];
  const assignment = {
    skills: ['notes'],
    skillBindings: { mode: 'inherit', sources: { notes: original.sourceId } },
  };
  expect(captured).toMatchObject(assignment);
  const copy = createNewAgentForm({
    ...cloneableAgentFields(captured),
    slug: 'copy',
  });
  expect(buildAgentPayload(copy, { isCreating: true })).toMatchObject(
    assignment,
  );
  const loaded = formFromAgent(captured);
  expect(
    buildAgentUpdatePayload({ ...loaded, name: 'New name' }, loaded),
  ).toEqual({ name: 'New name' });
  rerender(
    <Editor saved={saved} item={{ ...original, sourceId: 'b'.repeat(64) }} />,
  );
  expect(screen.getByText(/Source unavailable/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'notes' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove notes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(saved.mock.calls[1]![0].skills).toEqual([]);
  expect(saved.mock.calls[1]![0].skillBindings).toBeUndefined();
});
