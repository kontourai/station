import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { expect } from '@playwright/test';
import {
  deleteAgent,
  readAgent,
  seedAgent,
  waitForAgentRemoved,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test as authenticatedTest,
} from './helpers/authenticated-request';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * E5 — the agent editor as ONE scrolling page
 * (`reports/agents-lane/DESIGN.md` §3):
 *
 *  - Y2: nothing on the page contradicts the chosen engine. A CLI-engine agent
 *    gets §3.4 "Model options" (the knobs its own engine delivers) and must NOT
 *    get §3.3 "Model" — no model-connection picker, no "Add a model
 *    connection" repair. That repair beside a CLI agent is a fix for a problem
 *    that agent does not have.
 *  - a description edit round-trips: the PUT lands, the pending state clears,
 *    and the value survives a reload AND a fresh read of the persisted record.
 *  - on a phone the Save action is the sticky footer
 *    (`.detail-header__mobile-footer`, a shared `DetailHeader` primitive, not
 *    page CSS) and stays reachable at the BOTTOM of a long form — the case
 *    that motivated it.
 */

const SLUG = 'e2e-editor-cli';
const NAME = 'E2E Editor CLI';
const ENGINE_ID = 'codex';
const ENGINE_NAME = 'Codex';

async function listsFixtureEngine(request: AuthenticatedE2ERequest) {
  const response = await request.get('/api/connections/agents');
  expect(response.ok()).toBe(true);
  const { data } = (await response.json()) as { data: Array<{ id: string }> };
  return data.some(({ id }) => id === ENGINE_ID);
}

const test = authenticatedTest.extend<{ cliAgent: string }>({
  cliAgent: async ({ authenticatedRequest }, use) => {
    const connection = `/api/connections/${ENGINE_ID}`;
    const alreadyListed = await listsFixtureEngine(authenticatedRequest);
    try {
      if (!alreadyListed) {
        const saved = await authenticatedRequest.put(connection, {
          data: {
            id: ENGINE_ID,
            kind: 'agent',
            type: 'codex',
            name: ENGINE_NAME,
            enabled: true,
            capabilities: ['agent-runtime'],
            config: {},
          },
        });
        expect(
          saved.ok(),
          `Registering Codex returned HTTP ${saved.status()}`,
        ).toBe(true);
        await expect
          .poll(() => listsFixtureEngine(authenticatedRequest))
          .toBe(true);
      }
      await seedAgent(authenticatedRequest, {
        slug: SLUG,
        name: NAME,
        prompt: 'You are the editor round-trip fixture.',
        description: 'Seeded description.',
        execution: { agentConnectionId: ENGINE_ID },
      });
      await use(SLUG);
    } finally {
      await deleteAgent(authenticatedRequest, SLUG);
      await waitForAgentRemoved(authenticatedRequest, SLUG);
      if (!alreadyListed && (await listsFixtureEngine(authenticatedRequest))) {
        const removed = await authenticatedRequest.delete(connection);
        expect(
          removed.ok(),
          `Removing Codex returned HTTP ${removed.status()}`,
        ).toBe(true);
        await expect
          .poll(() => listsFixtureEngine(authenticatedRequest))
          .toBe(false);
      }
    }
  },
});

test.describe('Agent editor', () => {
  test('a CLI agent has no model-connection surface anywhere on its page', async ({
    page,
    cliAgent,
  }) => {
    await page.goto(`/agents/${cliAgent}`);
    const editor = page.locator('.agent-inline-editor');
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await expect(
      editor.getByText(ENGINE_NAME, { exact: true }).first(),
    ).toBeVisible();

    const model = page.getByRole('region', { name: 'Model', exact: true });
    await expect(
      model.getByText(`What ${ENGINE_NAME} runs this agent on.`, {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      model.getByRole('combobox', { name: 'Model', exact: true }),
    ).toBeVisible();
    await expect(
      model.getByRole('combobox', { name: 'Provider', exact: true }),
    ).toHaveCount(0);
    await expect(page.locator('#ae-model-connection')).toHaveCount(0);
    // archive#4521: canonical copy is CustomizeSectionFrame's own
    // `addLabel` ("Add provider").
    await expect(
      page.getByRole('button', { name: 'Add provider' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('region', { name: 'Engine', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('radio', { name: new RegExp(`^${ENGINE_NAME}`) }),
    ).toBeChecked();
  });

  test('a description edit round-trips through Save', async ({
    page,
    authenticatedRequest,
    cliAgent,
  }) => {
    const home = process.env.STATION_E2E_HOME;
    if (process.env.STATION_E2E_RUNNER !== '1' || !home || !isAbsolute(home)) {
      throw new Error(
        'Legacy Agent fixture requires the managed runner-owned Station home.',
      );
    }
    const agentPath = join(home, 'agents', cliAgent, 'agent.json');
    const old = JSON.parse(readFileSync(agentPath, 'utf8'));
    const ui = { component: 'writer-pane', workflowShortcuts: ['review'] };
    const legacy = JSON.stringify(
      {
        ...old,
        streaming: { enableThinking: false },
        ui: {
          ...ui,
          quickPrompts: [{ id: 'hello', label: 'Hello', prompt: 'Hello.' }],
        },
      },
      null,
      2,
    );
    writeFileSync(agentPath, legacy, 'utf8');
    const edited = `Edited by the editor round-trip at ${Date.now()}.`;

    await page.goto(`/agents/${cliAgent}`);
    const save = page.getByRole('button', { name: 'Save changes' });
    await expect(save).toBeVisible({ timeout: 20_000 });
    expect(readFileSync(agentPath, 'utf8')).toBe(legacy);

    await page.locator('#ae-description').fill(edited);
    const put = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/agents/${cliAgent}`,
      { timeout: 20_000 },
    );
    await save.click();
    expect((await put).ok()).toBe(true);
    // A 200 is not the claim; leaving the pending state is part of it.
    await expect(page.getByRole('button', { name: /^Saving/ })).toHaveCount(0, {
      timeout: 10_000,
    });

    await page.reload();
    await expect(page.locator('#ae-description')).toHaveValue(edited, {
      timeout: 20_000,
    });
    expect((await readAgent(authenticatedRequest, cliAgent)).description).toBe(
      edited,
    );
    const persisted = JSON.parse(readFileSync(agentPath, 'utf8'));
    expect(persisted).not.toHaveProperty('streaming');
    expect(persisted.ui).toEqual(ui);
    expect(persisted.execution.agentConnectionId).toBe(
      old.execution.agentConnectionId,
    );
  });
});

test.describe('Agent editor at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test('Save stays reachable in the sticky footer at the bottom of the form', async ({
    page,
    authenticatedRequest,
    cliAgent,
  }) => {
    const edited = `Edited from the phone footer at ${Date.now()}.`;

    await page.goto(`/agents/${cliAgent}`);
    const editor = page.locator('.agent-inline-editor');
    await expect(editor).toBeVisible({ timeout: 20_000 });

    await page.locator('#ae-description').fill(edited);

    // Scroll to the END of the form: the footer's whole reason to exist is
    // that the header's Save has scrolled away by now.
    await page
      .getByRole('heading', { name: /^Delegated-child denials/, level: 4 })
      .scrollIntoViewIfNeeded();

    const footer = page.locator('.detail-header__mobile-footer');
    await expect(footer).toBeVisible();
    // archive#4521 item 4: this footer is now the page's ONLY save
    // affordance on a touch/narrow surface (the header row's own copy no
    // longer mounts there), so it carries the header's own wording —
    // "Save changes" here, not editing — rather than a generic "Save". The
    // dirty-dot indicator (`agent-inline-editor__dirty-dot`, an
    // `aria-label="Unsaved changes"` span) sits INSIDE the button before the
    // text, so its accessible name is "Unsaved changes Save changes" while
    // dirty — an anchored regex keeps matching power against both the dot
    // being dropped later and a duplicate row appearing, which `exact: true`
    // against the bare string cannot (it matches zero elements whenever the
    // dot is present).
    const footerSave = footer.getByRole('button', {
      name: /Save changes$/,
    });
    await expect(footerSave).toBeVisible();
    // The header row's own copy of this control must not ALSO be mounted.
    await expect(
      page.locator('.agent-editor__save-btn').filter({ visible: true }),
    ).toHaveCount(1);

    // Reachable means inside the viewport and big enough to hit, not merely
    // present in the DOM.
    const box = await footerSave.boundingBox();
    expect(box, 'the sticky Save has no layout box').toBeTruthy();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);

    const put = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/agents/${SLUG}`,
      { timeout: 20_000 },
    );
    await footerSave.click();
    expect((await put).ok()).toBe(true);
    expect((await readAgent(authenticatedRequest, SLUG)).description).toBe(
      edited,
    );

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);
  });
});
