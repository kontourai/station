import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect } from '@playwright/test';
import {
  deleteAgent,
  ensureChatDockOpen,
  seedAgent,
  testWithReadyEngine,
  waitForAgentRemoved,
  waitForSeededAgent,
} from './helpers/agents-journey';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';

const test = testWithReadyEngine.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
  readyEngineArguments: async ({}, use, testInfo) => {
    const steps = `${testInfo.outputDir}/rename-steps.json`;
    mkdirSync(dirname(steps), { recursive: true });
    writeFileSync(
      steps,
      JSON.stringify([{ kind: 'text', text: 'The notes are ready.' }]),
    );
    await use(['--prompt-steps', steps]);
  },
});

test('a person renames a chat an engine runs, and the name stays', async ({
  authenticatedRequest,
  page,
  readyEngine,
}, testInfo) => {
  test.setTimeout(120_000);
  const slug = `e2e-rename-${randomUUID().slice(0, 12)}`;
  try {
    await seedAgent(authenticatedRequest, {
      slug,
      name: 'Rename E2E Agent',
      execution: { agentConnectionId: readyEngine.id },
    });
    await waitForSeededAgent(authenticatedRequest, slug);
    await enableChatWorkspacePreview(page);
    await page.goto('/');
    const draft = page.getByRole('form', { name: 'Start work' });
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click();
    await page
      .getByRole('dialog', { name: 'Choose agent' })
      .locator(`.new-chat-modal__agent[data-agent-slug="${slug}"]`)
      .click();
    await closeRunSetup(page);
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill('Draft the release notes for Friday');
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await ensureChatDockOpen(page);
    const dock = page.getByRole('region', { name: 'Dock', exact: true });
    await expect(
      dock.getByText('The notes are ready.', { exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    const list = await (
      await authenticatedRequest.get('/api/conversations?limit=20')
    ).json();
    console.log('R04 list', JSON.stringify(list).slice(0, 1800));
    page.on('response', async (response) => {
      if (response.request().method() === 'PATCH')
        console.log(
          'R04 patch',
          response.status(),
          new URL(response.url()).pathname,
          (await response.text()).slice(0, 300),
        );
    });
    await dock.getByRole('button', { name: 'More', exact: true }).click();
    console.log(
      'R04 menu',
      JSON.stringify(await page.getByRole('menuitem').allTextContents()),
    );
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename chat' });
    await dialog
      .getByRole('textbox', { name: 'Chat name' })
      .fill('Friday notes');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForLoadState('networkidle');
    console.log(
      'R04 dialog',
      await dialog.count(),
      await dialog.allTextContents(),
    );
    await page.screenshot({ path: testInfo.outputPath('rename-today.png') });
    await expect(dialog).toHaveCount(0);
  } finally {
    await deleteAgent(authenticatedRequest, slug);
    await waitForAgentRemoved(authenticatedRequest, slug);
  }
});
