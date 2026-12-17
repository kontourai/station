// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  __resetReasoningDisclosureIntents,
  ReasoningSection,
} from '../../chat/ReasoningSection';
import { PersonRow } from '../../people/PersonRow';

/**
 * #1704: disclosure chevrons are the house SVG glyphs, not text characters
 * the host's font may not have. The scan keeps the converted surfaces from
 * drawing one again; the renders check the glyph follows the state.
 */

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CONVERTED = [
  'components/chat-dock/backgroundTaskRows.tsx',
  'components/chat/ContextInjectionDisclosure.tsx',
  'components/chat/QueuedMessages.tsx',
  'components/chat/ReasoningSection.tsx',
  'components/chat/ToolCallDisplay.tsx',
  'components/chat/TurnProvenanceCard.tsx',
  'components/coding-layout/CodingTerminalPanel.tsx',
  'components/coding-layout/DiffPanel.tsx',
  'components/coding-layout/FileTreePanel.tsx',
  'components/people/PersonRow.tsx',
  'views/project-page/ProjectKnowledgeDocGroup.tsx',
  'views/settings/PeopleSection.css',
  'views/settings/PeopleSection.tsx',
  'workspace-panes/agents/ChildWorkRow.tsx',
];
const CHEVRON_TEXT = /[⌄▾▸▴▲▼›]/u;
const DOWN = 'M3 5.5l5 5 5-5';
const RIGHT = 'M5.5 3l5 5-5 5';

afterEach(() => {
  cleanup();
  __resetReasoningDisclosureIntents();
});

test('converted disclosure surfaces draw no chevron as text', () => {
  const offenders = CONVERTED.flatMap((path) =>
    readFileSync(join(SRC_ROOT, path), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`])\/\/.*$/, '$1'))
      .flatMap((line, index) =>
        CHEVRON_TEXT.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [],
      ),
  );
  expect(offenders).toEqual([]);
});

test('a reasoning disclosure points right when closed and down when open', () => {
  render(
    <ReasoningSection
      content="Weighing two approaches"
      fontSize={14}
      show
      hasAnswerText
    />,
  );
  const toggle = screen.getByRole('button', { name: /Reasoning/ });
  const chevron = () =>
    toggle.querySelector('.reasoning-section__chevron') as HTMLElement;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(chevron().textContent).toBe('');
  expect(chevron().querySelector('svg path')?.getAttribute('d')).toBe(RIGHT);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(chevron().querySelector('svg path')?.getAttribute('d')).toBe(DOWN);
});

test('a person row keeps one right chevron that its expanded state rotates', () => {
  const onToggle = vi.fn();
  const row = (open: boolean) => (
    <PersonRow
      principalId="person-ada"
      name="Ada"
      meta="Member"
      body={<p>Details</p>}
      open={open}
      onToggle={onToggle}
    />
  );
  const { container, rerender } = render(row(false));
  const toggle = container.querySelector('[aria-expanded]') as HTMLElement;
  const chevron = toggle.querySelector('.person-row__chevron') as HTMLElement;
  expect(chevron.getAttribute('aria-hidden')).toBe('true');
  expect(chevron.textContent).toBe('');
  expect(chevron.querySelector('svg path')?.getAttribute('d')).toBe(RIGHT);
  fireEvent.click(toggle);
  expect(onToggle).toHaveBeenCalledWith(true);
  rerender(row(true));
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(chevron.querySelector('svg path')?.getAttribute('d')).toBe(RIGHT);
});
