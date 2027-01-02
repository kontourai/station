import { agentId } from '@kontourai/station-contracts/agent-identity';
import { WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-coding-panels';
import { expect, type Page } from '@playwright/test';
import { seedDeclaredDevStack, selectCodingPane } from './helpers/coding-stack';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  seedActiveChats,
  seedListedChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';

/**
 * archive#3781: `/projects/:slug/layouts/:layout` used to re-render forever
 * while nobody touched it. The workspace-pane host announced its document to
 * the layout on every render rather than on every document change, the layout
 * answered by storing a freshly built `Set` of the same instance ids, and the
 * committed state change rendered the host again — ~1,300 iterations a second.
 * The visible cost was elsewhere: React's Suspense retry lane was starved, so
 * a lazily-mounted modal whose chunk had already arrived committed up to 9.3s
 * later (archive#3770).
 *
 * A commit that changes nothing is invisible except on an <input>, whose
 * `name`/`type` React re-assigns every time — so DOM mutation records are the
 * cheapest honest detector of "this route is still rendering". This spec
 * counts them on a settled route.
 *
 * The ceiling is measured, not guessed. Post-fix steady state in this harness
 * is 0 records per 2s sample; reverting the fix on this same tree produced
 * 8,810 (desktop) and 7,044 (390x844) in the same window, and 24,541 records
 * over 9s on a live instance. 60 leaves room for incidental chrome — a poll
 * tick, a banner, a caret — while staying ~120x below the smallest figure the
 * loop produced, so a loaded sampling host cannot lift it into range.
 */
const SAMPLE_MS = 2_000;
const SETTLE_MS = 3_000;
const MUTATION_CEILING = 60;

const CHAT = {
  sessionId: 'session-1',
  conversationId: 'conv-1',
  agentSlug: 'dev-agent',
  model: 'claude-sonnet',
  title: 'Dev Agent Chat',
  projectSlug: 'dev',
  provider: 'codex',
  providerOptions: {},
  orchestrationSessionStarted: true,
  ephemeralMessages: [],
  inputHistory: [],
};

/**
 * Browser-local isolation: nothing this spec measures may depend on the shared
 * product instance answering, and a command POST arriving mid-sample would be
 * a mutation this spec did not cause.
 */
async function seedRenderStormRoutes(page: Page): Promise<void> {
  // Built-in Coding links open Chat; a declared stack still renders the host.
  await seedDeclaredDevStack(page, [
    WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  ]);
  await page.route('**/api/coding/files?**', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [{ name: 'app.ts', path: 'app.ts', type: 'file' }],
      },
    });
  });
  await page.route(
    '**/api/orchestration/commands',
    rejectUnexpectedFixtureRequest,
  );
}

async function sampleSteadyStateMutations(page: Page): Promise<number> {
  return page.evaluate(
    async ({ settleMs, sampleMs }) => {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
      let records = 0;
      const observer = new MutationObserver((mutations) => {
        records += mutations.length;
      });
      observer.observe(document.body, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
      await new Promise((resolve) => setTimeout(resolve, sampleMs));
      observer.disconnect();
      return records;
    },
    { settleMs: SETTLE_MS, sampleMs: SAMPLE_MS },
  );
}

test.describe('Project layout render storm', () => {
  test.beforeEach(async ({ page }) => {
    await seedActiveChats(page, [CHAT]);
    await seedOrchestrationRoutes(page, {
      executionBySession: {
        [CHAT.sessionId]: {
          sessionId: CHAT.sessionId,
          agentId: agentId(CHAT.agentSlug),
          provider: CHAT.provider,
          engineConnectionId: CHAT.provider,
          model: CHAT.model,
        },
      },
    });
    // Files resolves its folder from the listed session of the open chat.
    await seedListedChats(page, [CHAT]);
    await seedRenderStormRoutes(page);
  });

  test('the settled project-layout route stops rendering', async ({ page }) => {
    await page.goto('/projects/dev/layouts/code?chat=conv-1');

    // The detector only means something if the surface it detects is mounted:
    // the Files drill-in (its file tree below), with the conversation kept mounted
    // (hidden) on the Chat page beside it (#928 coding stack).
    await selectCodingPane(page, 'Files');
    await expect(page.locator('#chat-workspace-pane')).toHaveCount(1);
    const filter = page.getByRole('searchbox', {
      name: 'Filter files',
      exact: true,
    });
    await expect(filter).toHaveCount(1);
    await expect(filter).toBeVisible();

    const records = await sampleSteadyStateMutations(page);
    console.log(
      `[render-storm] ${records} DOM mutation records in ${SAMPLE_MS}ms (ceiling ${MUTATION_CEILING})`,
    );
    expect(records).toBeLessThanOrEqual(MUTATION_CEILING);
  });

  test.describe(() => {
    test.use({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
    });

    test('the settled route stops rendering at 390x844', async ({ page }) => {
      await page.goto('/projects/dev/layouts/code?chat=conv-1');

      // The phone Coding workspace opens on Chat, then drills into Files.
      const chat = page
        .getByRole('main')
        .getByRole('region', { name: 'Chat dock', exact: true });
      await expect(chat).toBeVisible({ timeout: 20_000 });
      await selectCodingPane(page, 'Files');
      await expect(chat).toBeHidden();
      await expect(
        page.getByRole('searchbox', { name: 'Filter files', exact: true }),
      ).toBeVisible();

      const records = await sampleSteadyStateMutations(page);
      console.log(
        `[render-storm][mobile] ${records} DOM mutation records in ${SAMPLE_MS}ms (ceiling ${MUTATION_CEILING})`,
      );
      expect(records).toBeLessThanOrEqual(MUTATION_CEILING);
    });
  });
});
