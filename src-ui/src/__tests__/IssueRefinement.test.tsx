/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { portableDraftsStore } from '../contexts/portable-drafts-store';
import { useIssueRefinement } from '../views/project-page/IssueRefinement';

function Editor() {
  return useIssueRefinement(null, 'project-alpha').editor;
}

beforeEach(() => chatDraftsStore.setPerson('env=home|person=sam'));
afterEach(() => {
  cleanup();
  portableDraftsStore.clear();
});

test('only plain saved prompts up to 1,200 characters fit an issue instruction', async () => {
  const instruction = 'x'.repeat(1200);
  await portableDraftsStore.stash('Too long', instruction + '!', []);
  await portableDraftsStore.stash('With image', 'See the diagram', [
    { id: 'diagram', name: 'a.png', type: 'image/png', size: 1, data: 'YQ==' },
  ]);
  const saved = await portableDraftsStore.stash('Approach', instruction, []);
  render(<Editor />);
  fireEvent.click(screen.getByText('Customize how the agent helps'));
  const select = screen.getByLabelText('Add saved prompt');
  expect(
    within(select)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['Add saved prompt', 'Approach']);
  fireEvent.change(select, { target: { value: saved.id } });
  expect(screen.getByLabelText('Instruction 4')).toBe(
    screen.getByDisplayValue(instruction),
  );
});
