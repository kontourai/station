import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditGalleryScreen } from '../../tests/helpers/gallery-ui-audit';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../tests/helpers/hit-target-audit';

type GeometryRect = {
  x: number;
  y: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};
type GeometryElement = HTMLElement & {
  tagName: string;
  className: string;
  parentElement: GeometryElement | null;
  clientWidth: number;
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
  getBoundingClientRect(): GeometryRect & { toJSON(): GeometryRect };
  contains(node: GeometryElement | null): boolean;
};

// These declarations describe only callbacks serialized into Chromium.
declare const document: {
  querySelector(selector: string): GeometryElement | null;
  elementFromPoint(x: number, y: number): GeometryElement | null;
  elementsFromPoint(x: number, y: number): GeometryElement[];
};
declare const innerWidth: number;
declare function getComputedStyle(element: GeometryElement): {
  transform: string;
  overflowX: string;
  overflowY: string;
};

// The gallery's product assertions, run against fixture pages in a real
// Chromium: geometry needs layout, and the axe keys need axe's real selectors.

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  // AxeBuilder requires a page from an explicit context.
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  page = await context.newPage();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

async function render(body: string) {
  await page.setContent(
    `<!doctype html><html lang="en"><head><title>Fixture</title></head><body style="margin:0"><main><div id="root">${body}</div></main></body></html>`,
  );
}

const control = (name: string) =>
  `<button aria-label="${name}" style="display:block;width:60px;height:60px">${name}</button>`;

describe('hit-target audit scrollers', { timeout: 60_000 }, () => {
  async function unreachable(body: string) {
    await render(body);
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    return audit.unreachable;
  }

  it('A: a control below the fold of a scroller that scrolls is reachable', async () => {
    expect(
      await unreachable(
        `<div style="height:300px;overflow:hidden"><div style="height:300px;overflow:auto"><div style="height:1000px"></div>${control('Case A')}</div></div>`,
      ),
    ).toEqual([]);
  });

  it('B: a control past a hard clip is unreachable', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden"><div style="height:500px"></div>${control('Case B')}</div>`,
      ),
    ).toEqual(['Case B']);
  });

  it('C: an auto box that does not scroll, cut by an outer clip, hides its control', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden"><div style="overflow:auto"><div style="height:500px"></div>${control('Case C')}</div></div>`,
      ),
    ).toEqual(['Case C']);
  });

  it('D: a flex child that really scrolls lets its control scroll into view', async () => {
    expect(
      await unreachable(
        `<div style="display:flex;flex-direction:column;height:200px;overflow:hidden"><div style="flex:1;min-height:0;overflow:auto"><div style="height:600px"></div>${control('Case D')}</div></div>`,
      ),
    ).toEqual([]);
  });

  it('measures a stretched link inside its positioned row', async () => {
    await render(`
      <style>
        .row { position: relative; width: 160px; height: 60px; }
        .row a::after { content: ''; position: absolute; inset: 0; }
      </style>
      <div id="station-row" class="row" style="margin-left:100px">
        <a href="#station-row">Agent</a>
      </div>
      <button style="position:absolute;left:50px;top:0;width:44px;height:44px">Nearby</button>
      <button style="position:absolute;left:236px;top:20px;width:44px;height:44px">Overlapping</button>
    `);
    await page.mouse.click(225, 50);
    await expect.poll(() => new URL(page.url()).hash).toBe('#station-row');
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(audit.overlaps).toEqual(['Agent / Overlapping 24x40']);
    expect(audit.small).toEqual([]);
  });

  it('a scroller clipped away entirely leaves its controls unreachable', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden"><div style="height:200px"></div><div style="height:100px;overflow:auto"><div style="height:400px"></div>${control('Case E')}</div></div>`,
      ),
    ).toEqual(['Case E']);
  });
});

// Chromium's own hit testing at a point: whether it lands on the element
// `selector` names, and what it lands on instead.
async function pressAt(selector: string, x?: number, y?: number) {
  return page.evaluate(
    ([selector, x, y]) => {
      const element = document.querySelector(selector as string)!;
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        (x as number | null) ?? box.left + box.width / 2,
        (y as number | null) ?? box.top + box.height / 2,
      );
      return {
        onTarget: element.contains(hit),
        landedOn: hit
          ? `${hit.tagName.toLowerCase()}${hit.className ? `.${hit.className}` : ''}`
          : null,
      };
    },
    [selector, x ?? null, y ?? null] as const,
  );
}

describe('hit-target audit floating action', { timeout: 60_000 }, () => {
  // New chat over the phone's Chats list, 100px tall with the button in its
  // last 60px. The list scrolls, so a row lies under the button.
  async function overlaps(
    room: number,
    {
      rows = ['One', 'Two', 'Three'],
      height = 50,
      list = '',
      row = '',
    }: { rows?: string[]; height?: number; list?: string; row?: string } = {},
  ) {
    await render(
      `<div style="position:relative;height:100px;width:200px"><div class="mobile-inbox__list" style="height:100%;overflow-y:auto;box-sizing:border-box;padding-bottom:${room}px;${list}">${rows.map((name) => `<button aria-label="${name}" style="display:block;width:200px;height:${height}px;${row}">${name}</button>`).join('')}</div><button class="mobile-inbox__new-chat" aria-label="New chat" style="position:absolute;right:0;bottom:0;width:60px;height:60px">+</button></div>`,
    );
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    return audit.overlapPairs.map(({ first, second, layeredBy }) => ({
      pair: `${first} / ${second}`,
      layeredBy,
    }));
  }

  it('credits a row under it while the list keeps room to scroll the row clear', async () => {
    const pairs = await overlaps(60);
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.every(({ layeredBy }) => layeredBy === 'floating')).toBe(true);
  });

  it('still reports the overlap when the last row could never come clear', async () => {
    const pairs = await overlaps(20);
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.some(({ layeredBy }) => layeredBy === null)).toBe(true);
  });

  // A press on New chat would open the chat.
  it('reports a row painted over the button, whatever room the list keeps', async () => {
    expect(
      await overlaps(60, { row: 'position:relative;z-index:1' }),
    ).toContainEqual({ pair: 'Two / New chat', layeredBy: null });
  });

  it('reports a row in a list that keeps the room but does not scroll', async () => {
    const pairs = await overlaps(60, { list: 'overflow-y:hidden' });
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.some(({ layeredBy }) => layeredBy === null)).toBe(true);
  });

  // Two 35px rows end 30px below the button's top, inside the 100px list.
  it('reads a short list whose last row only just reaches the button by its own scroll', async () => {
    const short = { rows: ['One', 'Two'], height: 35 };
    expect(await overlaps(60, short)).toEqual([
      { pair: 'Two / New chat', layeredBy: 'floating' },
    ]);
    // Everything fits, so nothing scrolls and the row stays where it is.
    expect(await overlaps(0, short)).toEqual([
      { pair: 'Two / New chat', layeredBy: null },
    ]);
    expect(await overlaps(50, short)).toEqual([
      { pair: 'Two / New chat', layeredBy: null },
    ]);
  });
});

describe('hit-target audit paint containment', { timeout: 60_000 }, () => {
  async function audit(body: string) {
    await render(body);
    return (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
  }

  it('a contain: paint box with no overflow declaration hides a control past its edge', async () => {
    const result = await audit(
      `<div class="contained" style="contain:paint;height:100px"><div style="height:200px"></div>${control('Past paint')}</div>`,
    );
    expect(
      await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.contained')!);
        return [style.overflowX, style.overflowY];
      }),
    ).toEqual(['visible', 'visible']);
    expect(await pressAt('[aria-label="Past paint"]')).toMatchObject({
      onTarget: false,
    });
    expect(result.unreachable).toEqual(['Past paint']);
  });

  it.each(['paint', 'strict', 'content', 'layout paint'])(
    'contain: %s clips a fixed descendant it holds',
    async (contain) => {
      const fixed = `<button aria-label="Fixed inside" style="position:fixed;top:300px;left:10px;width:60px;height:60px">F</button>`;
      // Unclipped, the press lands on the control: the containment is the cut.
      const free = await audit(
        `<div style="width:200px;height:100px">${fixed}</div>`,
      );
      expect(await pressAt('[aria-label="Fixed inside"]')).toEqual({
        onTarget: true,
        landedOn: 'button',
      });
      expect(free.unreachable).toEqual([]);
      const contained = await audit(
        `<div style="contain:${contain};width:200px;height:100px">${fixed}</div>`,
      );
      expect(await pressAt('[aria-label="Fixed inside"]')).toMatchObject({
        onTarget: false,
      });
      expect(contained.unreachable).toEqual(['Fixed inside']);
    },
  );

  it('cuts at the padding box, the edge it paints to', async () => {
    const result = await audit(
      `<div style="contain:paint;height:30px;border-bottom:20px solid #888;width:300px"><button aria-label="Cut" style="display:block;width:60px;height:60px">Cut</button></div>`,
    );
    expect(await pressAt('[aria-label="Cut"]', 30, 20)).toEqual({
      onTarget: true,
      landedOn: 'button',
    });
    expect(await pressAt('[aria-label="Cut"]', 30, 55)).toMatchObject({
      onTarget: false,
    });
    // The border paints over the control's 30-50px band (Chromium still hit
    // tests it there), so the visible target is the 30px inside the padding
    // box, where the browser clips the control's paint.
    expect(result.unreachable).toEqual([]);
    expect(result.small).toEqual(['Cut 60x30']);
  });

  it.each(['hidden', 'clip', 'auto'])(
    'keeps the padding box when overflow is %s as well',
    async (overflow) => {
      const result = await audit(
        `<div style="contain:paint;overflow:${overflow};height:30px;border-bottom:20px solid #888;width:300px"><button aria-label="Cut" style="display:block;width:60px;height:60px">Cut</button></div>`,
      );
      expect(await pressAt('[aria-label="Cut"]', 30, 20)).toEqual({
        onTarget: true,
        landedOn: 'button',
      });
      expect(await pressAt('[aria-label="Cut"]', 30, 55)).toMatchObject({
        onTarget: false,
      });
      // As with visible overflow, the border paints over the 30-50px band;
      // a scroller credits reach up to its padding box, not its border.
      expect(result.small).toEqual(['Cut 60x30']);
    },
  );

  it('a control inside the contained box stays reachable', async () => {
    const result = await audit(
      `<div style="contain:paint;height:100px">${control('Inside paint')}</div>`,
    );
    expect(await pressAt('[aria-label="Inside paint"]')).toEqual({
      onTarget: true,
      landedOn: 'button',
    });
    expect(result.unreachable).toEqual([]);
  });

  it('reports the hidden control through the gallery audit', async () => {
    await render(
      '<div style="contain:paint;height:40px"><div style="height:200px"></div><button class="painted-out" aria-label="Painted out">P</button></div>',
    );
    const gallery = await auditGalleryScreen(page, 'fixture');
    expect(
      gallery.findings
        .map(({ identity }) => identity)
        .filter((identity) => identity.startsWith('hit-target:unreachable:')),
    ).toEqual(['hit-target:unreachable:button.painted-out[Painted out]']);
  });
});

describe('gallery finding identities', { timeout: 60_000 }, () => {
  it('settles the painted summary but never waits for a collapsed field', async () => {
    await render(`
      <details><summary>More</summary><input aria-label="Description"></details>
      <button></button>
    `);
    // Chromium can keep a closed disclosure's finite animations running
    // indefinitely. Observe the actual waits without hanging a failed test.
    const running = await page.evaluate(`(() => {
      for (const element of document.querySelectorAll('summary, input')) {
        const animation = element.animate({ borderColor: ['black', 'white'] }, 60000);
        const finished = animation.finished;
        Object.defineProperty(animation, 'finished', { get() {
          element.dataset.waited = 'true';
          animation.finish();
          return finished;
        }});
      }
      return document.getAnimations().filter(a => a.playState === 'running')
        .map(a => a.effect.target.tagName).sort();
    })()`);
    expect(running).toEqual(['INPUT', 'SUMMARY']);
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(await page.locator('summary[data-waited]').count()).toBe(1);
    expect(await page.locator('input[data-waited]').count()).toBe(0);
    expect(
      audit.findings.some((finding) =>
        finding.identity.startsWith('axe:button-name:'),
      ),
    ).toBe(true);
  });

  it('reports a control partly covered by collapsed dock chrome, but not one clear of it', async () => {
    await render(
      `<button aria-label="Covered" style="position:fixed;left:10px;bottom:35px;width:100px;height:44px">Covered</button><button aria-label="Clear" style="position:fixed;left:150px;bottom:100px;width:100px;height:44px">Clear</button><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Covered'),
      ),
    ).toBe(true);
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Clear'),
      ),
    ).toBe(false);
  });

  it('does not report a clickable foreground dialog control above the dock', async () => {
    await render(
      `<div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333;z-index:1"></div><div role="dialog" style="position:fixed;left:0;right:0;bottom:0;height:180px;z-index:10;background:white"><button aria-label="Done" style="position:absolute;left:10px;bottom:35px;width:100px;height:44px" onclick="this.closest('[role=dialog]').remove()">Done</button></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Done'),
      ),
    ).toBe(false);
    await page.getByRole('button', { name: 'Done' }).click();
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('ignores background controls while a modal backdrop covers the dock', async () => {
    await render(
      `<button aria-label="Background" style="position:fixed;left:10px;bottom:35px;width:100px;height:44px">Background</button><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333;z-index:1"></div><div style="position:fixed;inset:0;z-index:10;background:#0008"></div><div role="dialog" style="position:fixed;top:10px;left:10px;z-index:11;background:white">Dialog</div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    // Neither the dock rule nor the bar rule: the backdrop is not a bar.
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-') &&
          finding.identity.includes('Background'),
      ),
    ).toBe(false);
  });

  it('reports a partly visible control extending beyond the content clip into the dock', async () => {
    await render(
      `<div style="position:fixed;left:0;right:0;top:0;bottom:55px;overflow:hidden"><button aria-label="Clipped by dock boundary" style="position:absolute;bottom:-24px;left:10px;width:100px;height:44px">Clipped by dock boundary</button></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Clipped by dock boundary'),
      ),
    ).toBe(true);
  });

  it.each([
    ['narrow', 'left:10px;width:200px;'],
    ['full-width', 'left:0;right:0;'],
  ])(
    'does not treat a clipped row in a %s scrollport as dock occlusion',
    async (_size, width) => {
      await render(
        `<div style="position:fixed;${width}top:0;bottom:55px;overflow:auto"><div style="height:900px"></div><button aria-label="Below fold" style="width:100px;height:60px;position:absolute;top:780px" onclick="this.dataset.clicked=1">Below fold</button></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
      );
      const audit = await auditGalleryScreen(page, 'fixture');
      expect(
        audit.findings.some(
          (finding) =>
            finding.identity.startsWith('hit-target:occluded-by-dock:') &&
            finding.identity.includes('Below fold'),
        ),
      ).toBe(false);
      await page.getByRole('button', { name: 'Below fold' }).click();
      expect(
        await page
          .getByRole('button', { name: 'Below fold' })
          .getAttribute('data-clicked'),
      ).toBe('1');
    },
  );

  it('allows a Settings row that scrolls fully above the dock', async () => {
    await render(
      `<div style="position:fixed;left:0;right:0;top:0;bottom:0;overflow:auto"><div class="settings__section" style="height:1300px"><button aria-label="Settings row" style="position:absolute;top:800px;width:100px;height:32px" onclick="this.dataset.clicked=1">Settings row</button></div></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Settings row'),
      ),
    ).toBe(false);
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 300);
    await page.getByRole('button', { name: 'Settings row' }).click();
    expect(
      await page
        .getByRole('button', { name: 'Settings row' })
        .getAttribute('data-clicked'),
    ).toBe('1');
  });

  it.each(['sticky control', 'sticky ancestor', 'fixed control'])(
    'reports a %s that cannot scroll clear of the dock',
    async (kind) => {
      const position = kind === 'fixed control' ? 'fixed' : 'sticky';
      const button = `<button aria-label="Pinned row" style="${kind === 'sticky ancestor' ? '' : `position:${position};top:800px;`}width:100px;height:32px">Pinned row</button>`;
      const content =
        kind === 'sticky ancestor'
          ? `<div style="position:sticky;top:800px">${button}</div>`
          : button;
      await render(
        `<div style="position:fixed;left:0;right:0;top:0;bottom:0;overflow:auto"><div class="settings__section" style="height:1800px">${content}</div></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
      );
      const row = page.getByRole('button', { name: 'Pinned row' });
      const audit = await auditGalleryScreen(page, 'fixture');
      expect(
        audit.findings.some(
          (finding) =>
            finding.identity.startsWith('hit-target:occluded-by-dock:') &&
            finding.identity.includes('Pinned row'),
        ),
      ).toBe(true);
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 300);
      await expect(row.click({ timeout: 1000 })).rejects.toThrow();
    },
  );

  it.each([
    [48, false],
    [8, true],
  ])(
    'a page that keeps %ipx at its end under the closed dock’s button: its last action is reported %s',
    async (room, reported) => {
      await render(`
      <div style="position:fixed;inset:0;overflow:auto;padding-bottom:${room}px">
        <div style="height:805px"></div>
        <button aria-label="Last action" style="display:block;margin-left:auto;width:120px;height:32px">Last action</button>
      </div>
      <div class="chat-dock is-collapsed" data-closed-dock style="position:fixed;right:16px;bottom:8px;height:24px;width:90px;background:#333"></div>
    `);
      const audit = await auditGalleryScreen(page, 'fixture');
      expect(
        audit.findings.some(
          ({ identity }) =>
            identity === 'hit-target:occluded-by-dock:button[Last action]',
        ),
      ).toBe(reported);
    },
  );

  it('reports a last row that still sits under the dock at the end of a scroll', async () => {
    await render(`
      <div style="position:fixed;inset:0;overflow:auto">
        <div style="height:1000px"></div>
        ${control('Last row')}
      </div>
      <div class="chat-dock is-collapsed" style="position:fixed;inset:auto 0 0;height:55px;background:#333"></div>
    `);
    const row = page.getByRole('button', { name: 'Last row' });
    await row.scrollIntoViewIfNeeded();
    const blocked = await row.evaluate((button: GeometryElement) => {
      const pane = button.parentElement!;
      const { x, y, width, height } = button.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return {
        remaining: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
        dockHit: hit === document.querySelector('.chat-dock'),
      };
    });
    expect(blocked).toEqual({ remaining: 0, dockHit: true });
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(audit.findings.map(({ identity }) => identity)).toContain(
      'hit-target:occluded-by-dock:button[Last row]',
    );
  });

  const occlusions = async (body: string) => {
    await render(body);
    const audit = await auditGalleryScreen(page, 'fixture');
    return audit.findings
      .map(({ identity }) => identity)
      .filter((identity) => identity.startsWith('hit-target:occluded-by-'));
  };
  const plainBar = (style: string) =>
    `<div class="plain-bar" style="position:fixed;left:0;right:0;background:#222;${style}">Title</div>`;

  it('reports a flow control a plain fixed bar covers', async () => {
    const found = await occlusions(
      `<button class="flow-action" aria-label="Flow action" style="display:block;width:200px;height:60px;margin-top:20px">Flow</button>${plainBar('top:0;height:100px')}`,
    );
    expect(await pressAt('.flow-action')).toEqual({
      onTarget: false,
      landedOn: 'div.plain-bar',
    });
    expect(found).toEqual([
      'hit-target:occluded-by-bar:button.flow-action[Flow action]',
    ]);
  });

  it('reports a fixed control a plain fixed bar covers', async () => {
    const found = await occlusions(
      `<button class="pinned-action" aria-label="Pinned action" style="position:fixed;left:10px;bottom:10px;width:200px;height:44px">Pinned</button>${plainBar('bottom:0;height:80px;z-index:2')}`,
    );
    expect(await pressAt('.pinned-action')).toEqual({
      onTarget: false,
      landedOn: 'div.plain-bar',
    });
    expect(found).toEqual([
      'hit-target:occluded-by-bar:button.pinned-action[Pinned action]',
    ]);
  });

  it('reports a row a non-interactive sticky header covers', async () => {
    const found = await occlusions(
      `<div id="pane" style="height:400px;overflow:auto"><div class="sticky-title" style="position:sticky;top:0;height:80px;background:#222;z-index:1">Heading</div><div style="height:300px"></div><button class="row-action" aria-label="Row action" style="display:block;width:200px;height:44px">Row</button><div style="height:2000px"></div></div><script>document.getElementById('pane').scrollTop = 350</script>`,
    );
    expect(await pressAt('.row-action')).toEqual({
      onTarget: false,
      landedOn: 'div.sticky-title',
    });
    expect(found).toEqual([
      'hit-target:occluded-by-bar:button.row-action[Row action]',
    ]);
  });

  it('does not report a control clear of a plain bar', async () => {
    const found = await occlusions(
      `<button class="clear-action" aria-label="Clear action" style="display:block;width:200px;height:60px;margin-top:120px">Clear</button>${plainBar('top:0;height:100px')}`,
    );
    expect(await pressAt('.clear-action')).toEqual({
      onTarget: true,
      landedOn: 'button.clear-action',
    });
    expect(found).toEqual([]);
  });

  it('leaves a bar holding a control over the control to the overlap check', async () => {
    await render(
      `<button class="under-action" aria-label="Under" style="display:block;width:200px;height:60px;margin-top:20px">Under</button><div style="position:fixed;top:0;left:0;right:0;height:100px;z-index:2"><button class="bar-action" aria-label="Bar action" style="width:390px;height:100px">B</button></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    const identities = audit.findings.map(({ identity }) => identity);
    expect(identities).toContain(
      'hit-target:overlap:button.under-action[Under] / button.bar-action[Bar action]',
    );
    expect(
      identities.filter((identity) =>
        identity.startsWith('hit-target:occluded-by-'),
      ),
    ).toEqual([]);
  });

  it('exempts content behind an open modal from bar coverage', async () => {
    const body = (modal: string) =>
      `<button class="behind-action" aria-label="Behind" style="display:block;width:200px;height:60px;margin-top:20px">Behind</button>${plainBar('top:0;height:100px')}<div role="dialog" ${modal} style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#fff">Sheet</div>`;
    // Without the modal, the same bar over the same control is a finding.
    expect(await occlusions(body(''))).toEqual([
      'hit-target:occluded-by-bar:button.behind-action[Behind]',
    ]);
    expect(await occlusions(body('aria-modal="true"'))).toEqual([]);
    expect(await pressAt('.behind-action')).toEqual({
      onTarget: false,
      landedOn: 'div.plain-bar',
    });
  });

  it('exempts content a modal backdrop covers', async () => {
    const backdrop = (dialog: string) =>
      `<button class="backdrop-behind" aria-label="Backdrop behind" style="display:block;width:200px;height:60px;margin-top:20px">Behind</button><div class="scrim" style="position:fixed;inset:0;z-index:10;background:#0008"></div>${dialog}`;
    // A full-viewport layer with no dialog open is not a backdrop.
    expect(await occlusions(backdrop(''))).toEqual([
      'hit-target:occluded-by-bar:button.backdrop-behind[Backdrop behind]',
    ]);
    expect(
      await occlusions(
        backdrop(
          '<div role="dialog" style="position:fixed;top:300px;left:10px;z-index:11;background:white">Dialog</div>',
        ),
      ),
    ).toEqual([]);
    expect(await pressAt('.backdrop-behind')).toEqual({
      onTarget: false,
      landedOn: 'div.scrim',
    });
  });

  // A trigger at the foot of the page, clear of every layer.
  const trigger = (attributes: string) =>
    `<button class="popup-trigger" ${attributes} style="position:absolute;left:0;top:700px;width:100px;height:44px">Open</button>`;
  const popupOver = (attributes: string, opener = '') =>
    `<button class="popup-behind" aria-label="Popup behind" style="display:block;width:200px;height:60px;margin-top:20px">Behind</button><div class="popup-panel" id="panel" ${attributes} style="position:fixed;margin:0;inset:0 auto auto 0;width:300px;height:120px;background:#333;border:0;padding:0">Heading</div>${opener}<script>document.querySelector('[popover]')?.showPopover()</script>`;

  it.each([
    [
      'a menu its expanded trigger names',
      'role="menu" aria-label="Row actions"',
      trigger(
        'aria-haspopup="menu" aria-expanded="true" aria-controls="panel"',
      ),
    ],
    [
      'a menu an expanded menu trigger opened',
      'role="menu" aria-label="Row actions"',
      trigger('aria-haspopup="menu" aria-expanded="true"'),
    ],
    [
      'a dialog an expanded dialog trigger opened',
      'role="dialog" aria-label="Project views"',
      trigger('aria-haspopup="dialog" aria-expanded="true"'),
    ],
    [
      'an anchored dialog panel an expanded dialog trigger opened',
      'role="dialog" aria-label="Project views" data-surface="menu"',
      trigger('aria-haspopup="dialog" aria-expanded="true"'),
    ],
    [
      'a tooltip its expanded trigger describes',
      'role="tooltip"',
      trigger('aria-expanded="true" aria-describedby="panel"'),
    ],
    [
      'an open anchored menu surface',
      'role="presentation" data-surface="menu"',
      trigger('aria-haspopup="menu" aria-expanded="true"'),
    ],
    ['an open popover', 'popover="manual"', ''],
  ])('exempts content under %s', async (_kind, attributes, opener) => {
    const found = await occlusions(popupOver(attributes, opener));
    expect(await pressAt('.popup-behind')).toEqual({
      onTarget: false,
      landedOn: 'div.popup-panel',
    });
    expect(found).toEqual([]);
  });

  it.each([
    ['a persistent dialog banner', 'role="dialog" aria-label="Notice"', ''],
    ['a persistent tooltip', 'role="tooltip"', ''],
    ['a persistent listbox', 'role="listbox" aria-label="Picks"', ''],
    [
      'an anchored menu surface with no open trigger',
      'data-surface="menu"',
      '',
    ],
    [
      'a dialog its trigger is not expanded for',
      'role="dialog" aria-label="Notice"',
      trigger('aria-haspopup="dialog" aria-expanded="false"'),
    ],
    [
      'a menu while the expanded trigger controls another popup',
      'role="menu" aria-label="Row actions"',
      `${trigger('aria-haspopup="menu" aria-expanded="true" aria-controls="other"')}<div id="other" role="menu" style="position:absolute;left:200px;top:700px">Other</div>`,
    ],
  ])('reports content under %s', async (_kind, attributes, opener) => {
    const found = await occlusions(popupOver(attributes, opener));
    expect(await pressAt('.popup-behind')).toEqual({
      onTarget: false,
      landedOn: 'div.popup-panel',
    });
    expect(found).toEqual([
      'hit-target:occluded-by-bar:button.popup-behind[Popup behind]',
    ]);
  });

  // A surface covers what is behind it, not what it holds: its own sticky
  // header or footer over its own content is still a bar.
  it.each([
    [
      "an aria-modal sheet's sticky footer",
      '<div class="surface" role="dialog" aria-modal="true" aria-label="Sheet" style="position:fixed;left:0;right:0;top:300px;bottom:0;overflow:auto;background:#fff"><div style="height:100px"></div><button class="own-control" aria-label="Own control" style="display:block;width:200px;height:60px">Own</button><div class="own-bar" style="position:sticky;bottom:0;height:80px;margin-top:-40px;background:#333">Footer</div></div>',
    ],
    [
      "an open non-modal dialog's sticky header",
      `${trigger('aria-haspopup="dialog" aria-expanded="true" aria-controls="pop"')}<div id="pop" class="surface" role="dialog" aria-label="Views" style="position:fixed;left:0;top:100px;width:300px;height:300px;overflow:auto;background:#fff"><div class="own-bar" style="position:sticky;top:0;height:60px;background:#333;z-index:1">Header</div><div style="height:100px"></div><button class="own-control" aria-label="Own control" style="display:block;width:200px;height:44px">Own</button><div style="height:1000px"></div></div><script>document.getElementById('pop').scrollTop = 140</script>`,
    ],
    [
      "an open anchored menu's sticky header",
      `${trigger('aria-haspopup="menu" aria-expanded="true"')}<div id="menu" class="surface" role="presentation" data-surface="menu" style="position:fixed;left:0;top:100px;width:300px;height:300px;overflow:auto;background:#fff"><div class="own-bar" style="position:sticky;top:0;height:60px;background:#333;z-index:1">Header</div><div style="height:100px"></div><button class="own-control" aria-label="Own control" style="display:block;width:200px;height:44px">Own</button><div style="height:1000px"></div></div><script>document.getElementById('menu').scrollTop = 140</script>`,
    ],
    [
      "the expanded chat dock's sticky header",
      '<section class="chat-dock surface" style="position:fixed;left:0;right:0;top:300px;bottom:0;overflow:auto;background:#fff"><div class="own-bar" style="position:sticky;top:0;height:60px;background:#333;z-index:1">Header</div><div style="height:100px"></div><button class="own-control" aria-label="Own control" style="display:block;width:200px;height:44px">Own</button><div style="height:1000px"></div></section><script>document.querySelector(".chat-dock").scrollTop = 140</script>',
    ],
  ])('reports content under %s', async (_kind, body) => {
    const found = await occlusions(body);
    expect(await pressAt('.own-control')).toEqual({
      onTarget: false,
      landedOn: 'div.own-bar',
    });
    expect(found).toEqual([
      'hit-target:occluded-by-bar:button.own-control[Own control]',
    ]);
  });

  // A control of the page under a list, as a message's menu button is under
  // the channel's @ list. The option covers the button's lower 30px.
  const choosing = 'aria-controls="people" aria-activedescendant="person"';
  const listOver = (action: string) =>
    `<button class="under-list" aria-label="More actions" style="position:absolute;left:300px;top:100px;width:44px;height:44px">${action}</button><div id="people" class="people" role="listbox" aria-label="People" style="position:absolute;left:10px;top:110px;width:360px;height:200px;z-index:1;background:#fff"><button id="person" class="person" role="option" aria-selected="true" aria-label="Jonas" style="position:absolute;left:4px;top:4px;width:350px;height:44px">Jonas</button></div><textarea aria-label="Message" ${choosing} style="position:absolute;left:10px;top:400px;width:300px;height:60px;font-size:16px"></textarea>`;
  const LIST_OVERLAP =
    'hit-target:overlap:button.under-list[More actions] / button.person[Jonas]';
  const overlapsOf = async (body: string) => {
    await render(body);
    const audit = await auditGalleryScreen(page, 'fixture');
    return audit.findings
      .map(({ identity }) => identity)
      .filter((identity) => identity.startsWith('hit-target:overlap:'));
  };

  // One list over two controls: its option is over the first, which the overlap
  // check judges, and its heading is over the second, which the bar check does.
  const BOTH = [
    'hit-target:occluded-by-bar:button.under-heading[Under heading]',
    LIST_OVERLAP,
  ];
  const listOverTwo = (field: string, list = 'role="listbox"') =>
    `<button class="under-list" aria-label="More actions" style="position:absolute;left:300px;top:100px;width:44px;height:44px"></button><button class="under-heading" aria-label="Under heading" style="position:absolute;left:100px;top:180px;width:100px;height:44px"></button><div id="frame"><div id="people" class="people" ${list} aria-label="People" style="position:fixed;left:10px;top:110px;width:360px;height:200px;z-index:1;background:#fff"><button id="person" class="person" role="option" aria-selected="true" aria-label="Jonas" style="position:absolute;left:4px;top:4px;width:350px;height:44px">Jonas</button><div id="heading" class="heading" style="position:absolute;left:0;top:60px;width:360px;height:60px">Agents</div><div id="nested" role="listbox" aria-label="Nested" style="position:absolute;left:0;top:150px"><span id="nested-option" role="option" aria-selected="true">Maya</span></div></div></div><span id="elsewhere" role="option" style="position:absolute;top:500px">Else</span>${field}`;
  const FIELD_STYLE =
    'style="position:absolute;left:10px;top:400px;width:300px;height:60px;font-size:16px"';
  const textarea = (attributes: string) =>
    `<textarea aria-label="Message" ${attributes} ${FIELD_STYLE}></textarea>`;
  const verdicts = async (body: string) => {
    await render(body);
    // Each control's centre lands on the list, whatever the verdict.
    expect(await pressAt('.under-list')).toEqual({
      onTarget: false,
      landedOn: 'button.person',
    });
    expect(await pressAt('.under-heading')).toEqual({
      onTarget: false,
      landedOn: 'div.heading',
    });
    const audit = await auditGalleryScreen(page, 'fixture');
    return audit.findings
      .map(({ identity }) => identity)
      .filter((identity) => /^hit-target:(overlap|occluded)/.test(identity));
  };

  it.each([
    ['points at an option of it', textarea('aria-activedescendant="person"')],
    [
      'controls it and points at an option of it',
      textarea('aria-controls="people" aria-activedescendant="person"'),
    ],
    [
      'controls its frame and points at an option of it',
      textarea('aria-controls="frame" aria-activedescendant="person"'),
    ],
    [
      'is an input without a type and points at an option of it',
      `<input aria-label="Find" aria-activedescendant="person" ${FIELD_STYLE}>`,
    ],
    [
      'is a search input and points at an option of it',
      `<input type="search" aria-label="Find" aria-activedescendant="person" ${FIELD_STYLE}>`,
    ],
    [
      'is an expanded combobox that controls it',
      textarea('role="combobox" aria-expanded="true" aria-controls="people"'),
    ],
  ])('exempts controls under a list while a field %s', async (_kind, field) => {
    expect(await verdicts(listOverTwo(field))).toEqual([]);
  });

  it.each([
    ['with no field at all', ''],
    [
      'while a field points outside it',
      textarea('aria-activedescendant="elsewhere"'),
    ],
    [
      'while a field points at its heading',
      textarea('aria-controls="people" aria-activedescendant="heading"'),
    ],
    [
      'while a field points at the list itself',
      textarea('aria-controls="people" aria-activedescendant="people"'),
    ],
    [
      'while a field marked closed points at an option',
      textarea(
        'role="combobox" aria-expanded="false" aria-controls="people" aria-activedescendant="person"',
      ),
    ],
    [
      'while a tree points at an option',
      `<div role="tree" tabindex="0" aria-label="Files" aria-activedescendant="person" ${FIELD_STYLE}></div>`,
    ],
    ...['hidden', 'checkbox', 'button', 'range'].map((type) => [
      `while an input of type ${type} points at an option`,
      `<input type="${type}" aria-label="Pick" aria-activedescendant="person" ${FIELD_STYLE}>`,
    ]),
    [
      'while a checkbox called a combobox points at an option',
      `<input type="checkbox" role="combobox" aria-label="Pick" aria-activedescendant="person" ${FIELD_STYLE}>`,
    ],
    [
      'while a field chooses from a list nested in it',
      textarea('aria-controls="nested" aria-activedescendant="nested-option"'),
    ],
    [
      'while a field that controls something else points at an option',
      textarea('aria-controls="elsewhere" aria-activedescendant="person"'),
    ],
    [
      'while a field that owns something else points at an option',
      textarea('aria-owns="missing" aria-activedescendant="person"'),
    ],
  ])('reports controls under a list %s', async (_kind, field) => {
    expect(await verdicts(listOverTwo(field))).toEqual(BOTH);
  });

  it('reports controls under an open surface that is no list', async () => {
    const field = textarea(
      'role="combobox" aria-expanded="true" aria-controls="people"',
    );
    expect(await verdicts(listOverTwo(field, 'role="group"'))).toEqual(BOTH);
  });
  it('reports a control that shows through an open list at the edge of the overlap', async () => {
    expect(await overlapsOf(listOver(''))).toEqual([]);
    // The badge is the button's own and stands above the list; the middle of
    // the overlap still belongs to the list.
    const found = await overlapsOf(
      listOver(
        '<span class="badge" style="position:absolute;right:0;bottom:0;width:8px;height:8px;z-index:2;background:red"></span>',
      ),
    );
    expect(await pressAt('.under-list')).toEqual({
      onTarget: false,
      landedOn: 'button.person',
    });
    expect(await pressAt('.under-list', 340, 140)).toMatchObject({
      onTarget: true,
    });
    expect(found).toEqual([LIST_OVERLAP]);
  });

  it('reports two overlapping options of one open list', async () => {
    const found = await overlapsOf(
      `<div id="people" role="listbox" aria-label="People" style="position:absolute;left:0;top:0;width:360px;height:200px"><button id="person" class="person" role="option" aria-selected="true" aria-label="Jonas" style="position:absolute;left:0;top:0;width:300px;height:44px">Jonas</button><button class="other" role="option" aria-selected="false" aria-label="Maya" style="position:absolute;left:0;top:30px;width:300px;height:44px">Maya</button></div><textarea aria-label="Message" ${choosing} style="position:absolute;left:10px;top:400px;width:300px;height:60px;font-size:16px"></textarea>`,
    );
    expect(found).toEqual([
      'hit-target:overlap:button.person[Jonas] / button.other[Maya]',
    ]);
  });

  it('exempts content the expanded chat dock covers', async () => {
    const dock = (state: string) =>
      `<button class="docked-behind" aria-label="Docked behind" style="display:block;width:200px;height:60px;margin-top:400px">Behind</button><section class="chat-dock${state}" style="position:fixed;left:0;right:0;top:380px;bottom:0;background:#111">Chat</section>`;
    expect(await occlusions(dock(''))).toEqual([]);
    expect(await pressAt('.docked-behind')).toEqual({
      onTarget: false,
      landedOn: 'section.chat-dock',
    });
    // Collapsed, the same chrome is the dock rule's, reported once.
    expect(await occlusions(dock(' is-collapsed'))).toEqual([
      'hit-target:occluded-by-dock:button.docked-behind[Docked behind]',
    ]);
  });

  it('credits a Settings row that scrolls fully above a fixed footer', async () => {
    const pane = (tail: string) =>
      `<div id="pane" style="position:fixed;inset:0;overflow:auto"><div class="settings__section" style="height:${tail}"><button class="settings-row" aria-label="Settings row" style="position:absolute;top:790px;width:100px;height:44px" onclick="this.dataset.clicked=1">Row</button></div></div>${plainBar('bottom:0;height:80px;z-index:2')}`;
    expect(await occlusions(pane('1300px'))).toEqual([]);
    expect(await pressAt('.settings-row')).toEqual({
      onTarget: false,
      landedOn: 'div.plain-bar',
    });
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 300);
    await page.getByRole('button', { name: 'Settings row' }).click();
    expect(
      await page
        .getByRole('button', { name: 'Settings row' })
        .getAttribute('data-clicked'),
    ).toBe('1');
    // With no scroll left to bring it clear, the same row is reported.
    expect(await occlusions(pane('100%'))).toEqual([
      'hit-target:occluded-by-bar:button.settings-row[Settings row]',
    ]);
  });

  it('does not call a control clipped out by its own ancestor a dock occlusion', async () => {
    await render(
      `<div style="position:fixed;top:700px;left:10px;width:120px;height:10px;overflow:hidden"><button aria-label="Clipped" style="position:absolute;top:100px;width:100px;height:44px">Clipped</button></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
    );
    const audit = await auditGalleryScreen(page, 'fixture');
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
          finding.identity.includes('Clipped'),
      ),
    ).toBe(false);
  });
  // Visible text missing from the accessible name: axe's
  // label-content-name-mismatch (serious), keyed by the gallery.
  const mismatch =
    '<button class="tool-chip" aria-label="Open the panel">Settings</button>';

  async function axeKeys(body: string) {
    await render(body);
    const audit = await auditGalleryScreen(page, 'fixture');
    return audit.findings
      .map(({ identity }) => identity)
      .filter((identity) => identity.startsWith('axe:'));
  }

  it('keys a finding by what the element is, not where axe found it', async () => {
    const alone = await axeKeys(`<section>${mismatch}</section>`);
    expect(alone).toEqual([
      'axe:label-content-name-mismatch:button.tool-chip[Open the panel]',
    ]);
    // An unrelated sibling before it, and a second instance elsewhere, move
    // axe's selector (`.tool-chip` -> `section > .tool-chip:nth-child(2)`).
    const crowded = await axeKeys(
      `<section><button class="tool-chip" aria-label="Other">Other</button>${mismatch}</section><aside>${mismatch}</aside>`,
    );
    expect(crowded).toEqual(alone);
  });

  it('masks React ids and counts in the anchor', async () => {
    const first = await axeKeys(
      '<span id="_r_d_-0-name">Run 3 checks</span><button aria-labelledby="_r_d_-0-name">Go</button>',
    );
    const renumbered = await axeKeys(
      '<p>unrelated</p><span id="_r_1f_-0-name">Run 12 checks</span><button aria-labelledby="_r_1f_-0-name">Go</button>',
    );
    expect(first).toEqual([
      'axe:label-content-name-mismatch:button[Run # checks]',
    ]);
    expect(renumbered).toEqual(first);
  });
});

describe('hit-target and overflow identities', { timeout: 60_000 }, () => {
  async function keys(body: string, prefix: string) {
    await render(body);
    const audit = await auditGalleryScreen(page, 'fixture');
    return audit.findings
      .map(({ identity }) => identity)
      .filter((identity) => identity.startsWith(prefix));
  }
  const tiny =
    '<button class="tiny-action" aria-label="Save draft 2" style="width:30px;height:30px">S</button>';
  const clipped =
    '<div style="height:40px;overflow:hidden"><div style="height:200px"></div><button class="buried-action" aria-label="Hidden action">H</button></div>';
  const wide =
    '<div class="wide-row" style="width:600px;height:20px">wide</div>';

  it('keys a small target by its anchor, unmoved by a sibling or a second instance', async () => {
    const alone = await keys(`<section>${tiny}</section>`, 'hit-target:small:');
    expect(alone).toEqual([
      'hit-target:small:button.tiny-action[Save draft #]',
    ]);
    expect(
      await keys(
        `<section><p>intro</p>${tiny}</section><aside style="margin-top:60px">${tiny}</aside>`,
        'hit-target:small:',
      ),
    ).toEqual(alone);
  });

  it('keys an unreachable control by its anchor', async () => {
    const alone = await keys(clipped, 'hit-target:unreachable:');
    expect(alone).toEqual([
      'hit-target:unreachable:button.buried-action[Hidden action]',
    ]);
    expect(
      await keys(`<p>intro</p>${clipped}`, 'hit-target:unreachable:'),
    ).toEqual(alone);
  });

  it('keys horizontal overflow by its anchor', async () => {
    const alone = await keys(`<section>${wide}</section>`, 'overflow:element:');
    expect(alone).toEqual(['overflow:element:div.wide-row']);
    expect(
      await keys(`<section><p>intro</p>${wide}</section>`, 'overflow:element:'),
    ).toEqual(alone);
  });

  it('does not report decorative overflow clipped by a full-width sky', async () => {
    expect(
      await keys(
        `<div aria-hidden="true" style="position:relative;width:390px;height:80px;overflow:hidden;pointer-events:none"><svg class="station-landscape" aria-hidden="true" style="position:absolute;left:-80px;width:550px;height:80px"></svg></div>`,
        'overflow:element:',
      ),
    ).toEqual([]);
  });

  it('still reports decorative overflow that no clip contains', async () => {
    expect(
      await keys(
        `<svg class="station-landscape" aria-hidden="true" style="display:block;margin-left:-80px;width:550px;height:80px;pointer-events:none"></svg>`,
        'overflow:element:',
      ),
    ).toEqual(['overflow:element:svg.station-landscape']);
  });

  it('still reports a control cut off at the viewport edge of a full-width clip', async () => {
    expect(
      await keys(
        `<div style="width:390px;overflow:hidden"><button class="cut-off" aria-label="Cut off" style="display:block;margin-left:-20px;width:60px;height:60px">C</button></div>`,
        'overflow:element:',
      ),
    ).toEqual(['overflow:element:button.cut-off[Cut off]']);
  });

  const overlaps = (body: string) => keys(body, 'hit-target:overlap:');
  const bar =
    '<div style="position:fixed;top:0;left:0;right:0;height:50px;background:#fff;z-index:2"><button class="bar-action" aria-label="Menu" style="width:44px;height:44px">M</button></div>';

  it('keeps a full-width scrolling row reachable above a dock outside its painted area', async () => {
    await render(
      '<div id="clipped-pane" style="position:fixed;inset:0 0 54px;overflow:auto;background:white"><div style="height:740px"></div><button class="clipped-tail" aria-label="Clipped tail" style="display:block;box-sizing:border-box;width:390px;height:80px" onclick="this.dataset.clicked=1">Clipped tail</button><div style="height:400px"></div></div><section class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:54px;background:#111;z-index:2"><button class="dock-action" aria-label="Dock action" style="display:block;box-sizing:border-box;width:390px;height:54px">Dock</button></section>',
    );
    const tail = page.getByRole('button', {
      name: 'Clipped tail',
      exact: true,
    });
    const geometry = await tail.evaluate((button: GeometryElement) => {
      const pane = button.parentElement!;
      const dock = document.querySelector('.chat-dock')!;
      const targetRect = button.getBoundingClientRect();
      const paneRect = pane.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const centerX = targetRect.left + targetRect.width / 2;
      const centerY = targetRect.top + targetRect.height / 2;
      return {
        target: targetRect.toJSON(),
        pane: paneRect.toJSON(),
        dock: dockRect.toJSON(),
        viewportWidth: innerWidth,
        remaining: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
        centerOwned: button.contains(
          document.elementFromPoint(centerX, centerY),
        ),
        tailOwnedByDock: dock.contains(
          document.elementFromPoint(centerX, targetRect.bottom - 4),
        ),
      };
    });
    expect(geometry.pane.width).toBe(geometry.viewportWidth);
    expect(geometry.pane.bottom).toBe(geometry.dock.top);
    expect(geometry.target.top + geometry.target.height / 2).toBeLessThan(
      geometry.pane.bottom,
    );
    expect(geometry.target.bottom).toBeGreaterThan(geometry.dock.top);
    expect(geometry.centerOwned).toBe(true);
    expect(geometry.tailOwnedByDock).toBe(true);
    expect(geometry.remaining).toBeGreaterThan(0);
    const audit = await auditGalleryScreen(page, 'clipped-scrollport-tail');
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, 200);
    await expect
      .poll(() =>
        tail.evaluate((button: GeometryElement) => {
          const targetRect = button.getBoundingClientRect();
          const paneRect = button.parentElement!.getBoundingClientRect();
          return (
            targetRect.top >= paneRect.top &&
            targetRect.bottom <= paneRect.bottom
          );
        }),
      )
      .toBe(true);
    await tail.click();
    expect(await tail.getAttribute('data-clicked')).toBe('1');
    expect(
      audit.findings.filter((finding) =>
        finding.identity.startsWith('hit-target:'),
      ),
    ).toEqual([]);
  });

  it('keeps a painted overlap inside a scaled scrolling clip', async () => {
    await render(
      '<div id="scaled-pane" style="position:absolute;left:0;top:0;width:195px;height:422px;overflow:auto;transform-origin:0 0;transform:scale(2);background:white"><div style="height:300px"></div><button class="scaled-control" aria-label="Scaled control" style="display:block;box-sizing:border-box;width:100%;height:44px">Scaled control</button><div style="height:400px"></div></div><section class="scaled-fixed-bar" style="position:fixed;left:0;top:620px;width:390px;height:44px;background:#333;z-index:2"><button class="scaled-bar-action" aria-label="Fixed bar action" style="display:block;box-sizing:border-box;width:390px;height:44px">Fixed bar action</button></section>',
    );
    const geometry = await page
      .getByRole('button', { name: 'Scaled control', exact: true })
      .evaluate((button: GeometryElement) => {
        const pane = button.parentElement!;
        const bar = document.querySelector('.scaled-fixed-bar')!;
        return {
          clip: pane.getBoundingClientRect().toJSON(),
          clientWidth: pane.clientWidth,
          clientHeight: pane.clientHeight,
          transform: getComputedStyle(pane).transform,
          target: button.getBoundingClientRect().toJSON(),
          bar: bar.getBoundingClientRect().toJSON(),
          pointOwnedByBar: bar.contains(document.elementFromPoint(100, 642)),
          targetPaintedAtPoint: document
            .elementsFromPoint(100, 642)
            .some((node) => node === button || button.contains(node)),
        };
      });
    expect(geometry.clientHeight).toBe(422);
    expect(geometry.clip.width).toBe(390);
    expect(geometry.clip.height).toBe(844);
    expect(geometry.target.top).toBe(600);
    expect(geometry.target.bottom).toBe(688);
    expect(geometry.bar.top).toBe(620);
    expect(geometry.bar.bottom).toBe(664);
    expect(geometry.clip.top).toBeLessThanOrEqual(geometry.bar.top);
    expect(geometry.clip.bottom).toBeGreaterThanOrEqual(geometry.bar.bottom);
    expect(geometry.pointOwnedByBar).toBe(true);
    expect(geometry.targetPaintedAtPoint).toBe(true);
    const audit = await auditGalleryScreen(page, 'scaled-scrollport-overlap');
    expect(
      audit.findings.filter((finding) =>
        finding.identity.startsWith('hit-target:overlap:'),
      ),
    ).toEqual([
      expect.objectContaining({
        identity:
          'hit-target:overlap:button.scaled-control[Scaled control] / button.scaled-bar-action[Fixed bar action]',
        detail: 'touch targets overlap',
        diagnostics: {
          version: 1,
          firstPainted: { left: 0, right: 390, top: 600, bottom: 688 },
          secondPainted: { left: 0, right: 390, top: 620, bottom: 664 },
          firstCentre: { x: 195, y: 644 },
          secondCentre: { x: 195, y: 642 },
          overlapWidth: 390,
          overlapHeight: 44,
          intersectionCentre: { x: 195, y: 642 },
          firstCentreHitPresent: true,
          secondCentreHitPresent: true,
          intersectionHitPresent: true,
          representativeOccurrence: 1,
          occurrences: 1,
        },
      }),
    ]);
  });

  it('keeps first-pair evidence through duplicate identities and the diagnostic cap', async () => {
    await render(
      Array.from({ length: 18 }, (_, index) => {
        const label =
          index < 2 ? 'Repeated' : `Pair ${String.fromCharCode(65 + index)}`;
        return `<button aria-label="${label} first" style="position:absolute;box-sizing:border-box;left:0;top:${index * 40}px;width:60px;height:30px">A</button><button aria-label="${label} second" style="position:absolute;box-sizing:border-box;left:40px;top:${index * 40}px;width:60px;height:30px">B</button>`;
      }).join('') +
        '<input aria-label="Unrelated" value="private-sentinel-value" style="position:absolute;left:200px;top:0;width:60px;height:30px">',
    );
    const audit = await auditGalleryScreen(page, 'bounded-overlap-evidence');
    const findings = audit.findings.filter((finding) =>
      finding.identity.startsWith('hit-target:overlap:'),
    );
    expect(findings).toHaveLength(17);
    const repeated = findings.find((finding) =>
      finding.identity.includes('[Repeated first]'),
    );
    expect(repeated).toMatchObject({
      detail: 'touch targets overlap (x2)',
      diagnostics: {
        firstPainted: { left: 0, right: 60, top: 0, bottom: 30 },
        secondPainted: { left: 40, right: 100, top: 0, bottom: 30 },
        intersectionCentre: { x: 50, y: 15 },
        overlapWidth: 20,
        overlapHeight: 30,
        representativeOccurrence: 1,
        occurrences: 2,
      },
    });
    expect(
      findings.find((finding) => finding.identity.includes('[Pair C first]')),
    ).toMatchObject({
      diagnostics: {
        firstPainted: { left: 0, right: 60, top: 80, bottom: 110 },
        secondPainted: { left: 40, right: 100, top: 80, bottom: 110 },
        intersectionCentre: { x: 50, y: 95 },
        occurrences: 1,
      },
    });
    expect(audit).toMatchObject({
      overlapDiagnostics: {
        admittedOverlapOccurrences: 18,
        diagnosticOccurrencesStored: 16,
        omittedInvalid: 0,
        omittedLimit: 2,
        representativesWithDiagnostics: 15,
        duplicateOccurrences: 1,
      },
    });
    const omitted = findings.filter((finding) =>
      /\[Pair [QR] first\]/.test(finding.identity),
    );
    expect(omitted).toHaveLength(2);
    for (const finding of omitted)
      expect(finding).not.toHaveProperty('diagnostics');
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain('private-sentinel-value');
    for (const finding of findings) {
      if ('diagnostics' in finding)
        expect(
          Buffer.byteLength(JSON.stringify(finding.diagnostics)),
        ).toBeLessThanOrEqual(2048);
    }
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(32768);
  });

  it('keeps a below-fold action reachable without overlapping the input beneath its scroller', async () => {
    expect(
      await overlaps(
        '<div style="height:60px;overflow:auto"><div style="height:80px"></div><button class="below-fold" aria-label="Setup" style="width:200px;height:44px" onclick="this.dataset.clicked=1">Setup</button></div><textarea class="draft-input" aria-label="Draft" style="display:block;width:200px;height:60px"></textarea>',
      ),
    ).toEqual([]);
    await page.getByRole('button', { name: 'Setup' }).click();
    expect(
      await page
        .getByRole('button', { name: 'Setup' })
        .getAttribute('data-clicked'),
    ).toBe('1');
  });

  it('does not judge controls inside a closed, clipping details', async () => {
    expect(
      await keys(
        '<details class="more" style="overflow:hidden"><summary style="display:block;width:120px;height:44px">More</summary><div style="height:40px"></div><button class="inner-action" aria-label="Inner" style="display:block;width:30px;height:30px">Inner</button></details>',
        'hit-target:',
      ),
    ).toEqual([]);
  });

  it('still judges controls in content-visibility: auto content below the fold', async () => {
    expect(
      await keys(
        '<div style="height:3000px"></div><div style="content-visibility:auto;contain-intrinsic-size:auto 100px"><button class="deferred-action" aria-label="Deferred" style="width:30px;height:30px">D</button></div>',
        'hit-target:small:',
      ),
    ).toEqual(['hit-target:small:button.deferred-action[Deferred]']);
  });

  it('reports content scrolled under a fixed header: scroll position is not credited', async () => {
    // Scrolling back up would separate them, but modelling scroll clearance
    // kept hiding real defects, so the audit stays conservative.
    expect(
      await overlaps(
        `${bar}<div style="height:130px"></div><button class="under-choice" aria-label="Choice" style="display:block;width:200px;height:44px;margin-top:10px">Choice</button><div style="height:2000px"></div><script>scrollTo(0, 100)</script>`,
      ),
    ).toEqual([
      'hit-target:overlap:button.bar-action[Menu] / button.under-choice[Choice]',
    ]);
  });

  it('clears content behind a modal sheet that covers its centre', async () => {
    expect(
      await overlaps(
        '<div role="dialog" aria-modal="true" style="position:fixed;left:0;top:0;width:300px;height:60px"><button class="sheet-action" aria-label="New chat" style="width:300px;height:60px">New chat</button></div><textarea class="page-input" aria-label="Page input" style="display:block;width:300px;height:60px"></textarea>',
      ),
    ).toEqual([]);
  });

  it('clears content whose lower edge runs under the expanded dock sheet', async () => {
    // The hosted renderer's home composer: the textarea's centre is visible
    // above the dock, its bottom edge sits behind the dock header's buttons.
    expect(
      await overlaps(
        '<div style="height:380px"></div><textarea class="composer" aria-label="What would you like done?" style="display:block;width:330px;height:120px;margin-left:30px"></textarea><section class="chat-dock" style="position:fixed;left:0;right:0;top:465px;bottom:0;background:#111"><button class="dock-new" aria-label="New chat" style="width:60px;height:50px;margin-left:300px">N</button></section>',
      ),
    ).toEqual([]);
  });

  // Accepted decision: a sheet clears content partly under it, including
  // the non-modal expanded chat dock; the visible part stays tappable.
  const content = (top: number) =>
    `<div style="height:${top}px"></div><button class="content-act" aria-label="Content act" style="display:block;width:390px;height:44px">C</button><div style="height:2000px"></div>`;

  it('A2h: clears content whose lower 20 of 44px run under the expanded dock', async () => {
    expect(
      await overlaps(
        `${content(441)}<section class="chat-dock" style="position:fixed;left:0;right:0;top:465px;bottom:0;z-index:5;background:#111"><button class="dock-new" aria-label="New chat" style="width:390px;height:50px">N</button></section>`,
      ),
    ).toEqual([]);
  });

  it('A1d: clears content under a showModal() dialog', async () => {
    expect(
      await overlaps(
        `${content(758)}<dialog id="d" style="position:fixed;margin:0;inset:800px 0 0 0;max-width:none;max-height:none;width:auto;height:auto;padding:0;border:0"><button class="sheet-close" aria-label="Sheet close" style="width:390px;height:44px">X</button></dialog><script>document.getElementById("d").showModal()</script>`,
      ),
    ).toEqual([]);
  });

  it('clears content behind the expanded chat dock sheet', async () => {
    expect(
      await overlaps(
        '<section class="chat-dock" style="position:fixed;left:0;top:0;width:300px;height:60px"><button class="dock-action" aria-label="New chat" style="width:300px;height:60px">New chat</button></section><textarea class="page-input" aria-label="Page input" style="display:block;width:300px;height:60px"></textarea>',
      ),
    ).toEqual([]);
  });

  // Must stay reported: each is a control a user cannot reach or press.
  const reported: Record<string, [string, string]> = {
    'a collapsed chat dock bar over the last control at max scroll': [
      '<div style="height:790px"></div><button class="tech-details" aria-label="Technical details" style="display:block;width:390px;height:44px">Technical details</button><section class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:44px"><button class="dock-bar" aria-label="Chat" style="width:390px;height:44px">Chat</button></section>',
      'hit-target:overlap:button.tech-details[Technical details] / button.dock-bar[Chat]',
    ],
    'F1: a fixed bottom bar button over a primary control, page cannot scroll':
      [
        '<div style="height:780px"></div><button class="primary-submit" aria-label="Submit order" style="display:block;width:390px;height:44px">Submit</button><div style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:60px">Bar</button></div>',
        'hit-target:overlap:button.primary-submit[Submit order] / button.bar-save[Bar save]',
      ],
    "F3: a fixed header over a scrolling page's first row": [
      '<div style="position:fixed;top:0;left:0;right:0;height:56px;z-index:2;background:#fff"><button class="hdr-menu" aria-label="Menu" style="width:390px;height:56px">M</button></div><button class="first-row" aria-label="First row" style="display:block;width:390px;height:44px;margin-top:30px">First</button><div style="height:2000px"></div>',
      'hit-target:overlap:button.hdr-menu[Menu] / button.first-row[First row]',
    ],
    'F4: a page that scrolls 8px with its last control 30px under a bar': [
      '<div style="height:776px"></div><button class="last-row" aria-label="Last row" style="display:block;width:390px;height:76px">Last</button><div style="position:fixed;left:0;right:0;bottom:0;height:30px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:30px">Bar</button></div>',
      'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
    ],
    "F5: a sticky header over a pane's first row at scrollTop 0": [
      '<div style="height:600px;overflow:auto"><div style="position:sticky;top:0;height:50px;z-index:2"><button class="sticky-filter" aria-label="Filter" style="width:390px;height:50px">F</button></div><button class="row-one" aria-label="Row one" style="display:block;width:390px;height:44px;margin-top:-30px;position:relative">Row</button><div style="height:2000px"></div></div>',
      'hit-target:overlap:button.sticky-filter[Filter] / button.row-one[Row one]',
    ],
    'F6: a control in a non-scrolling region under a fixed button': [
      '<div style="height:300px;overflow:hidden"><button class="pane-act" aria-label="Pane act" style="display:block;width:200px;height:44px;margin-top:20px">Act</button></div><div style="position:fixed;top:0;left:0;width:150px;height:50px;z-index:2"><button class="dock-new" aria-label="Dock new" style="width:150px;height:50px">N</button></div><div style="height:2000px"></div>',
      'hit-target:overlap:button.pane-act[Pane act] / button.dock-new[Dock new]',
    ],
    'F7: two pinned controls overlapping': [
      '<div style="position:fixed;top:0;left:0"><button class="fx-a" aria-label="Fx A" style="width:60px;height:60px">A</button></div><div style="position:fixed;top:20px;left:20px"><button class="fx-b" aria-label="Fx B" style="width:60px;height:60px">B</button></div>',
      'hit-target:overlap:button.fx-a[Fx A] / button.fx-b[Fx B]',
    ],
    'a pinned control whose centre a modal sheet covers': [
      '<div style="position:fixed;left:0;top:0"><button class="toolbar-action" aria-label="Toolbar" style="width:300px;height:60px">T</button></div><div role="dialog" aria-modal="true" style="position:fixed;left:0;top:0;width:300px;height:60px"><button class="sheet-action" aria-label="New chat" style="width:300px;height:60px">New chat</button></div>',
      'hit-target:overlap:button.toolbar-action[Toolbar] / button.sheet-action[New chat]',
    ],
    'B2: the last control at max page scroll under a 60px bottom bar': [
      '<div style="height:2000px"></div><button class="last-row" aria-label="Last row" style="display:block;width:390px;height:44px">Last</button><div style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:60px">Bar</button></div><script>scrollTo(0, 99999)</script>',
      'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
    ],
    'B2b: the same at max pane scroll': [
      '<div id="p" style="height:844px;overflow:auto"><div style="height:2000px"></div><button class="last-row" aria-label="Last row" style="display:block;width:390px;height:44px">Last</button></div><div style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:60px">Bar</button></div><script>document.getElementById("p").scrollTop=99999</script>',
      'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
    ],
    'B3: a column-reverse scroller at its natural bottom under a 60px bar': [
      '<div style="height:844px;overflow:auto;display:flex;flex-direction:column-reverse"><button class="last-row" aria-label="Last row" style="flex:none;display:block;width:390px;height:44px">Last</button><div style="flex:none;height:2000px"></div></div><div style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:60px">Bar</button></div>',
      'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
    ],
    'B3b: a column-reverse scroller under a 30px bar': [
      '<div style="height:844px;overflow:auto;display:flex;flex-direction:column-reverse"><button class="last-row" aria-label="Last row" style="flex:none;display:block;width:390px;height:44px">Last</button><div style="flex:none;height:2000px"></div></div><div style="position:fixed;left:0;right:0;bottom:0;height:30px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:30px">Bar</button></div>',
      'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
    ],
    'B4: a fixed control inside a scroller, under another fixed control': [
      '<div style="height:844px;overflow:auto"><div style="height:2000px"></div><div style="position:fixed;left:0;top:0"><button class="fx-a" aria-label="Fx A" style="width:60px;height:60px">A</button></div></div><div style="position:fixed;top:20px;left:20px"><button class="fx-b" aria-label="Fx B" style="width:60px;height:60px">B</button></div>',
      'hit-target:overlap:button.fx-a[Fx A] / button.fx-b[Fx B]',
    ],
    'B5: two sticky controls overlapping in one scroller': [
      '<div style="height:600px;overflow:auto"><div style="position:sticky;top:0;height:0;z-index:2"><button class="st-a" aria-label="St A" style="width:60px;height:60px">A</button></div><div style="position:sticky;top:20px;height:0;margin-left:20px;z-index:3"><button class="st-b" aria-label="St B" style="width:60px;height:60px">B</button></div><div style="height:2000px"></div></div>',
      'hit-target:overlap:button.st-a[St A] / button.st-b[St B]',
    ],
    "B6: a layer covering the scroller's whole visible area": [
      '<div style="height:744px"></div><div style="height:100px;overflow:auto"><button class="pane-row" aria-label="Pane row" style="display:block;width:390px;height:44px">R</button><div style="height:400px"></div></div><div style="position:fixed;left:0;right:0;bottom:0;height:100px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:100px">Bar</button></div>',
      'hit-target:overlap:button.pane-row[Pane row] / button.bar-save[Bar save]',
    ],
    'N5c: a clipped scroller taller than its clip, at max scroll, under a bar':
      [
        '<div style="height:844px;overflow:hidden"><div style="height:500px"></div><div id="i" style="height:1000px;overflow:auto"><div style="height:1000px"></div><button class="last-row" aria-label="Last row" style="display:block;width:390px;height:44px">Last</button><div style="height:666px"></div></div></div><div style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:2"><button class="bar-save" aria-label="Bar save" style="width:390px;height:60px">Bar</button></div><script>{const i=document.getElementById("i");i.scrollTop=99999;window.__dbg={st:i.scrollTop,max:i.scrollHeight-i.clientHeight}}</script>',
        'hit-target:overlap:button.last-row[Last row] / button.bar-save[Bar save]',
      ],
    'N7: an un-stuck sticky header over a row in the same scroller': [
      '<div style="height:600px;overflow:auto"><div style="height:300px"></div><div style="position:sticky;top:0;height:50px;z-index:2"><button class="sec-hdr" aria-label="Sec hdr" style="width:390px;height:50px">H</button></div><button class="row-x" aria-label="Row x" style="display:block;width:390px;height:44px;margin-top:-30px;position:relative">Row</button><div style="height:2000px"></div></div>',
      'hit-target:overlap:button.sec-hdr[Sec hdr] / button.row-x[Row x]',
    ],
    'B4m: a fixed control inside a mid-scrolled pane, under another fixed control':
      [
        '<div id="p" style="height:844px;overflow:auto"><div style="height:2000px"></div><div style="position:fixed;left:0;top:0"><button class="fx-a" aria-label="Fx A" style="width:60px;height:60px">A</button></div></div><div style="position:fixed;top:20px;left:20px"><button class="fx-b" aria-label="Fx B" style="width:60px;height:60px">B</button></div><script>document.getElementById("p").scrollTop=500</script>',
        'hit-target:overlap:button.fx-a[Fx A] / button.fx-b[Fx B]',
      ],
    'content whose lower edge runs under a fixed bar that is not a sheet': [
      '<div style="height:380px"></div><textarea class="composer" aria-label="What would you like done?" style="display:block;width:330px;height:120px;margin-left:30px"></textarea><section class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;top:465px;height:60px;background:#111"><button class="dock-new" aria-label="New chat" style="width:60px;height:50px;margin-left:300px">N</button></section>',
      'hit-target:overlap:textarea.composer[What would you like done?] / button.dock-new[New chat]',
    ],
    'A6: a collapsed dock covering the lower 20 of 44px': [
      '<div style="height:441px"></div><button class="content-act" aria-label="Content act" style="display:block;width:390px;height:44px">C</button><div style="height:2000px"></div><section class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;top:465px;height:60px;z-index:5;background:#111"><button class="dock-new" aria-label="New chat" style="width:390px;height:50px">N</button></section>',
      'hit-target:overlap:button.content-act[Content act] / button.dock-new[New chat]',
    ],
    'A1n: a non-modal dialog.show() over a 2px sliver': [
      '<div style="height:758px"></div><button class="content-act" aria-label="Content act" style="display:block;width:390px;height:44px">C</button><div style="height:2000px"></div><dialog id="d" style="position:fixed;margin:0;inset:800px 0 0 0;max-width:none;max-height:none;width:auto;height:auto;padding:0;border:0;z-index:5"><button class="sheet-close" aria-label="Sheet close" style="width:390px;height:44px">X</button></dialog><script>document.getElementById("d").show()</script>',
      'hit-target:overlap:button.content-act[Content act] / button.sheet-close[Sheet close]',
    ],
    'two overlapping content controls': [
      '<button class="first-action" aria-label="First" style="display:block;width:60px;height:60px">1</button><button class="second-action" aria-label="Second" style="display:block;width:60px;height:60px;margin-top:-20px;margin-left:20px;position:relative">2</button><div style="height:2000px"></div>',
      'hit-target:overlap:button.first-action[First] / button.second-action[Second]',
    ],
  };
  for (const [name, [body, key]] of Object.entries(reported))
    it(`still reports ${name}`, async () => {
      expect(await overlaps(body)).toEqual([key]);
    });

  it('measures a select like any other control', async () => {
    expect(
      await keys(
        '<label for="tone">Alert sound</label><select id="tone" name="tone" style="width:120px;height:38px"><option>Chime</option></select>',
        'hit-target:small:',
      ),
    ).toEqual(['hit-target:small:select[name=tone][Alert sound]']);
  });

  it('tells two inputs apart by their label alone', async () => {
    // Same tag, same type, no name: only the label differs.
    expect(
      await keys(
        '<label for="bill">Billing email</label><input id="bill" type="text" style="width:30px;height:20px"><label for="ship">Shipping email</label><input id="ship" type="text" style="width:30px;height:20px">',
        'hit-target:small:',
      ),
    ).toEqual([
      'hit-target:small:input[type=text][Billing email]',
      'hit-target:small:input[type=text][Shipping email]',
    ]);
  });

  it('tells unlabelled-looking form controls apart by type, name and label', async () => {
    expect(
      await keys(
        '<label for="email">Email</label><input id="email" type="email" name="email" style="width:30px;height:20px"><label>Phone <input type="tel" name="phone" style="width:30px;height:20px"></label>',
        'hit-target:small:',
      ),
    ).toEqual([
      'hit-target:small:input[type=email][name=email][Email]',
      'hit-target:small:input[type=tel][name=phone][Phone]',
    ]);
    // A select with nothing of its own is scoped by its classed ancestor.
    expect(
      await keys(
        '<div class="var-row"><select><option>a</option></select></div><div class="tier-row"><select><option>b</option></select></div>',
        'axe:select-name:',
      ),
    ).toEqual([
      'axe:select-name:div.tier-row select',
      'axe:select-name:div.var-row select',
    ]);
    // Two unnamed selects: each keyed by its own `name`, not one `select`.
    expect(
      await keys(
        '<select name="tier"><option>a</option></select><select name="region"><option>b</option></select>',
        'axe:select-name:',
      ),
    ).toEqual([
      'axe:select-name:select[name=region]',
      'axe:select-name:select[name=tier]',
    ]);
  });
});

it('flags small editable phone text even inside a full-height target', async () => {
  await render(`
    <style>input, textarea, select { font-size: 14px; min-height:44px; }</style>
    <input aria-label="Search" type="search">
    <textarea aria-label="Reply"></textarea>
    <select aria-label="Priority"><option>Normal</option></select>
    <input aria-label="Large" style="font-size:16px">
    <input aria-label="Read only" readonly>
    <input aria-label="Disabled" disabled>
    <input type="checkbox" aria-label="Enabled">
    <details><summary>Advanced</summary><input aria-label="Closed"></details>
  `);
  const phone = await auditGalleryScreen(page, 'phone');
  expect(phone.measured.smallFieldText).toEqual([
    { anchor: 'input[type=search][Search]', pixels: 14 },
    { anchor: 'textarea[Reply]', pixels: 14 },
    { anchor: 'select[Priority]', pixels: 14 },
  ]);
  const fieldFindings = (audit: typeof phone) =>
    audit.findings.filter(({ identity }) => identity.startsWith('field-text:'));
  expect(fieldFindings(phone)).toEqual(
    ['input[type=search][Search]', 'select[Priority]', 'textarea[Reply]'].map(
      (anchor) => ({
        identity: `field-text:small:${anchor}`,
        detail: '14px text, under the 16px phone minimum',
      }),
    ),
  );
  const viewport = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktop = await auditGalleryScreen(page, 'desktop');
    expect(desktop.measured.smallFieldText).toEqual([]);
    expect(fieldFindings(desktop)).toEqual([]);
  } finally {
    await page.setViewportSize(viewport);
  }
});
