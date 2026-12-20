// @vitest-environment jsdom

/**
 * An Inbox Task row's accessible name, in a real Chromium against the real
 * cascade. jsdom renders the real `InboxTaskRow` (plain, pinned, and the
 * preview card that adds its Task tag); Chromium lays that markup out with
 * `index.css` and the Inbox sheets and runs the Gallery's axe check, which
 * requires the row's visible words to be part of its name.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'billing', name: 'Billing' }] }),
}));

import { InboxTaskRow } from '../components/chat-dock/InboxTaskRow';
import { ToastProvider } from '../contexts/ToastContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { pinInboxItem } from '../utils/inbox-pin-store';
import type { HomeWorkItem } from '../views/home/home-view-model';

const NOW = Date.parse('2026-12-19T12:00:00Z');

const css = [
  '../index.css',
  '../components/chat-dock/ChatDockInboxPanel.css',
  '../components/inbox-row/InboxRow.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

function task(id: string, title: string): HomeWorkItem {
  return {
    id,
    kind: 'task',
    kindLabel: 'Durable Task',
    title,
    projectSlug: 'billing',
    projectLabel: 'Billing platform',
    agentLabel: 'Claude Code',
    modelLabel: 'Sonnet',
    updatedAt: NOW - 60_000,
    lifecycleLabel: 'Needs attention',
    taskSessionId: `${id}-session`,
  };
}

let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});
afterEach(cleanup);

test('an Inbox Task row is named by its visible words after Open task, pinned or not', async () => {
  // Pins are the row-actions preview's; turn it on so one row is pinned.
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalInboxRowActionsEnabled: true,
  });
  const pinned = task('task:pinned', 'Refresh the onboarding copy');
  pinInboxItem(pinned);
  const { container } = render(
    <ToastProvider>
      <div className="chat-dock-inbox">
        <InboxTaskRow
          item={task('task:plain', 'Choose the invoice numbering scheme')}
          now={NOW}
          isSnoozed={false}
          onActivate={vi.fn()}
        />
        <InboxTaskRow
          item={pinned}
          now={NOW}
          isSnoozed={false}
          onActivate={vi.fn()}
        />
        <InboxTaskRow
          preview
          item={task('task:preview', 'Ship the release notes')}
          now={NOW}
          isSnoozed={false}
          onActivate={vi.fn()}
        />
      </div>
    </ToastProvider>,
  );
  // jsdom computes the same leading words the Inbox's callers look rows up by.
  expect(
    screen.getByRole('button', {
      name: /^Open task Choose the invoice numbering scheme Billing platform/,
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', {
      name: /^Open task Refresh the onboarding copy .*, Pinned$/,
    }),
  ).toBeTruthy();

  for (const theme of ['light', 'dark'] as const) {
    // axe opens its own pages, so the page needs an explicit context.
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    try {
      await page.setContent(
        `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head>` +
          `<body style="margin:0">${container.innerHTML}</body></html>`,
      );
      const rows = page.locator('button.chat-dock-inbox__item');
      await expect(rows.count()).resolves.toBe(3);
      // The rows' Chromium names start the way their callers expect.
      await page
        .getByRole('button', {
          name: /^Open task Choose the invoice numbering scheme\b/,
        })
        .waitFor();
      await page
        .getByRole('button', {
          name: /^Open task Ship the release notes\b.*\bTask$/,
        })
        .waitFor();
      const violations = await getBlockingAccessibilityViolations(
        page,
        'inbox-task-row',
        '.chat-dock-inbox',
      );
      expect(
        violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target.join(' ')),
        })),
      ).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);
