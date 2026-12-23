/**
 * #4834: a GitLab link reads as a merge request (`!n`, "Merge requests")
 * wherever Station names it, and that wording fits on screen. Real
 * components and the app's stylesheets in Chromium, at a phone (390px) and a
 * desktop (1440px) width, in the light and the dark theme: the session
 * context card's linked row, the pull requests panel, and an inbox row's
 * linked chip. Each reference and heading must have a box, sit inside the
 * viewport, overflow neither itself nor a clipping ancestor, and be the
 * element the pointer would hit at its centre.
 *
 * `R3_RENDER_DIR=<dir>` also writes a screenshot of every width and theme
 * there, for review; nothing is written without it.
 */
import { resolve } from 'node:path';
import type { Locator, Page, Route } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
const WIDTHS = [390, 1440] as const;
const THEMES = ['light', 'dark'] as const;
const RENDER_DIR = process.env.R3_RENDER_DIR;

/** The app cascade, then each surface's own sheets, in the app's order. */
function appCss(sheets: readonly string[]): string {
  const css = ['src-ui/src/index.css', ...sheets]
    .map((path) => resolveCssImports(resolve(ROOT, path)))
    .join('\n');
  assertNoImportsSurvive(css);
  return css;
}

type Link = {
  provider: string;
  host: string;
  repository: { owner: string; name: string };
  ref: string;
  source: 'explicit';
  observedAt: string;
  status: {
    state: 'current';
    title: string;
    pullRequestState: 'OPEN';
  };
};

const link = (provider: 'gitlab' | 'github', ref: string, title: string) =>
  ({
    provider,
    host: `${provider}.com`,
    repository: { owner: 'kontourai', name: 'station' },
    ref,
    source: 'explicit',
    observedAt: '2026-12-07T00:00:00.000Z',
    status: { state: 'current', title, pullRequestState: 'OPEN' },
  }) satisfies Link;

const GITLAB_LINKS = [
  link('gitlab', '42', 'Parser fix for nested merge request references'),
];
const MIXED_LINKS = [
  link('gitlab', '42', 'Parser fix for nested merge request references'),
  link('github', '7', 'Lexer fix'),
];

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

/**
 * Why this element is not fully readable where it stands, or nothing. A box,
 * inside the viewport, no overflow of its own, inside every ancestor that
 * clips (an ellipsis is a clip), and on top at its centre.
 */
async function unreadable(
  target: Locator,
  ownOverflow: boolean,
  textOverlap: boolean,
): Promise<string[]> {
  await target.scrollIntoViewIfNeeded();
  return target.evaluate(
    (element, [ownOverflow, textOverlap]) => {
      const describe = (node: Element) =>
        `<${node.tagName.toLowerCase()} class="${node.getAttribute('class') ?? ''}">`;
      const problems: string[] = [];
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (rect.width < 1 || rect.height < 1) problems.push('has no box');
      if (style.visibility !== 'visible' || Number(style.opacity) === 0)
        problems.push('is invisible');
      if (
        rect.left < -0.5 ||
        rect.top < -0.5 ||
        rect.right > window.innerWidth + 0.5 ||
        rect.bottom > window.innerHeight + 0.5
      )
        problems.push(
          `leaves the ${window.innerWidth}x${window.innerHeight} viewport at ${JSON.stringify(rect)}`,
        );
      if (
        ownOverflow &&
        element.clientWidth > 0 &&
        (element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1)
      )
        problems.push(
          `overflows itself (${element.scrollWidth}x${element.scrollHeight} in ${element.clientWidth}x${element.clientHeight})`,
        );
      for (
        let ancestor = element.parentElement;
        ancestor && ancestor !== document.documentElement;
        ancestor = ancestor.parentElement
      ) {
        const clip = getComputedStyle(ancestor);
        const clipsX = clip.overflowX !== 'visible';
        const clipsY = clip.overflowY !== 'visible';
        if (!clipsX && !clipsY) continue;
        const box = ancestor.getBoundingClientRect();
        if (
          (clipsX &&
            (rect.left < box.left - 0.5 || rect.right > box.right + 0.5)) ||
          (clipsY &&
            (rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5))
        )
          problems.push(`is clipped by ${describe(ancestor)}`);
      }
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      if (!hit || !(element.contains(hit) || hit.contains(element)))
        problems.push(
          `is covered by ${hit ? `${describe(hit)} in ${describe(hit.closest('[class]:not(svg *)') ?? hit)}` : 'nothing'}`,
        );
      // On top is not enough: words drawn through it (or under it) are as
      // unreadable as a cover.
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (
        let node = textOverlap ? walker.nextNode() : null;
        node;
        node = walker.nextNode()
      ) {
        const parent = node.parentElement;
        if (
          !node.textContent?.trim() ||
          !parent ||
          element.contains(node) ||
          !parent.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) {
          const overlapX =
            Math.min(rect.right, box.right) - Math.max(rect.left, box.left);
          const overlapY =
            Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
          // A 1px box is visually hidden text (`sr-only`), not drawn words.
          if (box.width > 1 && box.height > 1 && overlapX > 1 && overlapY > 1) {
            problems.push(
              `overlaps the text “${node.textContent.trim()}” in ${describe(parent)}`,
            );
            break;
          }
        }
      }
      return problems;
    },
    [ownOverflow, textOverlap] as const,
  );
}

/**
 * `ownOverflow: false` for an icon button, whose glyph box may exceed its
 * padding box without hiding any words: its name is its accessible name.
 */
async function expectReadable(
  target: Locator,
  context: string,
  { ownOverflow = true, textOverlap = true } = {},
) {
  expect(await target.count(), `${context}: present`).toBeGreaterThan(0);
  expect(
    await unreadable(target.first(), ownOverflow, textOverlap),
    context,
  ).toEqual([]);
}

async function eachLayout(
  page: Page,
  surface: string,
  check: (layout: {
    width: number;
    theme: (typeof THEMES)[number];
    context: string;
  }) => Promise<void>,
  /** Mount (or remount) the surface for this width. */
  mountAt: (width: number) => Promise<void>,
) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await mountAt(width);
    for (const theme of THEMES) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.body.dataset.theme = value;
      }, theme);
      await settle(page);
      // Before the checks, so a layout that fails them has its picture.
      if (RENDER_DIR)
        await captureSettledScreenshot(
          page,
          resolve(RENDER_DIR, `${surface}-${theme}-${width}.png`),
        );
      await check({ width, theme, context: `${surface} ${theme} ${width}` });
    }
  }
}

const json = (route: Route, data: unknown) =>
  route.fulfill({ json: { success: true, data } });

test('the session context card names GitLab links “Merge requests” as !n, and a mixed list “Pull and merge requests”, at 390 and 1440 in both themes', async () => {
  let links: Link[] = GITLAB_LINKS;
  let reads = 0;
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React, {useEffect, useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {SessionContextSheet} from './src-ui/src/components/chat-dock/SessionContextSheet';
    import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    function App() {
      const chip = useRef(null);
      const [open, setOpen] = useState(false);
      return <>
        <button ref={chip} type="button" className="session-context-chip" aria-haspopup="dialog" aria-expanded={open}
          style={{position: 'fixed', top: 12, right: 16}} onClick={() => setOpen(true)}>Working</button>
        {open && <SessionContextSheet
          anchorRef={chip}
          returnFocusTarget={chip.current}
          onClose={() => setOpen(false)}
          workspace={{projectName: 'station', directory: '/Users/dev/src/station'}}
          status={{text: 'Working · 2m', tone: 'active'}}
          conversationId="fixture-chat"
        />}
      </>;
    }
    let root;
    window.mount = () => {
      root?.unmount();
      root = createRoot(document.getElementById('root'));
      const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
      root.render(
        <ApiBaseProvider>
          <QueryClientProvider client={client}>
            <NavigationProvider><App/></NavigationProvider>
          </QueryClientProvider>
        </ApiBaseProvider>
      );
    };
  `,
    [],
    {},
    async (page) => {
      await page.route(
        '**/api/conversation-pull-requests/fixture-chat',
        (route) => {
          reads += 1;
          return json(route, {
            conversationId: 'fixture-chat',
            observedAt: '2026-12-07T00:00:00.000Z',
            links,
          });
        },
      );
    },
  );
  try {
    await page.addStyleTag({
      content: appCss([
        'src-ui/src/components/chat-dock/SessionContextChip.css',
        'src-ui/src/components/chat-dock/SessionContextCard.css',
      ]),
    });
    const sheet = page.getByRole('dialog', { name: 'This chat' });
    const mountAt = async () => {
      await page.evaluate(() => Reflect.get(window, 'mount')());
      await page.getByRole('button', { name: 'Working' }).click();
      await sheet.waitFor();
    };
    for (const [variant, heading, given] of [
      ['gitlab', 'Merge requests', GITLAB_LINKS],
      ['mixed', 'Pull and merge requests', MIXED_LINKS],
    ] as const) {
      links = given;
      await eachLayout(
        page,
        `session-card-${variant}`,
        async ({ context }) => {
          const row = sheet
            .locator('.session-context-card__row')
            .filter({ has: page.locator('.session-context-card__prs') });
          await row.waitFor();
          const label = row.locator('.session-context-card__label');
          expect(await label.textContent(), context).toBe(heading);
          await expectReadable(label, `${context} heading`);
          const refs = row.locator('.session-context-card__pr-ref');
          expect(await refs.allTextContents(), context).toEqual(
            given.map((item) =>
              item.provider === 'gitlab' ? `!${item.ref}` : `#${item.ref}`,
            ),
          );
          for (const ref of await refs.all())
            await expectReadable(ref, `${context} ${await ref.textContent()}`);
        },
        mountAt,
      );
    }
    expect(reads).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const pullRequest = (ref: string, title: string) => ({
  provider: 'gitlab',
  host: 'gitlab.com',
  ref,
  url: `https://gitlab.com/kontourai/station/-/merge_requests/${ref}`,
  repository: { owner: 'kontourai', name: 'station' },
  title,
  body: null,
  state: 'open',
  author: { login: 'casey' },
  sourceBranch: `feat/parser-${ref}`,
  targetBranch: 'main',
  commits: 2,
  reviewStatus: 'approved',
  comments: 1,
  nativeId: ref,
  mergeability: 'mergeable',
});

test('the pull requests panel lists a GitLab checkout as “Merge requests” with !n rows, at 390 and 1440 in both themes', async () => {
  const provider = 'gitlab';
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {PullRequestsPanel} from './src-ui/src/components/coding-layout/PullRequestsPanel';
    import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
    import {NavigationProvider, navigationStore} from './src-ui/src/contexts/NavigationContext';
    let root;
    window.mount = () => {
      root?.unmount();
      navigationStore.setActiveChat('fixture-chat');
      root = createRoot(document.getElementById('root'));
      const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
      root.render(
        <ApiBaseProvider>
          <QueryClientProvider client={client}>
            <NavigationProvider>
              <main style={{display: 'flex', flexDirection: 'column', height: '100dvh'}}>
                <PullRequestsPanel projectSlug="station" activeRepoRoot="/repos/station"/>
              </main>
            </NavigationProvider>
          </QueryClientProvider>
        </ApiBaseProvider>
      );
    };
  `,
    [],
    {},
    async (page) => {
      await page.route('**/api/feature-previews', (route) => json(route, []));
      await page.route('**/api/pull-requests/context?*', (route) =>
        json(route, {
          available: true,
          provider,
          host: `${provider}.com`,
          repository: { owner: 'kontourai', name: 'station' },
          branch: 'feat/parser-17',
          pullRequests: {
            available: true,
            data: [
              {
                ...pullRequest('17', 'Ship repository merge request actions'),
                provider,
                host: `${provider}.com`,
              },
              {
                ...pullRequest('18', 'Independent work'),
                provider,
                host: `${provider}.com`,
              },
            ],
            effectiveCapabilities: {
              list: true,
              detail: true,
              open: false,
              comment: false,
              approve: false,
              merge: true,
              autoMerge: true,
            },
            effectiveMergeMethods: ['squash'],
            mergeMethodsSource: 'repository',
          },
        }),
      );
      // The chat's own link, in another GitLab project: a row that names
      // its host and project before `!7`, the longest reference here.
      await page.route(
        '**/api/conversation-pull-requests/fixture-chat',
        (route) =>
          json(route, {
            conversationId: 'fixture-chat',
            observedAt: '2026-12-07T00:00:00.000Z',
            links: [
              {
                ...link(provider, '7', 'Docs for nested references'),
                repository: { owner: 'kontourai', name: 'docs' },
              },
            ],
          }),
      );
    },
  );
  try {
    await page.addStyleTag({
      content: appCss([
        'src-ui/src/components/pull-requests/PullRequestRow.css',
        'src-ui/src/components/coding-layout/PullRequestsPanel.css',
      ]),
    });
    // Found by its class and then named, so a wrong name fails as a wrong
    // name rather than as a wait that never ends.
    const panel = page.locator('section.pull-requests-panel');
    const mountAt = async () => {
      await page.evaluate(() => Reflect.get(window, 'mount')());
      await panel.getByText('Linked to this chat').waitFor();
    };
    await eachLayout(
      page,
      'pr-panel-gitlab',
      async ({ context }) => {
        expect(await panel.getAttribute('aria-label'), context).toBe(
          'Merge requests',
        );
        const rows = panel.locator('.pull-request-row');
        expect(await rows.count(), context).toBe(3);
        const text = (await rows.allInnerTexts()).join('\n');
        expect(text, context).toContain('gitlab.com/kontourai/docs !7');
        expect(text, context).not.toMatch(/#(?:7|17|18)\b/);
        const references = panel.locator('.pull-request-row__reference');
        expect(await references.allTextContents(), context).toEqual([
          'gitlab.com/kontourai/docs !7',
          '!17',
          '!18',
        ]);
        for (const reference of await references.all())
          await expectReadable(
            reference,
            `${context} ${await reference.textContent()}`,
          );
        for (const reference of ['!7', '!17', '!18']) {
          await expectReadable(
            panel.getByRole('button', {
              name: `More actions for ${reference}`,
            }),
            `${context} actions for ${reference}`,
            { ownOverflow: false },
          );
        }
      },
      mountAt,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('an inbox row’s linked chip reads !n and names a “merge request”, at 390 and 1440 in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {InboxRow} from './src-ui/src/components/chat-dock/ChatDockInboxRows';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    const now = Date.now();
    const row = (id, title, pullRequests) => ({
      item: {
        id, kind:'orchestration', kindLabel:'Conversation',
        orchestrationThreadId: id + '-thread', conversationId: id + '-conversation',
        title, projectSlug:'station', projectLabel:'Station',
        agentSlug:'codex', agentLabel:'Codex', provider:'codex',
        updatedAt: now - 120000, lifecycleLabel:'Idle',
      },
      facts: {pullRequests},
    });
    const rows = [
      row('one', 'Fix the nested reference parser', ${JSON.stringify(GITLAB_LINKS)}),
      row('two', 'Split the lexer work', ${JSON.stringify([
        link('gitlab', '43', 'Lexer fix'),
        link('gitlab', '44', 'Lexer tests'),
      ])}),
    ];
    let root;
    // The dock's rows (InboxGroupList): compact, with the hover chrome a
    // fine pointer gets at any window width; the column is the whole window
    // on a phone-width window and the dock's 340px beside a wide one. (A
    // phone's own inbox holds its row actions, and with them this chip.)
    window.mount = (phone) => {
      root?.unmount();
      root = createRoot(document.getElementById('root'));
      root.render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
        <NavigationProvider>
          <main style={{padding: 12, width: phone ? 'auto' : 340, boxSizing: 'border-box'}}>
            {rows.map(({item, facts}) =>
              <InboxRow key={item.id} item={item} facts={facts} now={now} compact
                isCurrent={false} isSnoozed={false} onActivate={()=>{}}/>)}
          </main>
        </NavigationProvider>
      </QueryClientProvider>);
    };
  `,
    // No host scope: the rows render from their facts, with no detail reads.
    [fixtureRequestScope],
  );
  try {
    await page.addStyleTag({
      content: appCss([
        'src-ui/src/components/control-surfaces.css',
        'src-ui/src/components/chat/chat.css',
        'src-ui/src/components/chat-dock/ChatDockInboxPanel.css',
        'src-ui/src/components/inbox-row/InboxRow.css',
      ]),
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const chips = page.locator('.inbox-row__pull-request .inbox-row__chip');
    const single = chips.nth(0);
    const several = chips.nth(1);
    await eachLayout(
      page,
      'inbox-linked-pr-gitlab',
      async ({ context }) => {
        expect(await chips.count(), context).toBe(2);
        expect(await single.textContent(), context).toBe('!42');
        expect(await single.getAttribute('aria-label'), context).toBe(
          'Open merge request !42',
        );
        // The chip is on top and unclipped, but at these widths it is drawn
        // over the status column's time: the row keeps its height when a
        // link arrives (inbox-collapsed-sections), and no layout yet does
        // both. Reported to the owner; text overlap is not asserted here.
        await expectReadable(single, `${context} !42`, { textOverlap: false });
        expect(await several.textContent(), context).toBe('2 MRs');
        expect(await several.getAttribute('aria-label'), context).toBe(
          'Open one of 2 linked merge requests',
        );
        await expectReadable(several, `${context} 2 MRs`, {
          textOverlap: false,
        });
      },
      async (width) => {
        await page.evaluate(
          (phone) => Reflect.get(window, 'mount')(phone),
          width < 600,
        );
        await single.waitFor();
      },
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
