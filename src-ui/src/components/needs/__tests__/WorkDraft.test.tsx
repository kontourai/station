/** @vitest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { chatDraftsStore } from '../../../contexts/chat-drafts-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { WorkDraft } from '../WorkDraft';

const chat = {
  id: 'c1',
  chatSessionId: 'c1',
  lifecycleLabel: 'Running',
} as HomeWorkItem;

beforeEach(() => localStorage.clear());

test("a chat's pencil comes and goes with the text not sent yet", () => {
  render(<WorkDraft item={chat} />);
  expect(screen.queryByTestId('inbox-row-draft-marker')).toBeNull();
  act(() => chatDraftsStore.set('c1', 'Check the title.'));
  expect(screen.getByTestId('inbox-row-draft-marker')).toBeTruthy();
  expect(screen.getByText(', unsent draft')).toBeTruthy();
  act(() => chatDraftsStore.set('c1', ''));
  expect(screen.queryByTestId('inbox-row-draft-marker')).toBeNull();
});
