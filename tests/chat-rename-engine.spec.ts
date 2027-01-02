import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, type Locator } from '@playwright/test';
import {
  deleteAgent,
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
    const dock = page.getByRole('region', { name: 'Dock', exact: true });
    // A page load has its own allowance, so a slow one is not read as a name
    // that did not stay.
    const chatLoaded = (region: Locator) =>
      expect(
        region.getByText('The notes are ready.', { exact: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
    await chatLoaded(dock);

    const chat = async () => {
      const list = await (
        await authenticatedRequest.get('/api/conversations?limit=20')
      ).json();
      return list.data.items.find(
        (item: { agentSlug: string }) => item.agentSlug === slug,
      );
    };
    const automatic = 'Draft the release notes for Friday';
    // In Chat workspace the selected panel tab carries the conversation name.
    const title = (region: Locator) =>
      region.getByRole('tab', { selected: true });
    expect(await chat()).toMatchObject({
      title: automatic,
      titleSource: 'prompt',
      canRename: true,
      mutable: false,
    });

    // The same person's second window, with its own copy of the chat.
    const other = await page.context().newPage();
    await enableChatWorkspacePreview(other);
    await other.goto(page.url());
    const otherDock = other.getByRole('region', { name: 'Dock', exact: true });
    await chatLoaded(otherDock);
    await expect(title(otherDock)).toHaveText(automatic);

    const rename = async (name: string, current: string) => {
      await dock.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Rename chat' });
      const field = dialog.getByRole('textbox', { name: 'Chat name' });
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(current);
      await field.fill(name);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    };
    await rename('Friday notes', automatic);
    await expect(title(dock)).toHaveText('Friday notes');
    await expect(title(otherDock)).toHaveText('Friday notes');
    expect(await chat()).toMatchObject({
      title: 'Friday notes',
      titleSource: 'user',
    });
    await page.screenshot({ path: testInfo.outputPath('renamed.png') });

    // A later turn and a reload both keep it.
    const composer = dock.getByRole('textbox', { name: 'Message' });
    await composer.fill('Add the known issues as well');
    await composer.press('Enter');
    await expect(
      dock.getByText('The notes are ready.', { exact: true }),
    ).toHaveCount(2, { timeout: 30_000 });
    expect((await chat()).title).toBe('Friday notes');
    await page.reload();
    await chatLoaded(dock);
    await expect(title(dock)).toHaveText('Friday notes');

    // Emptying the name brings the automatic title back, everywhere.
    await rename('', 'Friday notes');
    await expect(title(dock)).toHaveText(automatic);
    await expect(title(otherDock)).toHaveText(automatic);
    expect(await chat()).toMatchObject({
      title: automatic,
      titleSource: 'prompt',
    });

    // A fork, named before its first message starts an engine.
    const source = await chat();
    const forked = await authenticatedRequest.post(
      `/agents/${slug}/conversations/${encodeURIComponent(source.id)}/fork`,
      { data: { targetAgent: slug } },
    );
    expect(forked.ok(), await forked.text()).toBe(true);
    const fork = (await forked.json()).data;
    const forkId = fork.conversationId ?? fork.id;
    const named = await authenticatedRequest.patch(
      `/agents/${slug}/conversations/${encodeURIComponent(forkId)}`,
      { data: { title: 'Saturday notes' } },
    );
    expect(named.ok(), await named.text()).toBe(true);
    await page.goto(`/?dock=open&chat=${encodeURIComponent(forkId)}`);
    // A fork shows no messages until its first one is sent.
    await expect(composer).toBeVisible({ timeout: 30_000 });
    await expect(title(dock)).toHaveText('Saturday notes');
    await composer.fill('Now the same for Saturday');
    await composer.press('Enter');
    await expect
      .poll(async () => {
        const list = await (
          await authenticatedRequest.get('/api/conversations?limit=20')
        ).json();
        return list.data.items
          .filter((item: { agentSlug: string }) => item.agentSlug === slug)
          .map((item: { source: string; title: string }) => [
            item.source,
            item.title,
          ])
          .sort();
      })
      .toEqual([
        ['runtime', automatic],
        ['runtime', 'Saturday notes'],
      ]);
  } finally {
    await deleteAgent(authenticatedRequest, slug);
    await waitForAgentRemoved(authenticatedRequest, slug);
  }
});
