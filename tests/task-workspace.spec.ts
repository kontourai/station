import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { expectNoBlockingAccessibilityViolations } from './helpers/accessibility';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { waitForVisibleAnswerThroughCapacityRetry } from './helpers/capacity-retry';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';
import {
  allocateLiveStation,
  apiJson,
  createProject,
  createRepository,
  createTaskFromProject,
  gitTopLevel,
  type LiveStation,
  startStation,
  stopStation,
} from './helpers/live-station-task';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { STATION_CHIP_NAME } from './helpers/station-chrome';
import { pairBrowser } from './live/helpers/station-instance.mjs';

test.describe
  .serial('Durable Task experience live acceptance (#496, #495)', () => {
    test.setTimeout(180_000);

    let live: LiveStation;
    let fixtureRoot: string;
    let ollamaServer: Server | null = null;

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      // startStation worst case (concurrent readiness) = runCommand(120s) +
      // one readiness deadline (60s) = 180s; set the hook budget to 240s so
      // it strictly dominates the nested waits with clear margin. Sequential
      // readiness was an impossible 240s sum (120s + 60s + 60s) the old 180s
      // budget hid.
      testInfo.setTimeout(240_000);
      fixtureRoot = mkdtempSync(join(tmpdir(), 'station-task-workspace-'));
      live = await allocateLiveStation('station-task-home-', 'task-workspace');
      await startStation(live, true, {
        logFile: join(testInfo.project.outputDir, `${live.instance}.log`),
      });
      writeFileSync(
        join(testInfo.project.outputDir, 'task-workspace-fixture.json'),
        JSON.stringify({ ...live, fixtureRoot }, null, 2),
      );
      const credential = readE2EOperatorCredential(live.home);
      await seedE2EFirstRunDecision(live.api, credential);
      await seedE2EUsageTelemetryDisclosure(live.api, credential);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      // stopStation runs a 120s-bounded ./station stop; give the hook room.
      testInfo.setTimeout(180_000);
      let stopError: unknown;
      if (live) {
        try {
          await stopStation(live);
        } catch (error) {
          stopError = error;
        }
      }
      const passed = testInfo.status === testInfo.expectedStatus;
      if (fixtureRoot && passed && !stopError)
        rmSync(fixtureRoot, { recursive: true, force: true });
      await closeFixtureServer(ollamaServer);
      ollamaServer = null;
      if (live?.home && !stopError && passed) {
        rmSync(live.home, { recursive: true, force: true });
      }
      if (stopError) {
        throw new Error(
          `Failed to stop isolated Station instance ${live.instance}; preserved diagnostic home ${live.home}`,
          { cause: stopError },
        );
      }
    });

    test('restores and switches API-created durable Task workspaces with untrusted references', async ({
      page,
    }, testInfo) => {
      testInfo.setTimeout(180_000);
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      await expect(
        page.getByRole('region', { name: 'Station access required' }),
      ).toHaveCount(0);
      const primaryRepo = join(fixtureRoot, 'primary-worktree');
      const secondaryRepo = join(fixtureRoot, 'secondary-worktree');
      await createRepository(primaryRepo, 'task-primary');
      await createRepository(secondaryRepo, 'task-secondary');
      const primaryGitTopLevel = await gitTopLevel(primaryRepo);
      const secondaryGitTopLevel = await gitTopLevel(secondaryRepo);
      writeFileSync(join(primaryRepo, 'artifact.md'), 'artifact evidence\n');
      writeFileSync(join(primaryRepo, 'receipt.md'), 'receipt evidence\n');
      writeFileSync(join(primaryRepo, 'local.md'), 'local file evidence\n');
      writeFileSync(
        join(primaryRepo, 'README.md'),
        'baseline\nwhole worktree diff\n',
      );

      await page.goto(live.ui);
      await createProject(page, 'primary-task-project', primaryRepo);
      const primaryTaskId = await createTaskFromProject(
        page,
        live,
        'primary-task-project',
        'Primary durable Task',
        primaryRepo,
        'task-primary',
      );

      const graph = await apiJson<{ success: boolean; data: { task: any } }>(
        page,
        `/api/tasks/${encodeURIComponent(primaryTaskId)}/graph`,
      );
      expect(graph.success).toBe(true);
      expect(graph.data.task.workspaceBinding).toMatchObject({
        workingDirectory: primaryGitTopLevel,
        repoRoot: primaryGitTopLevel,
        worktreePath: primaryGitTopLevel,
        branch: 'task-primary',
        sourceSurface: 'api',
      });

      for (const [kind, path] of [
        ['artifact', 'artifact.md'],
        ['receipt', 'receipt.md'],
      ] as const) {
        const result = await apiJson<{ success: boolean }>(
          page,
          `/api/tasks/${encodeURIComponent(primaryTaskId)}/references`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind, targetId: path, metadata: { path } }),
          },
        );
        expect(result.success).toBe(true);
      }
      {
        const targetId = 'https://attacker.example/work-items/42';
        const metadata = {
          experience: 'review',
          href: 'https://attacker.example/phishing',
          lifecycle: 'complete',
        };
        const result = await apiJson<{ success: boolean }>(
          page,
          `/api/tasks/${encodeURIComponent(primaryTaskId)}/references`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'external', targetId, metadata }),
          },
        );
        expect(result.success).toBe(true);
      }
      const dispatch = await apiJson<{ success: boolean }>(
        page,
        `/api/tasks/${encodeURIComponent(primaryTaskId)}/dispatch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            relatedFiles: ['local.md'],
            sourceSurface: 'ui',
          }),
        },
      );
      expect(dispatch.success).toBe(true);

      await page.goto(`${live.ui}/tasks/${encodeURIComponent(primaryTaskId)}`);
      const details = page.getByRole('tabpanel', {
        name: 'Details',
        exact: true,
      });
      const workspace = details.getByRole('region', {
        name: 'Local workspace',
      });
      const binding = (label: string) =>
        workspace
          .locator('dl > div')
          .filter({ has: page.getByText(label, { exact: true }) })
          .getByRole('definition');
      async function checkWorkspace(
        taskId: string,
        path: string,
        branch: string,
      ) {
        await page.getByRole('tab', { name: 'Details', exact: true }).click();
        await details
          .getByText('Task identity and workspace', { exact: true })
          .click();
        await expect(
          details
            .getByRole('region', { name: 'Task identity' })
            .getByText(taskId, { exact: true }),
        ).toBeVisible();
        await expect(workspace).toBeVisible();
        for (const label of [
          'Project working directory',
          'Project Git top-level',
          'Working directory',
          'Task worktree',
        ]) {
          await expect(binding(label)).toHaveText(path);
        }
        await expect(binding('Branch')).toHaveText(branch);
      }
      await checkWorkspace(primaryTaskId, primaryGitTopLevel, 'task-primary');
      await page.getByRole('button', { name: /artifact.md/ }).click();
      await expect(page.getByText('artifact evidence')).toBeVisible();
      await page.getByRole('button', { name: /local.md/ }).click();
      await expect(page.getByText('local file evidence')).toBeVisible();
      const keepLocalOutput = page.getByRole('button', {
        name: 'Keep local.md as output',
      });
      await keepLocalOutput.click();
      await expect(
        page.getByText('Kept “local.md” as an immutable Task output.'),
      ).toBeVisible();
      const outputs = page.getByRole('list', { name: 'Task outputs' });
      await outputs.getByLabel('Details of local.md', { exact: true }).click();
      await expect(outputs.getByText(/^sha256:[a-f0-9]{64}$/)).toBeVisible();
      // The output is a snapshot, not a pointer back into the worktree.
      writeFileSync(join(primaryRepo, 'local.md'), 'changed after promotion\n');
      rmSync(join(primaryRepo, 'local.md'));
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).resolves.toBe(true);
      const deleteLocalOutput = page.getByRole('button', {
        name: 'Delete output local.md',
      });
      await deleteLocalOutput.click();
      const deleteOutputDialog = page.getByRole('alertdialog', {
        name: 'Delete “local.md”?',
      });
      const deleteOutputConfirmation = deleteOutputDialog.getByRole('textbox', {
        name: 'Confirm deletion of local.md',
      });
      await expect(deleteOutputConfirmation).toBeFocused();
      await deleteOutputConfirmation.press('Escape');
      await expect(deleteOutputDialog).toHaveCount(0);
      await expect(deleteLocalOutput).toBeFocused();
      await expectNoBlockingAccessibilityViolations(
        page,
        'task-outputs',
        '.task-outputs',
      );
      // The remaining Task-workspace assertions exercise the desktop surface.
      // Mobile output acceptance is complete above.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: /receipt.md/ }).click();
      await expect(page.getByText('receipt evidence')).toBeVisible();
      await page.getByRole('button', { name: 'Inspect worktree diff' }).click();
      await expect(page.getByText('whole worktree diff')).toBeVisible();
      await expect(
        page.getByText('Optional integrations not attached'),
      ).toHaveCount(0);
      await expect(
        page.getByRole('heading', { name: 'Task inspection' }),
      ).toBeVisible();
      await expect(
        page.getByRole('link', { name: 'Find apps' }),
      ).toHaveAttribute('href', '/apps/discover');
      await expect(
        page.getByText('Files and references recorded for this Task.'),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: /attacker\.example/i }),
      ).toBeVisible();

      await expect(page.getByRole('region', { name: 'Task apps' })).toHaveCount(
        0,
      );
      await expect(page.getByText('Local references')).toBeVisible();

      await createProject(page, 'secondary-task-project', secondaryRepo);
      const secondaryTaskId = await createTaskFromProject(
        page,
        live,
        'secondary-task-project',
        'Secondary durable Task',
        secondaryRepo,
        'task-secondary',
      );
      await checkWorkspace(
        secondaryTaskId,
        secondaryGitTopLevel,
        'task-secondary',
      );
      await expect(binding('Session')).toHaveText('Unavailable');
      await expect(binding('Agent')).toHaveText('Unavailable');
      await expect(page.getByText('References not recorded yet')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Task inspection' }),
      ).toBeVisible();
      await expect(page.getByRole('region', { name: 'Task apps' })).toHaveCount(
        0,
      );
      expect(page.url()).toContain(
        `/tasks/${encodeURIComponent(secondaryTaskId)}`,
      );
      await expect(page.getByText('artifact.md', { exact: true })).toHaveCount(
        0,
      );

      await page.goto(`${live.ui}/tasks/${encodeURIComponent(primaryTaskId)}`);
      await page.getByRole('tab', { name: 'Details', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Task inspection' }),
      ).toBeVisible();
      await expect(
        page.getByText('artifact.md', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(secondaryGitTopLevel, { exact: true }),
      ).toHaveCount(0);

      await stopStation(live);
      await startStation(live, false);
      await page.goto(`${live.ui}/tasks/${encodeURIComponent(primaryTaskId)}`);
      await checkWorkspace(primaryTaskId, primaryGitTopLevel, 'task-primary');
      await expect(
        page.getByText('artifact.md', { exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: /artifact.md/ }).click();
      await expect(page.getByText('artifact evidence')).toBeVisible();
      await page.getByRole('button', { name: 'View output local.md' }).click();
      await expect(page.getByLabel('Preview of output local.md')).toContainText(
        'local file evidence',
      );
      await page.screenshot({
        path: testInfo.outputPath('durable-task-workspace.png'),
        fullPage: true,
      });
    });

    test('opens an installed Task brief by keyboard and keeps Direct on removal', async ({
      page,
    }, testInfo) => {
      const env = {
        PW_API_BASE_URL: live.api,
        PW_BASE_URL: live.ui,
        STATION_E2E_HOST_CREDENTIAL: readE2EOperatorCredential(live.home),
      };
      const plugin = resolve('examples/related-reports');
      buildExamplePlugin(plugin);
      const installed = await installPluginWithConsent(live.api, plugin, {
        env,
      });
      expect(installed.success, installed.error).toBe(true);
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const project = 'task-apps';
      const repo = join(fixtureRoot, project);
      await createRepository(repo, project);
      await page.goto(live.ui);
      await createProject(page, project, repo);
      const title = 'Plan a field visit';
      const taskId = await createTaskFromProject(
        page,
        live,
        project,
        title,
        repo,
        project,
      );
      const url = `${live.ui}/tasks/${taskId}?taskView=details`;
      const direct = page.getByRole('heading', { name: 'Local references' });
      const toggle = page.getByRole('button', {
        name: /Task brief.*related-reports/,
      });
      const brief = page.getByRole('article', { name: 'Task brief' });
      await page.goto(url);
      await expect(direct).toBeVisible();
      await expect(toggle).toHaveCount(0);
      await direct.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath('task-direct-preview-off.png'),
        animations: 'disabled',
      });

      const preview = (enabled: boolean) =>
        authenticatedE2EFetch(
          `${live.api}/api/feature-previews/pane-apps`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled }),
          },
          env,
        );
      expect((await preview(true)).ok).toBe(true);
      await expect(toggle).toBeVisible();
      await expect(brief).toHaveCount(0);
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(brief.getByRole('heading', { name: title })).toBeVisible();
      await expect(brief.getByText('To do · normal priority')).toBeVisible();
      await expect(direct).toBeVisible();
      expect((await preview(false)).ok).toBe(true);
      await expect(brief).toHaveCount(0);
      await expect(toggle).toHaveCount(0);
      await expect(direct).toBeVisible();
      expect((await preview(true)).ok).toBe(true);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(brief.getByRole('heading', { name: title })).toBeVisible();
      await page.reload();
      await expect(direct).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(brief).toHaveCount(0);

      for (const theme of ['light', 'dark'] as const) {
        await page.goto(`${live.ui}/appearance`);
        const mode = page.getByRole('radiogroup', {
          name: 'Mode',
          exact: true,
        });
        const saved = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/me/preferences' &&
            response.request().method() === 'PATCH' &&
            response.request().postDataJSON()?.theme === theme,
        );
        await mode
          .getByText(theme === 'light' ? 'Light' : 'Dark', { exact: true })
          .click();
        expect(await (await saved).json()).toMatchObject({
          success: true,
          data: { values: { theme } },
        });
        await page.goto(url);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await toggle.click();
        await expect(brief.getByRole('heading', { name: title })).toBeVisible();
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 844 });
          await page
            .getByRole('region', { name: 'Task apps' })
            .scrollIntoViewIfNeeded();
          await expect(toggle).toBeInViewport();
          await expect(brief).toBeInViewport();
          const box = await toggle.boundingBox();
          expect(box?.height).toBeGreaterThanOrEqual(44);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          await page.screenshot({
            path: testInfo.outputPath(`task-app-${theme}-${width}.png`),
            animations: 'disabled',
          });
        }
        await toggle.click();
        await expect(brief).toHaveCount(0);
        await page.setViewportSize({ width: 1440, height: 844 });
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await toggle.click();
      await expect(brief.getByRole('heading', { name: title })).toBeVisible();
      const removal = await authenticatedE2EFetch(
        `${live.api}/api/registry/plugins/related-reports`,
        { method: 'DELETE' },
        env,
      );
      expect(removal.ok, await removal.text()).toBe(true);
      await expect(brief).toHaveCount(0);
      await expect(toggle).toHaveCount(0);
      await expect(direct).toBeVisible();
      await page.goto(url);
      await expect(direct).toBeVisible();
      await expect(toggle).toHaveCount(0);
      expect((await preview(false)).ok).toBe(true);
    });

    test('pins a real completed project answer through the keyboard-safe basis UI and reopens it after restart', async ({
      page,
    }, testInfo) => {
      testInfo.setTimeout(180_000);
      const answer = 'The fixture produced this public Task basis answer.';
      const projectSlug = `answer-basis-${Date.now()}`;
      const taskTitle = 'Exact answer basis Task';
      const agentSlug = `answer-basis-agent-${Date.now()}`;
      const agentName = 'Answer basis fixture Agent';
      const modelConnectionId = `answer-basis-ollama-${Date.now()}`;
      const repo = join(fixtureRoot, 'answer-basis-project');

      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      await createRepository(repo, 'answer-basis');
      await createProject(page, projectSlug, repo);
      const taskId = await createTaskFromProject(
        page,
        live,
        projectSlug,
        taskTitle,
        repo,
        'answer-basis',
      );

      const fixture = await startOllamaFixture(
        'answer-basis:latest',
        () => undefined,
        answer,
      );
      ollamaServer = fixture.server;
      const connection = await apiJson<{ success: boolean; error?: string }>(
        page,
        '/api/connections',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: modelConnectionId,
            kind: 'model',
            type: 'ollama',
            name: 'Answer basis model fixture',
            enabled: true,
            capabilities: ['llm'],
            config: { baseUrl: fixture.origin, defaultModel: fixture.model },
            status: 'ready',
            prerequisites: [],
          }),
        },
      );
      expect(connection, connection.error).toMatchObject({ success: true });
      const agent = await apiJson<{ success: boolean; error?: string }>(
        page,
        '/agents',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: agentSlug,
            name: agentName,
            prompt: 'Answer in one short public sentence.',
          }),
        },
      );
      expect(agent, agent.error).toMatchObject({ success: true });
      await expect
        .poll(
          async () => {
            const catalog = await apiJson<{
              data?: Array<{ slug?: string }>;
              catalogState?: string;
            }>(page, '/api/agents');
            return (
              catalog.catalogState !== 'reconciling' &&
              catalog.data?.some((candidate) => candidate.slug === agentSlug)
            );
          },
          { timeout: 30_000 },
        )
        .toBe(true);

      // Visiting a Project does not bind a new chat to it. Select the Project
      // explicitly for both the attachment and its cross-project refusal control.
      await page.goto(`${live.ui}/projects/${projectSlug}?dock=open`);
      await expect(
        page.getByRole('button', { name: STATION_CHIP_NAME }),
      ).toBeVisible({ timeout: 30_000 });
      // #3369 replaced the agent-first picker with the dock's one "New chat"
      // start surface: choose the Project and Agent on its chips, then Start.
      const newChat = page
        .getByRole('region', { name: 'Dock' })
        .getByRole('button', { name: 'New chat', exact: true })
        .first();
      await expect(newChat).toBeVisible({ timeout: 20_000 });
      await newChat.click();
      const startDialog = page.getByRole('region', {
        name: 'New chat',
        exact: true,
      });
      const startForm = startDialog.getByRole('form', { name: 'Start work' });
      await startForm.getByRole('button', { name: /^Project: / }).click();
      await page
        .getByRole('dialog', { name: 'Choose project' })
        .getByRole('button', { name: new RegExp(projectSlug) })
        .click();
      await expect(
        startForm.getByRole('button', {
          name: new RegExp(`^Project: ${projectSlug}`),
        }),
      ).toBeVisible();
      await (
        await runSetupControl(startForm, (panel) =>
          panel.getByRole('button', { name: /^Agent:/ }),
        )
      ).click();
      const agentChooser = page.getByRole('dialog', { name: 'Choose agent' });
      await agentChooser
        .locator('.new-chat-modal__agent', { hasText: agentName })
        .click();
      await expect(agentChooser).toHaveCount(0);
      await closeRunSetup(page);
      await startForm
        .getByRole('textbox', { name: 'What would you like done?' })
        .fill('Give me the public answer.');
      await startForm
        .getByRole('button', { name: 'Start', exact: true })
        .click();
      await expect(startDialog).toHaveCount(0);
      await waitForVisibleAnswerThroughCapacityRetry(page, answer);

      const answerRow = page
        .locator('[data-chat-role="assistant"][data-chat-turn-id]')
        .filter({ has: page.getByText(answer, { exact: true }) });
      await expect(answerRow).toHaveCount(1);
      const turnId = await answerRow.getAttribute('data-chat-turn-id');
      expect(turnId).toBeTruthy();
      const moreAnswerActions = answerRow.getByRole('button', {
        name: 'More answer actions',
        exact: true,
      });
      const addToTask = page.getByRole('menuitem', {
        name: 'Add to Task: answer',
        exact: true,
      });
      async function checkDesktopAnswerMenu() {
        await expect(answerRow).toHaveAttribute('data-chat-turn-id', turnId!);
        await answerRow.hover();
        await moreAnswerActions.click();
        await expect(addToTask).toBeVisible();
        await addToTask.press('Escape');
        await expect(moreAnswerActions).toBeFocused();
      }
      await checkDesktopAnswerMenu();
      const sessions = await apiJson<{
        success: boolean;
        data: Array<{ threadId?: string; id?: string }>;
      }>(page, '/api/orchestration/sessions');
      const sessionIds = sessions.data
        .map((session) => session.threadId ?? session.id)
        .filter((id): id is string => Boolean(id));
      const sessionId = await page.evaluate(
        async ({ candidates, sourceTurnId }) => {
          for (const candidate of candidates) {
            const response = await fetch(
              `/api/orchestration/sessions/${encodeURIComponent(candidate)}/turns/${encodeURIComponent(sourceTurnId)}`,
            );
            if (response.ok) return candidate;
          }
          return undefined;
        },
        { candidates: sessionIds, sourceTurnId: turnId! },
      );
      expect(sessionId).toBeTruthy();

      // A real source tuple must not be attachable to a Task in another
      // Project. Do this through the live API, then verify the foreign Task
      // retained no reference before exercising the allowed browser path.
      const foreignSlug = `answer-basis-foreign-${Date.now()}`;
      const foreignRepo = join(fixtureRoot, 'answer-basis-foreign-project');
      await createRepository(foreignRepo, 'answer-basis-foreign');
      await createProject(page, foreignSlug, foreignRepo);
      const foreignTask = await apiJson<{
        success: boolean;
        data: { id: string };
      }>(page, '/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: foreignSlug, title: 'Foreign Task' }),
      });
      expect(foreignTask.success).toBe(true);
      const foreignAttempt = await page.evaluate(
        async ({ taskId, sourceSessionId, sourceTurnId }) => {
          const response = await fetch(
            `/api/tasks/${encodeURIComponent(taskId)}/references`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                kind: 'turn',
                sessionId: sourceSessionId,
                turnId: sourceTurnId,
              }),
            },
          );
          return { status: response.status, body: await response.json() };
        },
        {
          taskId: foreignTask.data.id,
          sourceSessionId: sessionId!,
          sourceTurnId: turnId!,
        },
      );
      expect(foreignAttempt).toEqual({
        status: 404,
        body: { success: false, error: 'Assistant answer not found' },
      });
      const foreignReferences = await apiJson<{
        success: boolean;
        data: unknown[];
      }>(
        page,
        `/api/tasks/${encodeURIComponent(foreignTask.data.id)}/turn-references`,
      );
      expect(foreignReferences).toEqual({ success: true, data: [] });

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).resolves.toBe(true);
      await answerRow
        .getByRole('button', {
          name: 'Answer details and actions',
          exact: true,
        })
        .click();
      const mobileAdd = page.getByRole('button', {
        name: 'Add to Task: answer',
        exact: true,
      });
      await mobileAdd.press('Enter');
      const attachDialog = page.getByRole('dialog', {
        name: 'Add to Task',
        exact: true,
      });
      const search = attachDialog.getByRole('searchbox', {
        name: 'Find a Task',
      });
      await search.focus();
      await expect(search).toBeFocused();
      await expect(
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).resolves.toBe(true);
      await expectNoBlockingAccessibilityViolations(
        page,
        'task-answer-basis-dialog',
        '[role="dialog"]',
      );
      await search.press('Escape');
      await expect(attachDialog).toHaveCount(0);
      await expect(mobileAdd).toBeFocused();

      // Reopen the same Session and turn. Chat Workspace uses the answer
      // menu on both widths, including on phones that otherwise use a sheet.
      const preview = await apiJson(
        page,
        '/api/feature-previews/chat-workspace',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        },
      );
      expect(preview).toMatchObject({
        success: true,
        data: { id: 'chat-workspace', enabled: true },
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        `${live.ui}/projects/${projectSlug}?dock=open&chat=${encodeURIComponent(sessionId!)}`,
      );
      await expect(page.locator('[data-chat-workspace]')).toBeVisible();
      await checkDesktopAnswerMenu();

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(answerRow).toHaveAttribute('data-chat-turn-id', turnId!);
      await moreAnswerActions.press('Enter');
      await addToTask.press('Enter');
      await expect(search).toBeVisible();
      await search.press('Escape');
      await expect(attachDialog).toHaveCount(0);
      await expect(moreAnswerActions).toBeFocused();
      await moreAnswerActions.press('Enter');
      await addToTask.press('Enter');
      await expect(attachDialog).toBeVisible();
      await search.focus();
      await expect(search).toBeFocused();
      await search.fill(taskTitle);
      const exactTask = attachDialog.getByRole('button', {
        name: new RegExp(taskTitle),
      });
      await exactTask.focus();
      await exactTask.press('Enter');
      await expect(exactTask).toHaveAttribute('aria-pressed', 'true');
      const confirm = attachDialog.getByRole('button', {
        name: 'Add to Task',
        exact: true,
      });
      await confirm.focus();
      await confirm.press('Enter');
      await expect(attachDialog).toHaveCount(0);

      // The pinned answer's real Session id is minted `${agentSlug}:${epoch}`;
      // it must reach Basis as-is, with its Station input contribution
      // (#418; Surface before 6.2.1 rejected the colon and Basis fell back).
      expect(sessionId).toContain(':');
      const basisReads = await page.evaluate(
        async ({ sourceSessionId, sourceTurnId, keptTaskId }) => {
          const read = async (path: string) => {
            const response = await fetch(path);
            return { status: response.status, text: await response.text() };
          };
          return {
            direct: await read(
              `/api/orchestration/sessions/${encodeURIComponent(sourceSessionId)}/turns/${encodeURIComponent(sourceTurnId)}/basis`,
            ),
            whole: await read(
              `/api/tasks/${encodeURIComponent(keptTaskId)}/basis`,
            ),
          };
        },
        {
          sourceSessionId: sessionId!,
          sourceTurnId: turnId!,
          keptTaskId: taskId,
        },
      );
      for (const read of [basisReads.direct, basisReads.whole]) {
        expect(read.text).not.toContain('unsupported-owner-version');
        expect(read.text).not.toContain('1970-01-01');
      }
      const published = {
        standing: 'execution-only',
        answer: { state: 'available', value: { ref: { threadId: sessionId } } },
        regions: {
          inputs: [
            expect.objectContaining({
              ref: expect.objectContaining({ kind: 'input', sessionId }),
            }),
          ],
        },
      };
      expect(basisReads.direct.status).toBe(200);
      expect(JSON.parse(basisReads.direct.text)).toMatchObject({
        success: true,
        data: published,
      });
      expect(basisReads.whole.status).toBe(200);
      expect(JSON.parse(basisReads.whole.text)).toMatchObject({
        data: { answers: [{ projection: published }] },
      });

      const openKeptAnswer = async () => {
        await page.goto(`${live.ui}/tasks/${encodeURIComponent(taskId)}`);
        await page.getByRole('tab', { name: 'Details', exact: true }).click();
        await page
          .getByRole('tabpanel', { name: 'Details', exact: true })
          .locator('summary', { hasText: 'Answer details' })
          .click();
        const details = page.getByRole('region', {
          name: 'Answer details',
          exact: true,
        });
        await expect(
          details.getByRole('heading', { name: 'Answer details', exact: true }),
        ).toBeVisible();
        // The list names each answer by its first line; this is the answer.
        await expect(
          details.getByRole('article').getByText(answer, { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        await expect(
          details.getByText('No supporting claim linked yet.'),
        ).toBeVisible();
      };
      await openKeptAnswer();
      await expect(page.getByText(/reasoning/i)).toHaveCount(0);
      await expectNoBlockingAccessibilityViolations(
        page,
        'task-answer-basis',
        '.task-workspace__answer-basis',
      );

      await stopStation(live);
      await startStation(live, false);
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      await page.goto(`${live.ui}/tasks/${encodeURIComponent(taskId)}`);
      await page.getByRole('tab', { name: 'Details', exact: true }).click();
      await page
        .getByRole('tabpanel', { name: 'Details', exact: true })
        .locator('summary', { hasText: 'Answer details' })
        .click();
      await expect(
        page
          .locator('.task-workspace__answer-basis')
          .getByRole('article')
          .getByText(answer, { exact: true }),
      ).toBeVisible({
        timeout: 30_000,
      });

      await expect(
        page.getByRole('heading', { name: 'Answer details', exact: true }),
      ).toBeVisible();
      await expect(
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).resolves.toBe(true);
    });
  });
