import { readFileSync } from 'node:fs';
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
  parentElement: GeometryElement | null;
  clientWidth: number;
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
  id: string;
  tagName: string;
  focus(options?: { preventScroll?: boolean }): void;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): GeometryRect & { toJSON(): GeometryRect };
  contains(node: GeometryElement | null): boolean;
};

// These declarations describe only callbacks serialized into Chromium.
declare const document: {
  activeElement: GeometryElement | null;
  body: GeometryElement;
  getElementById(id: string): GeometryElement | null;
  querySelector(selector: string): GeometryElement | null;
  elementFromPoint(x: number, y: number): GeometryElement | null;
  elementsFromPoint(x: number, y: number): GeometryElement[];
};
declare const innerWidth: number;
declare const scrollY: number;
declare function scrollTo(x: number, y: number): void;
declare function getComputedStyle(element: GeometryElement): {
  transform: string;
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

  it('a control taller than its scroller, scrolled fully through it, is reachable at the size it shows', async () => {
    // Both ends of the scroll range leave the 60px button outside the 40px
    // box; part-way along it covers the box, so 40px of it can be pressed.
    await render(
      `<div id="scroll" style="height:40px;overflow:auto"><div style="height:100px"></div><button id="target" aria-label="Passing" style="display:block;width:60px;height:60px">Passing</button><div style="height:100px"></div></div>`,
    );
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual(['Passing 60x40']);
    expect(
      await page.evaluate(() => {
        const scroll = document.getElementById('scroll')!;
        scroll.scrollTop = 100;
        const target = document.querySelector('#target')!;
        const box = target.getBoundingClientRect();
        return (
          document.elementFromPoint(box.left + box.width / 2, box.top + 20) ===
          target
        );
      }),
    ).toBe(true);
  });

  it('a scroller clipped away entirely leaves its controls unreachable', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden"><div style="height:200px"></div><div style="height:100px;overflow:auto"><div style="height:400px"></div>${control('Case E')}</div></div>`,
      ),
    ).toEqual(['Case E']);
  });
});

describe('hit-target audit fixed controls', { timeout: 60_000 }, () => {
  // A `position: fixed` box is laid out against the viewport, so an ancestor's
  // overflow does not clip it unless that ancestor is its containing block.
  async function unreachable(body: string) {
    await render(body);
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    return audit.unreachable;
  }
  const fixedBar = (name: string) =>
    `<button aria-label="${name}" style="position:fixed;left:0;top:300px;width:60px;height:60px">${name}</button>`;

  it('a fixed control inside an overflow-hidden ancestor is reachable', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden">${fixedBar('Fixed free')}</div>`,
      ),
    ).toEqual([]);
    // Pressable, not only unreported: a press at its centre lands on it.
    expect(
      await page.evaluate(() => {
        const button = document.querySelector('button');
        const box = button!.getBoundingClientRect();
        return (
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === button
        );
      }),
    ).toBe(true);
  });

  it('the same control inside a transformed overflow-hidden ancestor is unreachable', async () => {
    expect(
      await unreachable(
        `<div style="height:100px;overflow:hidden;transform:translateZ(0)">${fixedBar('Fixed held')}</div>`,
      ),
    ).toEqual(['Fixed held']);
  });

  it.each([
    ['filter', 'filter:blur(0px)'],
    ['perspective', 'perspective:100px'],
    ['contain: paint', 'contain:paint'],
    ['will-change: transform', 'will-change:transform'],
  ])(
    '%s makes the ancestor the fixed control’s containing block',
    async (_name, rule) => {
      expect(
        await unreachable(
          `<div style="height:100px;overflow:hidden;${rule}">${fixedBar('Fixed held')}</div>`,
        ),
      ).toEqual(['Fixed held']);
    },
  );

  it('an ancestor between the control and the containing block is skipped too', async () => {
    // Only the outer transform holds the fixed bar; the clip between them does not.
    expect(
      await unreachable(
        `<div style="transform:translateZ(0)"><div style="height:100px;overflow:hidden">${fixedBar('Fixed inner')}</div></div>`,
      ),
    ).toEqual([]);
  });

  it('an absolutely positioned control is clipped as before', async () => {
    expect(
      await unreachable(
        `<div style="position:relative;height:100px;overflow:hidden"><div style="height:500px"></div><button aria-label="Absolute" style="position:absolute;top:300px;left:0;width:60px;height:60px">Absolute</button></div>`,
      ),
    ).toEqual(['Absolute']);
  });

  it('a control floated above an overflow: clip box is reachable inside its clip margin only', async () => {
    const floated = (margin: string) =>
      `<div style="height:200px"></div><div style="position:relative;height:100px;overflow:clip;${margin}"><button aria-label="Floated" style="position:absolute;bottom:100%;left:0;width:60px;height:44px;margin-bottom:8px">Floated</button></div>`;
    expect(await unreachable(floated('overflow-clip-margin:62px'))).toEqual([]);
    // Past the margin, and with none, the box clips it.
    expect(await unreachable(floated('overflow-clip-margin:4px'))).toEqual([
      'Floated',
    ]);
    expect(await unreachable(floated(''))).toEqual(['Floated']);
    // The margin belongs to `overflow: clip`; a hidden box ignores it.
    expect(
      await unreachable(floated('overflow:hidden;overflow-clip-margin:62px')),
    ).toEqual(['Floated']);
  });

  it('a control inside a fixed bar is still cut by the bar’s own clip', async () => {
    expect(
      await unreachable(
        `<div style="position:fixed;left:0;top:0;width:100px;height:40px;overflow:hidden"><div style="height:200px"></div>${control('Inside bar')}</div>`,
      ),
    ).toEqual(['Inside bar']);
  });
});

// These fixtures check the audit against Chromium's own hit testing: each one
// asserts what a press lands on, then what the audit says of the same page, so
// a rule cannot drift from the browser it models.
async function audited(body: string) {
  await render(body);
  return (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
}
/** Whether a press at a point of #target's box lands on it; default: its centre. */
async function pressesTarget(at?: { dx?: number; dy?: number }) {
  return page.evaluate((offset) => {
    const target = document.querySelector('#target');
    if (!target) return false;
    const box = target.getBoundingClientRect();
    const x = offset
      ? box.left + (offset.dx ?? box.width / 2)
      : box.left + box.width / 2;
    const y = offset
      ? box.top + (offset.dy ?? box.height / 2)
      : box.top + box.height / 2;
    return document.elementFromPoint(x, y) === target;
  }, at);
}

describe('hit-target audit fixed containing blocks', {
  timeout: 60_000,
}, () => {
  // Fixed at top:300px in a 100px overflow:hidden box. Where the box is the
  // fixed control's containing block it clips it away; where it is not, the
  // control sits in the viewport, clear of the box.
  const held = (rule: string) =>
    `<div style="height:100px;overflow:hidden;${rule}"><button id="target" aria-label="Held" style="position:fixed;left:0;top:300px;width:60px;height:60px">Held</button></div>`;

  it.each([
    ['transform', 'transform:translateZ(0)'],
    ['translate', 'translate:1px'],
    ['rotate', 'rotate:1deg'],
    ['scale', 'scale:1.1'],
    ['perspective', 'perspective:100px'],
    ['filter', 'filter:blur(0px)'],
    ['backdrop-filter', 'backdrop-filter:blur(1px)'],
    ['contain: paint', 'contain:paint'],
    ['contain: layout', 'contain:layout'],
    ['contain: strict', 'contain:strict'],
    ['contain: content', 'contain:content'],
    ['content-visibility: auto', 'content-visibility:auto'],
    ['will-change: transform', 'will-change:transform'],
    ['will-change: translate', 'will-change:translate'],
    ['will-change: rotate', 'will-change:rotate'],
    ['will-change: scale', 'will-change:scale'],
    ['will-change: perspective', 'will-change:perspective'],
    ['will-change: filter', 'will-change:filter'],
    ['will-change: backdrop-filter', 'will-change:backdrop-filter'],
    ['will-change: contain', 'will-change:contain'],
    ['a will-change list that names one', 'will-change:opacity, translate'],
    ['will-change: TrAnSlAtE (mixed case)', 'will-change:TrAnSlAtE'],
    [
      'will-change: OPACITY, FILTER (upper case)',
      'will-change:OPACITY, FILTER',
    ],
    [
      'will-change: backdrop-FILTER, opacity (mixed case)',
      'will-change:backdrop-FILTER, opacity',
    ],
  ])(
    '%s holds the fixed control: Chromium clips it and the audit reports it',
    async (_hint, rule) => {
      const audit = await audited(held(rule));
      expect(await pressesTarget()).toBe(false);
      expect(audit.unreachable).toEqual(['Held']);
    },
  );

  it.each([
    ['will-change: content-visibility', 'will-change:content-visibility'],
    [
      'a will-change list that names none',
      'will-change:opacity, scroll-position',
    ],
    [
      'will-change: CONTENT-VISIBILITY in a list',
      'will-change:opacity,  CONTENT-VISIBILITY ,  scroll-position',
    ],
    [
      'a will-change custom property named like one',
      'will-change:opacity, --translate, background-color',
    ],
    ['an unrelated name ending in one', 'will-change:opacity, CuStOm-filter'],
    ['container-type: inline-size', 'container-type:inline-size'],
    ['contain: size style', 'contain:size style'],
  ])(
    '%s does not: Chromium keeps the fixed control pressable and the audit clears it',
    async (_hint, rule) => {
      const audit = await audited(held(rule));
      expect(await pressesTarget()).toBe(true);
      expect(audit.unreachable).toEqual([]);
    },
  );

  it('a clip above the containing block still clips the fixed control', async () => {
    // The transformed box holds it; the 100px clip around that box cuts it too.
    const audit = await audited(
      `<div style="height:100px;overflow:hidden"><div style="height:400px;content-visibility:auto"><button id="target" aria-label="Held" style="position:fixed;left:0;top:300px;width:60px;height:60px">Held</button></div></div>`,
    );
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual(['Held']);
  });
});

describe('hit-target audit viewport-fixed controls', {
  timeout: 60_000,
}, () => {
  const fixedButton = (css: string, name = 'Off') =>
    `<button id="target" aria-label="${name}" style="position:fixed;display:block;box-sizing:border-box;width:60px;height:60px;${css}">${name}</button>`;

  it('a fixed control wholly below the viewport is unreachable, whatever clips it sits in', async () => {
    const audit = await audited(
      `<div style="height:100px;overflow:hidden">${fixedButton('left:8px;top:900px')}</div>`,
    );
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual(['Off']);
  });

  it('a control in a fixed bar wholly below the viewport is unreachable', async () => {
    const audit = await audited(
      `<div style="position:fixed;left:0;top:900px;width:100px;height:60px"><button id="target" aria-label="Off" style="display:block;width:60px;height:60px">Off</button></div>`,
    );
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual(['Off']);
  });

  it('a fixed control partly below the viewport is measured by its visible part', async () => {
    const audit = await audited(
      `<div style="height:100px;overflow:hidden">${fixedButton('left:8px;top:820px')}</div>`,
    );
    // 24px of 60px is on screen: pressable there, not at its centre.
    expect(await pressesTarget({ dy: 10 })).toBe(true);
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual(['Off 60x24']);
  });

  it('a control in a fixed bar partly past the right edge is measured by its visible part', async () => {
    const audit = await audited(
      `<div style="position:fixed;left:370px;top:300px;width:100px;height:60px"><button id="target" aria-label="Off" style="display:block;width:60px;height:60px">Off</button></div>`,
    );
    // 20px of 60px is on screen (viewport 390px): pressable there, not at its centre.
    expect(await pressesTarget({ dx: 10 })).toBe(true);
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual(['Off 20x60']);
  });

  // The shell's skip link: a 122x36 button parked off-canvas until focused
  // (`position: fixed; left: -9999px`, `:focus-visible` moves it to left: 8px).
  // Its box is under 44px, so any rule that measures it as a target instead of
  // recognising it as parked fails every mobile screen. `parkedAt` puts it
  // where each case hides it; `revealedAt` is where focus brings it, if it does.
  const skipLink = (
    position: string,
    parkedAt: string,
    wrapped: boolean,
    revealedAt = 'left:8px;top:8px',
  ) => {
    const link = `<style>.skip{position:${position};${parkedAt};padding:8px 14px;border:1px solid #888;font-size:14px}${revealedAt ? `.skip:focus-visible{${revealedAt}}` : ''}</style><button class="skip" id="target" aria-label="Skip to content">Skip to content</button>`;
    return wrapped
      ? `<div style="height:100px;overflow:hidden">${link}</div>`
      : link;
  };
  const hitTargetFindings = async () =>
    (await auditGalleryScreen(page, 'fixture')).findings
      .map((finding) => finding.identity)
      .filter((identity) => identity.startsWith('hit-target'));

  it.each(
    ['fixed', 'absolute'].flatMap((position) =>
      [
        'left:-9999px;top:8px',
        'left:8px;top:-9999px',
        'left:8px;top:-60px',
      ].flatMap((parkedAt) =>
        [false, true].map((wrapped) => [position, parkedAt, wrapped] as const),
      ),
    ),
  )(
    'a %s skip link parked at %s (inside a clip: %s) that focus reveals is not a target and is not a finding',
    async (position, parkedAt, wrapped) => {
      const audit = await audited(skipLink(position, parkedAt, wrapped));
      expect(await pressesTarget()).toBe(false);
      expect(audit.small).toEqual([]);
      expect(audit.overlaps).toEqual([]);
      expect(audit.unreachableTargets.every((t) => t.offCanvas)).toBe(true);
      expect(await hitTargetFindings()).toEqual([]);
      // Chromium agrees that a real Tab brings it on screen under a press.
      await page.keyboard.press('Tab');
      expect(await pressesTarget()).toBe(true);
    },
  );

  it('the same parked link with no focus style is unreachable: parking alone is not the pattern', async () => {
    for (const [position, parkedAt] of [
      ['fixed', 'left:-9999px;top:8px'],
      ['fixed', 'left:8px;top:-60px'],
      ['absolute', 'left:-9999px;top:8px'],
      ['absolute', 'left:8px;top:-60px'],
    ] as const) {
      const audit = await audited(skipLink(position, parkedAt, false, ''));
      await page.keyboard.press('Tab');
      expect(await pressesTarget()).toBe(false);
      expect(audit.unreachableTargets.map((t) => t.offCanvas)).toEqual([false]);
      expect(await hitTargetFindings()).toEqual([
        'hit-target:unreachable:button.skip[Skip to content]',
      ]);
    }
  });

  // An ordinary control in a fixed header parked off screen: pressing it needs
  // it on screen, and focus does not move it.
  const header = (parkedAt: string) =>
    `<div style="position:fixed;width:80px;height:60px;${parkedAt}"><button id="target" aria-label="Save" style="display:block;box-sizing:border-box;width:60px;height:60px">Save</button></div>`;

  it.each([
    ['above the viewport', 'top:-60px;left:8px'],
    ['left of the viewport', 'top:8px;left:-80px'],
    ['right of the viewport', 'top:8px;left:390px'],
    ['below the viewport', 'top:844px;left:8px'],
  ])(
    'a fixed header %s stays unreachable after focus, so its control is reported',
    async (_side, parkedAt) => {
      const audit = await audited(header(parkedAt));
      expect(audit.unreachableTargets).toEqual([
        expect.objectContaining({ name: 'Save', offCanvas: false }),
      ]);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.id)).toBe(
        'target',
      );
      expect(await pressesTarget()).toBe(false);
      expect(await hitTargetFindings()).toEqual([
        'hit-target:unreachable:button[Save]',
      ]);
    },
  );

  it('a fixed header above the viewport is reported after the document scrolled too', async () => {
    await render(
      `<div style="position:relative;height:1800px">${header('top:-60px;left:8px')}</div>`,
    );
    await page.evaluate(() => scrollTo(0, 500));
    expect(await hitTargetFindings()).toEqual([
      'hit-target:unreachable:button[Save]',
    ]);
  });

  it('a permanently clipped absolute control at positive document X is reported, scrolled right or back', async () => {
    const clipped =
      '<div style="position:relative;width:1200px;height:240px"><div style="position:absolute;left:120px;width:40px;overflow:hidden"><button id="target" aria-label="Save" style="display:block;box-sizing:border-box;width:60px;height:60px;position:absolute;left:70px;top:8px">Save</button></div></div>';
    await render(clipped);
    for (const x of [0, 500]) {
      await page.evaluate((left) => scrollTo(left, 0), x);
      expect(await pressesTarget()).toBe(false);
      expect(await hitTargetFindings()).toEqual([
        'hit-target:unreachable:button[Save]',
      ]);
    }
  });

  it('the focus probe leaves focus and scroll as they were', async () => {
    // A focused field, a scrolled page and a parked skip link: after the audit
    // the field is still focused and the page has not moved.
    await render(
      `${skipLink('fixed', 'left:-9999px;top:8px', false)}<div style="height:2000px"></div><input id="field" aria-label="Field" style="display:block;width:200px;height:44px">`,
    );
    await page.evaluate(() => {
      document.querySelector('#field')!.focus({ preventScroll: true });
      scrollTo(0, 700);
    });
    const state = () =>
      page.evaluate(() => [document.activeElement?.id, scrollY]);
    const before = await state();
    expect(before).toEqual(['field', 700]);
    await page.evaluate(HIT_TARGET_AUDIT);
    expect(await state()).toEqual(before);
  });

  it('the focus probe does not scroll the page or the clip around a hidden control', async () => {
    // Focusing a control inside an overflow box scrolls the box and the page to
    // it; the probe focuses without scrolling, so neither moves.
    await render(
      `<div style="height:2000px"></div><div id="clip" style="height:50px;overflow:hidden"><div style="height:200px"></div><button id="target" aria-label="Hidden" style="display:block;width:60px;height:60px">Hidden</button></div>`,
    );
    await page.evaluate(() => scrollTo(0, 300));
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(audit.unreachable).toEqual(['Hidden']);
    expect(
      await page.evaluate(() => [
        scrollY,
        document.querySelector('#clip')!.scrollTop,
      ]),
    ).toEqual([300, 0]);
  });

  it('a revealed skip link that something else covers is not pressable, so it is reported', async () => {
    await render(
      `${skipLink('fixed', 'left:-9999px;top:8px', false)}<div style="position:fixed;inset:0;z-index:5"></div>`,
    );
    expect(await hitTargetFindings()).toEqual([
      'hit-target:unreachable:button.skip[Skip to content]',
    ]);
    await page.keyboard.press('Tab');
    expect(await pressesTarget()).toBe(false);
  });

  it('a revealed skip link that focus leaves half off screen is reported', async () => {
    await render(
      skipLink('fixed', 'left:-9999px;top:8px', false, 'left:-100px'),
    );
    expect(await hitTargetFindings()).toEqual([
      'hit-target:unreachable:button.skip[Skip to content]',
    ]);
    await page.keyboard.press('Tab');
    expect(await pressesTarget()).toBe(false);
  });

  it('a skip link may be a link, but a parked field that focus reveals is not the pattern', async () => {
    const parked = (tag: string) =>
      `<style>.skip{position:fixed;left:-9999px;top:8px;width:122px;height:36px}.skip:focus-visible{left:8px}</style>${tag === 'a' ? '<a class="skip" id="target" href="#main">Skip to content</a>' : '<input class="skip" id="target" aria-label="Skip to content">'}`;
    await render(parked('a'));
    expect(await hitTargetFindings()).toEqual([]);
    await page.keyboard.press('Tab');
    expect(await pressesTarget()).toBe(true);
    await render(parked('input'));
    expect(await hitTargetFindings()).toEqual([
      'hit-target:unreachable:input.skip[Skip to content]',
    ]);
    await page.keyboard.press('Tab');
    expect(await pressesTarget()).toBe(true);
  });

  it('the focus probe leaves nothing focused, and the next Tab still starts at the page', async () => {
    await render(
      `${skipLink('fixed', 'left:-9999px;top:8px', false)}<button id="first" style="display:block;width:60px;height:60px">First</button>`,
    );
    await page.evaluate(HIT_TARGET_AUDIT);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      'BODY',
    );
    expect(
      await page.evaluate(() => document.body.hasAttribute('tabindex')),
    ).toBe(false);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe(
      'target',
    );
  });

  it('a fixed skip link focused into view is a target again, and is measured', async () => {
    const audit = await audited(
      `<button id="target" aria-label="Skip to content" style="position:fixed;left:8px;top:8px;padding:8px 14px;border:1px solid #888;font-size:14px">Skip to content</button>`,
    );
    expect(await pressesTarget()).toBe(true);
    expect(audit.small.map((s) => s.split(' ')[0])).toEqual(['Skip']);
  });

  it('a control parked wholly below the viewport is still reported, not treated as parked', async () => {
    const audit = await audited(
      skipLink('fixed', 'left:8px;top:9999px', false, ''),
    );
    expect(audit.unreachableTargets.map((t) => t.offCanvas)).toEqual([false]);
  });

  it('a fixed control clear of the viewport edges is not bounded', async () => {
    const audit = await audited(
      `<div style="height:100px;overflow:hidden">${fixedButton('left:8px;top:300px', 'In')}</div>`,
    );
    expect(await pressesTarget()).toBe(true);
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual([]);
  });

  // A 600px fixed sheet at `top`, holding a 1000px spacer and a 60px button: the
  // scroller stops at scrollTop 460, so the button's last position is 940..1000.
  // It is on screen there only when the sheet starts high enough. `own` makes
  // the sheet the scroller; otherwise an inner box scrolls inside it.
  const sheet = (top: number, own: boolean) => {
    const content = `<div style="height:1000px"></div><button id="target" aria-label="Scrolled" style="display:block;width:60px;height:60px">Scrolled</button>`;
    return `<div id="sheet" style="position:fixed;left:0;top:${top}px;width:300px;height:600px;${own ? 'overflow:auto' : ''}">${own ? content : `<div id="scroll" style="height:100%;overflow:auto">${content}</div>`}</div>`;
  };
  // What Chromium makes of the sheet at its furthest scroll.
  const pressableAtMaxScroll = (own: boolean) =>
    page.evaluate(
      (id) => {
        const scroller = document.getElementById(id)!;
        scroller.scrollTop = scroller.scrollHeight;
        const target = document.querySelector('#target')!;
        const box = target.getBoundingClientRect();
        return (
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === target
        );
      },
      own ? 'sheet' : 'scroll',
    );

  it.each([
    ['an inner scroller', false],
    ['the sheet itself', true],
  ])(
    'a control %s can scroll to within a fixed sheet that starts high enough is reachable',
    async (_scroller, own) => {
      const audit = await audited(sheet(200, own));
      expect(await pressableAtMaxScroll(own)).toBe(true);
      expect(audit.unreachable).toEqual([]);
      expect(audit.small).toEqual([]);
    },
  );

  it('a control a column-reverse scroller scrolls up to is reachable: its range runs the other way', async () => {
    // The button is last in the visual column, above the spacer; scrollTop
    // runs from 0 to -460, and the button is on screen only at the end.
    const audit = await audited(
      `<div id="sheet" style="position:fixed;left:0;top:200px;width:300px;height:600px;overflow:auto;display:flex;flex-direction:column-reverse"><div style="height:1000px;flex:none"></div><button id="target" aria-label="Scrolled" style="display:block;flex:none;width:60px;height:60px">Scrolled</button></div>`,
    );
    expect(await pressesTarget()).toBe(false);
    expect(
      await page.evaluate(() => {
        const sheet = document.getElementById('sheet')!;
        sheet.scrollTop = -sheet.scrollHeight;
        const target = document.querySelector('#target')!;
        const box = target.getBoundingClientRect();
        return (
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === target
        );
      }),
    ).toBe(true);
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual([]);
  });

  it.each([
    ['an inner scroller', false],
    ['the sheet itself', true],
  ])(
    'a control %s cannot scroll to on screen, in a fixed sheet that starts too low, is unreachable',
    async (_scroller, own) => {
      // The sheet shows 444px of its 600, but the scroll limit never lifts the
      // button into them: at the limit it sits at 940..1000, below the 844px
      // viewport, and it started at 1400..1460.
      const audit = await audited(sheet(400, own));
      expect(await pressableAtMaxScroll(own)).toBe(false);
      expect(audit.unreachable).toEqual(['Scrolled']);
      expect(await hitTargetFindings()).toEqual([
        'hit-target:unreachable:button[Scrolled]',
      ]);
    },
  );

  it.each([
    ['an inner scroller', false],
    ['the sheet itself', true],
  ])(
    'a scroller (%s) in a fixed sheet wholly below the viewport leaves its control unreachable',
    async (_scroller, own) => {
      const audit = await audited(sheet(900, own));
      expect(await pressableAtMaxScroll(own)).toBe(false);
      expect(audit.unreachable).toEqual(['Scrolled']);
    },
  );

  it('a control in normal flow below the viewport is reachable by scrolling', async () => {
    const audit = await audited(
      `<div style="height:2000px"></div><button id="target" aria-label="Flow" style="display:block;width:60px;height:60px">Flow</button>`,
    );
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual([]);
  });

  it('a fixed control held by a tall containing block is not bounded by the viewport', async () => {
    // Its containing block is the transformed box, which scrolls with the page.
    const audit = await audited(
      `<div style="height:1500px;transform:translateZ(0)">${fixedButton('left:8px;top:900px')}</div>`,
    );
    expect(audit.unreachable).toEqual([]);
    expect(audit.small).toEqual([]);
  });
});

describe('hit-target audit overflow clip edges', { timeout: 60_000 }, () => {
  // A 120px box at (100,200) whose absolutely positioned button hangs 52px
  // above (or left of) its padding edge, leaving 8px of the button inside.
  const hung = (css: string, edge: 'top' | 'left' = 'top', by = -52) =>
    `<div id="clip" style="position:absolute;left:100px;top:200px;width:120px;height:120px;${css}"><button id="target" aria-label="Target" style="position:absolute;display:block;box-sizing:border-box;width:60px;height:60px;${edge === 'top' ? `left:10px;top:${by}px` : `top:10px;left:${by}px`}">Target</button></div>`;

  it('a two-axis clip reaches out to its margin: the 62px margin exposes the whole control', async () => {
    const audit = await audited(
      hung('overflow:clip;overflow-clip-margin:62px'),
    );
    expect(await pressesTarget()).toBe(true);
    expect(audit.small).toEqual([]);
    expect(audit.unreachable).toEqual([]);
  });

  it.each([
    [
      'y clip, x visible',
      'overflow-x:visible;overflow-y:clip',
      'top',
      'Target 60x8',
    ],
    ['y clip, x auto', 'overflow-x:auto;overflow-y:clip', 'top', 'Target 60x8'],
    [
      'x clip, y visible',
      'overflow-x:clip;overflow-y:visible',
      'left',
      'Target 8x60',
    ],
    [
      'x clip, y auto',
      'overflow-x:clip;overflow-y:auto',
      'left',
      'Target 8x60',
    ],
  ] as const)(
    'a one-axis clip (%s) ignores its margin: Chromium clips at the edge and the audit measures the sliver',
    async (_name, overflow, edge, small) => {
      const audit = await audited(
        hung(`${overflow};overflow-clip-margin:62px`, edge),
      );
      expect(await pressesTarget()).toBe(false);
      expect(
        await pressesTarget(edge === 'top' ? { dy: 56 } : { dx: 56 }),
      ).toBe(true);
      expect(audit.small).toEqual([small]);
    },
  );

  it.each([
    [
      'the default (padding) box',
      'border:30px solid;overflow:clip;overflow-clip-margin:20px',
      'Target 60x28',
    ],
    [
      'an explicit padding-box',
      'border:30px solid;overflow:clip;overflow-clip-margin:padding-box 20px',
      'Target 60x28',
    ],
    [
      'content-box past padding',
      'padding:40px;overflow:clip;overflow-clip-margin:content-box 45px',
      'Target 60x13',
    ],
  ])(
    'a two-axis clip measures its margin from %s, so the hidden area is not credited',
    async (_name, css, small) => {
      const audit = await audited(hung(css));
      // Chromium hides the button's centre; only the strip at its edge is live.
      expect(await pressesTarget()).toBe(false);
      expect(audit.small).toEqual([small]);
    },
  );

  it('a two-axis clip measures from its border box when asked to, and credits what that exposes', async () => {
    const audit = await audited(
      hung(
        'border:30px solid;overflow:clip;overflow-clip-margin:border-box 20px',
        'top',
        -48,
      ),
    );
    expect(await pressesTarget()).toBe(true);
    expect(audit.small).toEqual([]);
  });

  it('a margin that exposes none of the control leaves it unreachable', async () => {
    const audit = await audited(
      hung('overflow:clip;overflow-clip-margin:44px', 'top', -106),
    );
    expect(await pressesTarget()).toBe(false);
    expect(audit.unreachable).toEqual(['Target']);
  });
});

describe('gallery finding identities', { timeout: 60_000 }, () => {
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
    expect(
      audit.findings.some(
        (finding) =>
          finding.identity.startsWith('hit-target:occluded-by-dock:') &&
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

  it('does not treat a small glimpse of a below-fold scrolling card as dock occlusion', async () => {
    await render(
      `<div style="position:fixed;left:10px;width:200px;top:0;bottom:55px;overflow:auto"><div style="height:900px"></div><button aria-label="Below fold" style="width:100px;height:60px;position:absolute;top:780px" onclick="this.dataset.clicked=1">Below fold</button></div><div class="chat-dock is-collapsed" style="position:fixed;left:0;right:0;bottom:0;height:55px;background:#333"></div>`,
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
  });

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

  const overlaps = (body: string) => keys(body, 'hit-target:overlap:');
  const bar =
    '<div style="position:fixed;top:0;left:0;right:0;height:50px;background:#fff;z-index:2"><button class="bar-action" aria-label="Menu" style="width:44px;height:44px">M</button></div>';

  it('does not overlap a clipped scrollport tail with a dock outside its painted area', async () => {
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
        finding.identity.startsWith('hit-target:overlap:'),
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

describe('settings notification controls on a phone', {
  timeout: 60_000,
}, () => {
  // The real stylesheet, so the shared narrow-width floor and the component
  // rule meet exactly as they do in the app. In the gallery most of these
  // sit in a closed disclosure and are not measured; here every one is.
  const css = readFileSync('src-ui/src/views/SettingsView.css', 'utf8');

  it('gives every notification select and time input a 44px target at 390px', async () => {
    const row = (label: string, control: string) =>
      `<label class="settings__notification-sound"><span>${label}</span>${control}</label>`;
    const select = '<select><option>Default</option></select>';
    await page.setContent(
      `<!doctype html><html lang="en"><head><style>${css}</style></head><body><div class="settings"><fieldset class="settings__notification-sounds"><div class="settings__notification-sounds-grid">${[
        'Agent notifications',
        'Station local UI: interrupt for',
        'Approval requests sound',
        'Completed turns sound',
        'Failed turns sound',
        'Job failures sound',
        'Missed jobs sound',
        'Pairing requests sound',
        'Scheduler health sound',
        'Stopped turns sound',
      ]
        .map((label) => row(label, select))
        .join(
          '',
        )}${row('Quiet hours start', '<input type="time">')}</div></fieldset></div></body></html>`,
    );
    const controls = page.locator(
      '.settings__notification-sound > :is(select, input[type="time"])',
    );
    const heights: number[] = [];
    for (let i = 0; i < (await controls.count()); i += 1)
      heights.push((await controls.nth(i).boundingBox())?.height ?? 0);
    expect(heights).toHaveLength(11);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(43.99);
  });
});
