import { expect, type Page, test } from '@playwright/test';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  actionRowsOverCap,
  visibleLabelledActions,
} from './helpers/visible-action-count';
import { installVisualViewportFixture } from './helpers/visual-viewport';

type SkillRecord = {
  name: string;
  description?: string;
  body: string;
  category?: string;
  tags?: string[];
  agent?: string;
  global?: boolean;
  source?: string;
  origin?: 'user' | 'project' | 'registry';
  path?: string;
  installed?: boolean;
  writable?: boolean;
  version?: string;
};

async function seedSkillRoutes(page: Page) {
  const skills = new Map<string, SkillRecord>([
    [
      'Review Skill',
      {
        name: 'Review Skill',
        description: 'Review code changes',
        body: 'Review {{diff}}',
        category: 'quality',
        tags: ['review'],
        global: true,
        source: 'local',
        writable: true,
        origin: 'user',
        path: '/tmp/skills/review/SKILL.md',
        installed: true,
      },
    ],
    [
      'Registry Skill',
      {
        name: 'Registry Skill',
        description: 'Installed from registry',
        body: 'Registry managed body',
        source: 'registry',
        origin: 'registry',
        path: 'registry://registry-skill',
        installed: true,
        version: '1.0.0',
      },
    ],
  ]);

  await page.route('**/api/system/skills', async (route) => {
    await route.fulfill({
      json: { success: true, data: Array.from(skills.values()) },
    });
  });

  await page.route('**/api/registry/skills**', async (route) => {
    const request = route.request();
    if (request.method() === 'DELETE') {
      const name = decodeURIComponent(
        new URL(request.url()).pathname.split('/').pop() ?? '',
      );
      skills.delete(name);
      await route.fulfill({ json: { success: true } });
      return;
    }
    await route.fulfill({ json: { success: true, data: [] } });
  });

  await page.route('**/api/skills**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path === '/api/skills' && method === 'GET') {
      await route.fulfill({
        json: { success: true, data: Array.from(skills.values()) },
      });
      return;
    }

    if (path === '/api/skills/local' && method === 'POST') {
      const body = request.postDataJSON();
      if (skills.has(body.name)) {
        await route.fulfill({
          status: 409,
          json: {
            success: false,
            error: 'A skill with this name already exists',
          },
        });
        return;
      }
      const skill = {
        ...body,
        source: 'local',
        writable: true,
        origin: 'user',
        installed: true,
        path: `/tmp/skills/${body.name}/SKILL.md`,
      };
      skills.set(body.name, skill);
      await route.fulfill({ json: { success: true, data: skill } });
      return;
    }

    const detailMatch = path.match(/^\/api\/skills\/([^/]+)$/);
    if (detailMatch && method === 'GET') {
      const name = decodeURIComponent(detailMatch[1]);
      await route.fulfill({
        json: { success: true, data: skills.get(name) },
      });
      return;
    }

    if (detailMatch && method === 'PUT') {
      const name = decodeURIComponent(detailMatch[1]);
      const current = skills.get(name);
      const body = request.postDataJSON();
      const updated = { ...current, ...body, name };
      skills.set(name, updated as SkillRecord);
      await route.fulfill({ json: { success: true, data: updated } });
      return;
    }

    await route.fallback();
  });
}

test.describe('Skills (via Registry + API)', () => {
  test('standalone /skills opens the Skills page with its create entry', async ({
    page,
  }) => {
    await page.goto('/skills');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });

    await expect(
      page.getByRole('heading', { name: 'Skills', level: 1, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'New skill' })).toBeVisible();
  });

  test('skills can be created, guarded, edited, and labeled by source', async ({
    page,
  }) => {
    await seedSkillRoutes(page);
    await page.goto('/skills');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });

    await expect(page.getByRole('tab', { name: 'Your skills' })).toBeVisible();
    await page.getByRole('button', { name: 'New skill' }).click();
    await page.getByRole('menuitem', { name: 'Write one' }).click();
    await page.locator('.skill-detail input').nth(0).fill('Planning Skill');
    await page.locator('.skill-detail input').nth(1).fill('Plan a task');
    await page.locator('.skill-detail textarea').fill('Plan {{task}}');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Skill saved')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Planning Skill' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Review Skill' }).click();
    await expect(
      page.locator('.skill-detail').getByText('This machine', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Body', { exact: true })).toHaveValue(
      'Review {{diff}}',
    );
    await page
      .locator('.skill-detail input')
      .nth(1)
      .fill('Review code thoroughly');
    await expect(page.getByText('unsaved')).toBeVisible();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Skill saved')).toBeVisible();

    await page.goto('/skills');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });
    // The rail row is named by its name alone; its subtitle is the row's
    // description (SplitPaneLayout). The source word lives in the detail pane
    // (`views/skills/skill-view-utils.ts:156-168`; `SkillsView.tsx:351-355`),
    // which the next line asserts: a catalogue skill reads "From
    // a source", the catalogue it was added from.
    await page
      .getByRole('button', { name: 'Registry Skill', exact: true })
      .click();
    await expect(
      page.locator('.skill-detail').getByText('From a source', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save' })).not.toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Edit', exact: true }),
    ).toHaveCount(0);
    await expect(
      page
        .getByRole('region', { name: 'Skill overview' })
        .getByText('Registry managed body', { exact: true }),
    ).toBeVisible();
  });
});

/**
 * Command skills (CAT-R08 / CAT-R09 coverage). A skill declares itself runnable
 * and the whole slash surface follows: the Commands catalogue, the filtered
 * Skills list, and the composer.
 */
type CommandSkill = SkillRecord & {
  command?: { enabled: boolean; name?: string; global?: boolean };
  variables?: Array<{ name: string; description?: string; default?: string }>;
  stats?: {
    runs: number;
    successes: number;
    failures: number;
    qualityScore: number | null;
  };
};

async function seedCommandSkillRoutes(page: Page) {
  const skills = new Map<string, CommandSkill>([
    [
      'release-check',
      {
        name: 'release-check',
        description: 'Ship a release',
        body: 'Ship {{ticket}}',
        source: 'local',
        writable: true,
        origin: 'user',
        path: '/tmp/skills/release-check/SKILL.md',
        installed: true,
        variables: [{ name: 'ticket', description: 'Jira key' }],
        stats: { runs: 2, successes: 2, failures: 0, qualityScore: 100 },
      },
    ],
    [
      'plain-skill',
      {
        name: 'plain-skill',
        description: 'Not a command',
        body: 'Just a skill',
        source: 'local',
        writable: true,
        origin: 'user',
        path: '/tmp/skills/plain-skill/SKILL.md',
        installed: true,
      },
    ],
  ]);
  const runs: string[] = [];

  const listing = () =>
    Array.from(skills.values()).map(({ body: _body, ...rest }) => rest);

  await page.route('**/api/system/skills', async (route) => {
    await route.fulfill({ json: { success: true, data: listing() } });
  });

  await page.route('**/api/skills**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    const runMatch = path.match(/^\/api\/skills\/([^/]+)\/run$/);
    if (runMatch && method === 'POST') {
      const name = decodeURIComponent(runMatch[1]);
      runs.push(name);
      const skill = skills.get(name);
      if (skill) {
        skill.stats = {
          runs: (skill.stats?.runs ?? 0) + 1,
          successes: skill.stats?.successes ?? 0,
          failures: skill.stats?.failures ?? 0,
          qualityScore: skill.stats?.qualityScore ?? null,
        };
      }
      await route.fulfill({
        json: { success: true, data: { name, stats: skill?.stats } },
      });
      return;
    }

    const detailMatch = path.match(/^\/api\/skills\/([^/]+)$/);
    if (detailMatch && method === 'GET') {
      await route.fulfill({
        json: {
          success: true,
          data: skills.get(decodeURIComponent(detailMatch[1])),
        },
      });
      return;
    }
    if (detailMatch && method === 'PUT') {
      const name = decodeURIComponent(detailMatch[1]);
      const updated = {
        ...skills.get(name),
        ...request.postDataJSON(),
        name,
      } as CommandSkill;
      skills.set(name, updated);
      await route.fulfill({ json: { success: true, data: updated } });
      return;
    }
    await route.fallback();
  });

  return { runs, skills };
}

test.describe('Command skills', () => {
  test('the retired playbook link lands on the command-skill list', async ({
    page,
  }) => {
    await seedCommandSkillRoutes(page);

    // The retired path resolves to the surface that absorbed it.
    await page.goto('/playbooks');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/skills$/);
    await expect(page.getByRole('tab', { name: 'Playbooks' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Your skills' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Has a command' }),
    ).toBeVisible();

    await page.goto('/skills?filter=command');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });
    // Nothing is a command yet, and the empty state says exactly that rather
    // than claiming the workspace has no skills.
    await expect(page.getByText('No skills match this filter')).toBeVisible();
  });

  // CAT-R09: the pre-merge editor printed "Slash command: /x" whether or not
  // the command existed. The switch is the thing that makes it exist.
  test('turning on the command switch gives the skill a /command everywhere', async ({
    page,
  }) => {
    const seeded = await seedCommandSkillRoutes(page);

    await page.goto('/skills/release-check');
    await page.waitForSelector('.skill-detail', { timeout: 15_000 });

    await expect(
      page
        .getByRole('region', { name: 'About' })
        .getByText('ticket', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    // The body's variable is derived and shown; its declaration is attached.
    // `exact` picks the derived-variable chip
    // (`views/skills/SkillCommandSection.tsx:139`) out of the three places the
    // body text now appears — the Body textarea and the live `.skill-preview`
    // both read "Ship {{ticket}}".
    await expect(page.getByText('{{ticket}}', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('textbox', { name: 'Description for ticket' }),
    ).toHaveValue('Jira key');
    await expect(
      page.getByText(/2 runs · 2 worked · 0 didn’t/).first(),
    ).toBeVisible();

    await page
      .getByRole('switch', { name: 'Runnable as a slash command' })
      .click();
    // Offered to every agent without a second press.
    await expect(
      page.getByRole('switch', { name: 'Offer to every agent' }),
    ).toBeChecked();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Skill saved')).toBeVisible();

    expect(seeded.skills.get('release-check')?.command).toEqual({
      enabled: true,
      global: true,
    });

    await page.getByRole('button', { name: 'Has a command' }).click();

    // ...and in the filtered Skills list, which a plain skill stays out of.
    await page.goto('/skills?filter=command');
    await page.waitForSelector('.split-pane', { timeout: 15_000 });
    await expect(
      page.getByRole('button', { name: /release-check/ }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /plain-skill/ })).toHaveCount(
      0,
    );
  });

  test('a test run resolves its variables into the turn and opens the dock', async ({
    page,
  }) => {
    await seedCommandSkillRoutes(page);
    // `handleRun` AWAITS the chat turn before it records the run
    // (`views/SkillsView.tsx:281-296`), and this spec mocks only the skills
    // routes — so the run count was waiting on a real turn against the shared
    // instance. Mock the dispatch: the claim under test is that pressing Send
    // opens the dock and posts `/api/skills/<name>/run`, not what a live engine
    // answers.
    const dispatched: Array<Record<string, unknown>> = [];
    await page.route('**/api/orchestration/chat', async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      dispatched.push(body);
      await route.fulfill({
        json: foregroundMessageReceiptEnvelope({
          conversationId: String(body.conversationId ?? ''),
          agent: 'station',
        }),
      });
    });

    await page.goto('/skills/release-check');
    await page.waitForSelector('.skill-detail', { timeout: 15_000 });

    await page.getByRole('button', { name: 'Use', exact: true }).click();
    const runDialog = page.getByRole('dialog', { name: 'Use: release-check' });
    await expect(runDialog).toBeVisible();
    // The dialog clears every typed value when the agents list lands: its reset
    // effect depends on `defaultAgentSlug` = `agents[0]?.slug`
    // (`components/modals/SkillRunModal.tsx:31, 39-45`), and `agents` comes from
    // the LIVE `useAgents()` this spec does not mock. Wait for that read before
    // typing, or the fill is discarded a frame later.
    await expect(runDialog.getByLabel('Agent')).not.toHaveValue('');
    await runDialog.getByLabel('ticket', { exact: true }).fill('ABC-1');
    // The preview substitutes what was typed, so what is sent is visible first.
    await runDialog.getByText('Preview instructions', { exact: true }).click();
    await expect(runDialog.locator('.skill-run__preview')).toHaveText(
      'Ship ABC-1',
    );
    await runDialog
      .getByRole('button', { name: 'Start chat', exact: true })
      .click();

    // The resolved body — not the template — is what the turn carries.
    await expect
      .poll(() => dispatched.map((entry) => entry.message))
      .toContain('Ship ABC-1');
    await expect(
      page.locator('#chat-dock, #chat-workspace-pane'),
    ).toBeVisible();
    // The run COUNT is not asserted here. `handleRun` records it only after the
    // turn it awaits resolves (`views/SkillsView.tsx:292-295`), which needs a
    // whole mocked orchestration turn — and the contract itself is already
    // owned a layer down by
    // `src-server/routes/agents/__tests__/skills.routes.test.ts:339`
    // ("POST /:name/run counts a run and answers with the stats"). What needs a
    // browser is the variable resolution reaching the dispatch, above.
  });

  // #3045: the rendered half of the two-action cap, on a real screen. The
  // static scan reads JSX; this counts the labelled buttons the skill detail
  // header actually shows, at a desktop and a phone width, and then finds the
  // folded actions where they went.
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`the skill detail header shows at most two labelled actions at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await seedCommandSkillRoutes(page);
      await page.goto('/skills/release-check');
      await page.waitForSelector('.skill-detail', { timeout: 15_000 });

      // The WHOLE header is one row: a button added beside the ActionRow is
      // the third label on screen, so it must be counted with the other two.
      const selector = '.skill-detail .detail-header';
      const [header] = await visibleLabelledActions(page, selector);
      // The premise: the row is on screen with its labelled actions, so an
      // empty "over cap" list below is not an empty page.
      if (viewport.width === 390) {
        await expect(
          page
            .locator('.detail-header__mobile-footer')
            .getByRole('button', { name: 'Use', exact: true }),
        ).toBeVisible();
      } else {
        expect(header?.labels).toContain('Use');
      }
      expect(await actionRowsOverCap(page, { selector })).toEqual([]);

      await page.getByRole('button', { name: 'More skill actions' }).click();
      const menu = page.getByRole('menu', { name: 'More skill actions' });
      await expect(
        menu.getByRole('menuitem', { name: 'Export .md' }),
      ).toBeVisible();
      await expect(
        menu.getByRole('menuitem', { name: 'Remove' }),
      ).toBeVisible();
      // Opening the menu adds no labelled button to the row.
      expect(await actionRowsOverCap(page, { selector })).toEqual([]);
    });
  }

  // #1180: `SkillsView` (`guidance`) is one of the routes where
  // `SplitPaneLayout`'s mobile detail sheet marks `PageFrame`'s route frame
  // `inert` (PageFrame.tsx:155) while it is open. `SkillRunModal` and
  // `ImportSkillsModal` render as plain siblings of `SplitPaneLayout`, so
  // either dialog fell inside that `inert` subtree: visible, but `.focus()` a
  // no-op and every button unclickable. A visibility assertion alone cannot
  // tell the two states apart — this proves focus and a real click instead,
  // the same shape #1131's `plugin-update.spec.ts` coverage uses.
  test('skill dialogs stay reachable around a phone mobile detail sheet', async ({
    page,
  }) => {
    await installVisualViewportFixture(page);
    await seedCommandSkillRoutes(page);

    // `SkillRunModal` opens from "Use in a new chat" INSIDE the skill detail — the
    // exact content `SplitPaneLayout` portals into `PageFrame`'s
    // mobile-detail slot once a skill is selected on a phone, so this dialog
    // opens with the ancestor already `inert`.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/skills/release-check');
    await page.waitForSelector('.skill-detail', { timeout: 15_000 });

    await page.getByRole('button', { name: 'Use', exact: true }).click();
    const runDialog = page.getByRole('dialog', { name: 'Use: release-check' });
    await expect(runDialog).toBeVisible();
    await expect(runDialog).toBeFocused();
    await runDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(runDialog).toBeHidden();

    // `ImportSkillsModal` opens from "Import .md" in the LIST pane, which a
    // phone hides (`display: none`) the instant a mobile sheet is showing —
    // so opening it AFTER a skill is already selected on a phone is not
    // reachable through the UI at all. The realistic ordering is the other
    // way around: select the skill and open the dialog while both panes are
    // still visible (desktop — `guidance.selectedId` is deliberately excluded
    // from the route's identity, so selecting a skill never replays the
    // route entrance), then cross the mobile breakpoint underneath both of
    // them — a window resize, a foldable rotation, or a narrowed split view
    // all flip `useIsMobile()` the same way. The dialog's own state survives
    // that; `PageFrame` marking the frame `inert` is what used to trap it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/skills/release-check');
    await page.waitForSelector('.skill-detail', { timeout: 15_000 });
    await page.getByRole('button', { name: 'New skill' }).click();
    await page.getByRole('menuitem', { name: 'Import a .md file' }).click();
    const importDialog = page.getByRole('dialog', { name: 'Import skills' });
    await expect(importDialog).toBeVisible();
    await expect(importDialog).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });

    // Visible is not proof it is still reachable: the HTML spec has the
    // browser blur whatever was focused inside an element the instant it
    // becomes inert — this is the assertion that tells the pre-fix and
    // post-fix states apart.
    await expect(importDialog).toBeFocused();
    await importDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(importDialog).toBeHidden();
  });

  test('a read-only skill explains how to author a workspace skill', async ({
    page,
  }) => {
    const seeded = await seedCommandSkillRoutes(page);
    seeded.skills.set('packaged-skill', {
      name: 'packaged-skill',
      description: 'From a package',
      body: 'Read only',
      source: 'package',
      installed: true,
    });

    await page.goto('/skills/packaged-skill');
    await page.waitForSelector('.skill-detail', { timeout: 15_000 });

    await expect(
      page.getByText(
        /This skill is read-only here.*create a new workspace skill/,
      ),
    ).toBeVisible();
    await expect(
      page.getByRole('switch', { name: 'Runnable as a slash command' }),
    ).toHaveCount(0);
  });
});

test('on a phone Browse pushes a preview and Your skills pins Edit and Use', async ({
  page,
}) => {
  await installVisualViewportFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSkillRoutes(page);
  await page.route('**/api/registry/skills**', async (route) => {
    const url = new URL(route.request().url());
    const data = url.pathname.endsWith('/content')
      ? {
          markdown: '# Published instructions\n\nReview the report.',
          digest: 'e'.repeat(64),
        }
      : [
          {
            id: 'catalog.mobile',
            displayName: 'Published review',
            catalogSourceName: 'Fixture source',
            installed: false,
            catalog: {
              kind: 'skills',
              sourceId: 'fixture',
              itemId: 'published-review',
              revision: '1',
            },
          },
        ];
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/skills');
  await expect(
    page.getByRole('heading', { name: 'Skills', level: 1 }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Browse', exact: true }).click();
  await page
    .getByRole('button', { name: 'Published review', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Published instructions' }),
  ).toBeVisible();
  const browseFooter = page.locator('.detail-header__mobile-footer');
  await expect(
    browseFooter.getByRole('button', { name: 'Add to my skills' }),
  ).toBeVisible();
  const browseBounds = await browseFooter.boundingBox();
  expect(browseBounds!.y + browseBounds!.height).toBeGreaterThan(770);
  await page.getByRole('button', { name: /Back to list/ }).click();
  await page.getByRole('tab', { name: 'Your skills', exact: true }).click();
  await page.getByRole('button', { name: 'Review Skill', exact: true }).click();
  const footer = page.locator('.detail-header__mobile-footer');
  await expect(
    footer.getByRole('button', { name: 'Edit', exact: true }),
  ).toBeVisible();
  await expect(
    footer.getByRole('button', { name: 'Use', exact: true }),
  ).toBeVisible();
  const bounds = await footer.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.y + bounds!.height).toBeGreaterThan(770);
});
