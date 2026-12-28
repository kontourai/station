import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The bottom dock's top edge and the workspace picture, measured in Chromium
 * against the real cascade.
 *
 * The shell is a stand-in with the shell's own markup and class names:
 * `App.tsx`'s `.app__main` outlet, and the inline `visibility: hidden`, `inert`
 * and `aria-hidden` it puts on the page under a full-screen phone dock;
 * `DockShell`'s root, classes and inline height; the phone header's rows. The
 * real shell needs the whole provider stack, so a change to how `App.tsx`
 * hides the page, or to `DockShell`'s class names, is not seen here.
 *
 * What is real: every stylesheet, `ChatDockResizeHandle`, the `LandscapeSlot`
 * pair as `main.tsx` and `ChatDock` mount it (the page's one inside the
 * `display: contents` wrapper `OfflineReadingBoundary` renders), the
 * custom-appearance controller that turns the picture on, and the clearance
 * writer that publishes `--dock-slot-size`. A reply is the row `MessageBubble`
 * renders (`.message-row` with the appearance hook), holding plain text. The
 * composer is `ChatInputArea`'s frame and capsule by class and hook only.
 */
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@/components/chat/chat.css';
import '@/components/control-surfaces.css';
import '@/components/chat-dock/ChatDockHeader.css';
import '@/components/chat-dock/ChatDockInboxPanel.css';
import '@/components/chat-dock/DockShell.css';
import '@/components/chat-dock/SessionContextCard.css';
import '@/components/inbox-row/InboxRow.css';
import '@/components/chat-dock/ChatListBar.css';
import '@/components/page-frame/page-frame.css';
import '@/views/HomeView.css';
import { ChatDockResizeHandle } from '@/components/chat-dock/ChatDockResizeHandle';
import { LandscapeSlot } from '@/components/CustomAppearanceBridge';
import { deriveDockSlotGeometry } from '@/hooks/dock-slot-geometry';
import { setActiveCustomAppearance } from '@/lib/custom-appearance/controller';
import { reportRegionClearance } from '@/regions/region-clearance';

// MOBILE_MEDIA_QUERY: a narrow window, or a short one under a finger.
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=';
const phone = window.matchMedia('(max-width: 768px), (max-height: 540px) and (pointer: coarse)').matches;

// PageFrame's own boxes, as Settings has them: the route stands inside.
function Frame({ on, children }) {
  return on ? (
    <div className="page-frame page-frame--flow">
      <div className="page-frame__body" data-testid="frame-body">{children}</div>
    </div>
  ) : children;
}

function Shell() {
  const [dock, setDock] = React.useState({
    state: 'collapsed', dragging: false, height: 380, live: null,
    composer: 76, scene: 'coast', strength: 0.65, palette: {}, region: 'bottom',
    draft: false, columns: false, framed: false,
  });
  // scene: 'none' is the plain workspace, 'photo' a picture of the person's own.
  const visual = dock.scene === 'photo'
    ? { background: { dataUrl: PHOTO, size: 'cover', position: 'center', dim: 0.4 } }
    : { landscape: dock.strength, scene: dock.scene === 'valley' ? undefined : dock.scene };
  window.setDock = (next) => setDock((current) => ({ ...current, ...next }));
  window.scenePicture = dock.scene !== 'none' && dock.scene !== 'photo';
  const collapsed = dock.state === 'collapsed';
  const maximized = dock.state === 'maximized';
  const side = dock.region !== 'bottom';
  // App.tsx: the page under a full-screen phone dock.
  const covered = phone && maximized
    ? { style: { visibility: 'hidden' }, inert: true, 'aria-hidden': true }
    : {};
  React.useLayoutEffect(() => {
    setActiveCustomAppearance(dock.scene === 'none' ? null : {
      version: 1, name: 'Picture', palette: dock.palette, css: '', visual,
    });
  }, [dock.scene, dock.strength, dock.palette]);
  React.useLayoutEffect(() => {
    reportRegionClearance(dock.region, deriveDockSlotGeometry({
      placement: dock.region, isOpen: !collapsed, height: dock.height, width: 400, liveDragHeight: dock.live,
      closedSize: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-closed-size')),
    }));
    return () => reportRegionClearance(dock.region, null);
  });
  return (
    <div style={{ display: 'contents' }}>
      <LandscapeSlot />
      <div className="app app--with-sidebar">
        <div className={'app__main' + (phone && maximized ? ' app__main--mobile-dock-fullscreen' : '')}>
          <header className="app-toolbar" data-testid="toolbar"><span>Station</span></header>
          <main className="main-content" id="station-main" data-testid="page" {...covered}>
            <div className="content-view" data-testid="scroller">
              <Frame on={dock.framed}>
              <div className="route-transition" data-testid="route">
              <section className="home-view" data-testid="content">
                <h1>Recent work</h1>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {Array.from({ length: 14 }, (_, index) => (
                    <li key={index} data-testid={'row-' + (index + 1)} style={{ padding: '16px 0', borderTop: '1px solid var(--k-line)' }}>
                      <button type="button" className="button">Automation {index + 1}</button>
                      {index > 3 && (
                        <div className="inbox-row inbox-row--card inbox-row--touch">
                          <span className="inbox-row__open">
                            <strong className="inbox-row__title"><span className="inbox-row__title-text" data-page-ink="title">Review the rollout checklist and say what is not ready</span></strong>
                            <span className="inbox-row__project-line"><span className="inbox-row__project" data-page-ink="project">Release planning</span></span>
                            <span className="inbox-row__status-column">
                              <span className="inbox-row__status"><span className="inbox-row__word" data-page-ink="status">To do</span></span>
                              <span className="inbox-row__time" data-page-ink="time">12m ago</span>
                            </span>
                          </span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
              </div>
              </Frame>
            </div>
          </main>
          <div className="detail-footer-slot" data-testid="footer-slot" {...covered} />
          <section id="chat-dock" data-testid="dock" data-region={dock.region} aria-label="Dock"
            className={['chat-dock', collapsed ? 'is-collapsed' : '', maximized ? 'is-maximized' : '', dock.dragging ? 'is-dragging' : '', 'chat-dock--' + dock.region].join(' ')}
            style={{
              '--chat-visual-viewport-height': window.innerHeight + 'px',
              '--chat-visual-viewport-top': '0px',
              '--chat-visual-viewport-bottom': '0px',
              ...(side ? { width: maximized ? '100%' : undefined } : {
                height: dock.live !== null ? dock.live + 'px'
                  : collapsed ? 'calc(var(--chat-dock-header-height) + var(--safe-bottom, 0px))'
                  : maximized ? 'calc(var(--chat-visual-viewport-height) - var(--app-toolbar-total-height) - var(--coding-mobile-panel-nav-height, 0px))'
                  : dock.height + 'px',
              }),
            }}>
            {!side && (
              <ChatDockResizeHandle mode={phone ? 'mobile-snap' : 'desktop-free'}
                snap={collapsed ? 'collapsed' : maximized ? 'full' : 'half'} currentHeight={dock.height}
                toolbarHeight={52} collapsedHeight={53} onSnap={() => {}} onCommitHeight={() => {}}
                onLiveHeight={() => {}} onDragStateChange={() => {}} />
            )}
            <div className="chat-dock__header chat-dock__mobile-header" data-dock-drag-surface="" data-testid="header">
              <div className="chat-dock__mobile-leading">
                <button type="button" className="app-toolbar__icon-btn chat-dock__mobile-header-icon" data-testid="back" aria-label="Chats">‹</button>
              </div>
              <div className="chat-dock__mobile-identity" data-dock-drag-passthrough="">
                <span className="chat-dock__mobile-identity-lines" data-testid="identity">
                  <span className="chat-dock__mobile-title chat-dock__mobile-title-text" data-testid="title">Can you help me clean up my station chat inbox</span>
                  <span className="chat-dock__mobile-eyebrow">OpenCode · zai-coding-plan/GLM-5.4</span>
                </span>
              </div>
              <div className="chat-dock__mobile-actions">
                <button type="button" className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-overflow-trigger" aria-label="Chat actions">⋯</button>
                <button type="button" className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-extent" aria-label="Full screen chat">⛶</button>
              </div>
              {dock.columns && (
                <>
                  <div className="chat-dock__active-identity-text">
                    <span className="chat-dock__active-identity-title" data-ink="header title">Review the rollout checklist</span>
                    <span className="chat-dock__active-identity-context">
                      <strong className="chat-dock__active-identity-agent" data-ink="header agent">Station Assistant</strong>
                    </span>
                  </div>
                  <div className="chat-dock__header-actions">
                    <button type="button" className="chat-dock__icon-btn chat-dock__settings-btn" data-ink="header icon" data-ink-ratio="3" aria-label="Chat settings">⚙</button>
                    <span className="chat-dock__more"><button type="button" className="chat-dock__more-btn" data-ink="header more" data-ink-ratio="3" aria-label="More dock actions">⋯</button></span>
                  </div>
                </>
              )}
            </div>
            <div className="chat-dock__workspace" data-testid="workspace" hidden={collapsed}>
              {dock.draft && (
                <div className="new-chat-modal" style={{ flex: 1, display: 'grid', placeItems: 'center' }}>
                  <h2>What would you like to do?</h2>
                </div>
              )}
              {dock.columns && (
                <aside className="chat-dock-inbox" data-testid="list" style={{ flex: 'none', width: 300 }}>
                  <div className="chat-dock-inbox__scroll">
                    <p className="chat-list-note" data-ink="list note">Older chats are searched by name only.</p>
                    <section className="chat-dock-inbox__group">
                      <div className="chat-dock-inbox__section-header">
                        <span className="work-group-label" data-ink="list section">Idle</span>
                      </div>
                      {Array.from({ length: 10 }, (_, index) => (
                        <div key={index} className="chat-dock-inbox__row inbox-row inbox-row--card">
                          <button type="button" className="chat-dock-inbox__item inbox-row__open">
                            <strong className="chat-dock-inbox__title inbox-row__title">
                              <span className="inbox-row__title-text" data-ink="list title">Automation: main qualification red</span>
                            </strong>
                            <span className="inbox-row__project-line">
                              <span className="inbox-row__project" data-ink="list project">Release planning</span>
                            </span>
                            <span className="inbox-row__status-column">
                              <span className="inbox-row__status"><span className="inbox-row__word" data-ink="list status">To do</span></span>
                              <span className="inbox-row__time" data-ink="list time">17m ago</span>
                            </span>
                          </button>
                        </div>
                      ))}
                    </section>
                  </div>
                </aside>
              )}
              <div className="chat-dock__conversation-surface" hidden={dock.draft} style={dock.draft ? { display: 'none' } : undefined}>
                <div className="chat-dock__content-area">
                  <div className="chat-dock__body">
                    <div className="chat-messages" data-surface="transcript" style={{ flex: 1, padding: 16 }}>
                      {Array.from({ length: 12 }, (_, index) => (
                        <div key={index} className="message-row" data-surface="message" data-message-role="assistant">
                          <p data-testid="reply" style={{ margin: 0 }}>Reply {index + 1}. The answer runs the full width of the column, so that some line of it stands over the brightest part of the picture wherever the picture puts it.</p>
                        </div>
                      ))}
                    </div>
                    <div className="chat-input" data-surface="composer" data-testid="composer"
                      style={{ flex: 'none', height: dock.composer, padding: 16, background: 'var(--k-panel)', borderTop: '1px solid var(--k-line)' }}>
                      <div className="chat-input__capsule" data-testid="capsule" style={{ padding: 12 }}>Type a message…</div>
                    </div>
                  </div>
                </div>
              </div>
              {dock.columns && (
                <aside className="session-context-card" data-testid="details" style={{ flex: 'none', width: 280 }}>
                  <h2 className="session-context-card__title" data-ink="details heading">This chat</h2>
                  <ul className="session-context-card__rows">
                    {Array.from({ length: 3 }, (_, index) => (
                      <li key={index} className="session-context-card__row">
                        <div className="session-context-card__static">
                          <span className="session-context-card__label" data-ink="details label">Workspace</span>
                          <span className="session-context-card__value">
                            <span className="session-context-card__primary" data-ink="details value">Chat workspace</span>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="session-context-card__link" data-ink="details link">Chat inventory</button>
                </aside>
              )}
              {!collapsed && <LandscapeSlot />}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
window.mount = () => createRoot(document.getElementById('root')).render(<Shell />);
`;

const artifacts = resolve('.surface/phone-chat-polish/dock-chrome');
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];

type FixtureWindow = typeof window & {
  mount(): void;
  setDock(next: Record<string, unknown>): void;
  scenePicture: boolean;
};

async function open(
  width: number,
  height: number,
  theme: Theme,
  phone = width < 769 || height <= 540,
) {
  const result = await scrollBrowserFixture(fixture, [], {
    viewport: { width, height },
    ...(phone ? { hasTouch: true, isMobile: true } : {}),
  });
  mkdirSync(artifacts, { recursive: true });
  // The entry sheet first, then the owners' own sheets, as the app loads them.
  await result.page.addStyleTag({
    content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  await result.page.evaluate((mode) => {
    const [owners] = document.querySelectorAll('style');
    document.head.append(owners);
    document.documentElement.dataset.theme = mode;
    (window as FixtureWindow).mount();
  }, theme);
  const notMounted = (problem: unknown) => {
    throw new Error(
      `fixture did not mount: ${result.errors.join('; ') || problem}`,
    );
  };
  await result.page
    .getByTestId('dock')
    .waitFor({ timeout: 10_000 })
    .catch(notMounted);
  await result.page
    .locator('.workspace-landscape .station-landscape')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(notMounted);
  return result;
}

/** Apply a dock state and wait until its height transition has finished. */
async function setDock(page: Page, next: Record<string, unknown>) {
  await page.evaluate(async (value) => {
    (window as FixtureWindow).setDock(value);
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    await frame();
    await frame();
    await Promise.all(
      document.getAnimations().map((animation) => animation.finished),
    );
    await frame();
  }, next);
  // A scene mounts two lazy pictures: the page's, and the open dock's. The
  // wait used to succeed while neither had mounted yet, so a sample of the
  // page's picture could land on the bare page colour instead.
  await page.waitForFunction(() => {
    const pagePicture = [
      ...document.querySelectorAll('.workspace-landscape'),
    ].find((layer) => !layer.closest('#chat-dock'));
    const workspace = document.querySelector(
      '.chat-dock__workspace:not([hidden])',
    );
    const dockPicture = workspace?.querySelector(
      ':scope > .workspace-landscape',
    );
    if (!(window as FixtureWindow).scenePicture)
      return !pagePicture && !dockPicture;
    return Boolean(
      pagePicture?.querySelector('svg') &&
        (!workspace || dockPicture?.querySelector('svg')),
    );
  });
  // The picture that just mounted fades in; measure it settled.
  await page.evaluate(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    await frame();
    await Promise.all(
      document.getAnimations().map((animation) => animation.finished),
    );
    await frame();
  });
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(artifacts, `${name}.png`) });

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The page's scene and the dock's, as rounded viewport rectangles. */
function scenes(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    const layer = document.querySelector(
      '.chat-dock__workspace > .workspace-landscape',
    );
    return {
      page: box(
        document.querySelector(
          '.workspace-landscape:not(.chat-dock__workspace > *) .station-landscape',
        ),
      ),
      dock: box(layer?.querySelector('.station-landscape') ?? null),
      dockSky: box(layer?.querySelector('.station-sky') ?? null),
      layer: box(layer),
      // The dock's box inside its borders: what its layer is laid out in.
      dockBox: (() => {
        const dock = document.querySelector<HTMLElement>('#chat-dock')!;
        const rect = dock.getBoundingClientRect();
        return {
          x: Math.round(rect.x) + dock.clientLeft,
          y: Math.round(rect.y) + dock.clientTop,
          width: dock.clientWidth,
          height: dock.clientHeight,
        };
      })(),
      clip: layer ? getComputedStyle(layer).clipPath : null,
      window: { width: window.innerWidth, height: window.innerHeight },
    };
  });
}

test.each(
  THEMES.flatMap((theme) => [
    [390, 844, theme] as const,
    [1440, 900, theme] as const,
  ]),
)(
  'at %ix%i %s the dock shows the window’s picture where the page shows it, at every dock size',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      const phone = width < 769;
      await setDock(page, { state: 'collapsed' });
      const resting = await scenes(page);
      // Where the page shows the scene. A wide window shows it as drawn,
      // across the width; a phone draws it larger (its own test below).
      const scene = resting.page as Box;
      if (!phone)
        expect(scene, 'page scene under a collapsed bar').toEqual({
          x: 0,
          y: height - 400,
          width,
          height: 400,
        });
      expect(resting.dock, 'a collapsed dock paints no picture').toBeNull();
      await shot(page, `picture-collapsed-${width}-${theme}`);

      const sizes: Record<string, unknown>[] = [
        { state: 'half', height: 380 },
        { state: 'half', height: 560 },
        { state: 'maximized' },
        // A draft that has grown to several lines.
        { state: 'half', height: 380, composer: 220 },
        ...(phone ? [] : [{ state: 'half', region: 'right', composer: 76 }]),
      ];
      for (const size of sizes) {
        await setDock(page, { composer: 76, region: 'bottom', ...size });
        const found = await scenes(page);
        const label = JSON.stringify(size);
        expect(found.page, `page scene, ${label}`).toEqual(scene);
        expect(found.dock, `dock scene, ${label}`).toEqual(scene);
        expect(found.dockSky, `dock sky, ${label}`).toEqual({
          x: 0,
          y: 0,
          ...found.window,
        });
        // The dock's layer is the whole dock, bar and composer included,
        // and clips the picture to it.
        expect(found.layer, `dock layer, ${label}`).toEqual(found.dockBox);
        expect(found.clip, `dock layer clip, ${label}`).toBe('inset(0px)');
        await shot(
          page,
          `picture-${Object.values(size).join('-')}-${width}-${theme}`,
        );
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

type Rgb = [number, number, number];

/** WCAG relative luminance of an sRGB colour. */
function luminance([red, green, blue]: Rgb) {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function contrast(first: Rgb, second: Rgb) {
  const [light, dark] = [luminance(first), luminance(second)].sort(
    (a, b) => b - a,
  );
  return (light + 0.05) / (dark + 0.05);
}

/** A screenshot of the window, optionally with a temporary stylesheet. */
async function pixels(page: Page, css = '') {
  const style = css ? await page.addStyleTag({ content: css }) : null;
  const image = PNG.sync.read(await page.screenshot());
  await style?.evaluate((element) => (element as Element).remove());
  return (x: number, y: number): Rgb => {
    const index = (Math.round(y) * image.width + Math.round(x)) * 4;
    return [image.data[index], image.data[index + 1], image.data[index + 2]];
  };
}

// The picture alone: nothing of the route, its page colour or the dock over it.
const PICTURE_ONLY =
  '.home-view, .main-content::before, .main-content::after, #chat-dock { visibility: hidden !important }';
// The surfaces behind the replies' text, without the text.
const NO_REPLY_TEXT =
  '[data-surface="message"] * { color: transparent !important }';

/** Where to look: the transcript's clear inner edge, and each reply in view. */
function readingArea(page: Page) {
  return page.evaluate(() => {
    const transcript = document
      .querySelector('[data-surface="transcript"]')!
      .getBoundingClientRect();
    // The transcript fades its last 16px, and a reply's ring is 4px.
    const top = Math.ceil(transcript.top) + 2;
    const bottom = Math.floor(transcript.bottom) - 18;
    const replies = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="reply"]'),
    ].flatMap((reply) => {
      const rect = reply.getBoundingClientRect();
      const box = {
        left: Math.ceil(rect.left),
        right: Math.floor(rect.right),
        top: Math.max(Math.ceil(rect.top), top),
        bottom: Math.min(Math.floor(rect.bottom), bottom),
      };
      const [red, green, blue] = getComputedStyle(reply)
        .color.match(/[\d.]+/g)!
        .map(Number);
      const row = getComputedStyle(reply.closest('[data-surface="message"]')!);
      return box.bottom > box.top
        ? [
            {
              ...box,
              text: [red, green, blue],
              rowFill: row.backgroundColor,
              rowShadow: row.boxShadow,
            },
          ]
        : [];
    });
    return {
      // Between the transcript's edge and the replies' ring.
      edge: Math.round(transcript.left) + 6,
      rows: Array.from({ length: 12 }, (_, step) =>
        Math.round(top + ((bottom - top) * step) / 11),
      ),
      replies,
    };
  });
}

/** The colour a share of the panel leaves over a pixel of the picture. */
function over(panel: Rgb, share: number, behind: Rgb): Rgb {
  return [0, 1, 2].map(
    (channel) => share * panel[channel] + (1 - share) * behind[channel],
  ) as Rgb;
}

/** The least share of the panel at which `text` keeps `ratio` over `behind`. */
function shareNeeded(text: Rgb, panel: Rgb, behind: Rgb, ratio: number) {
  let [low, high] = [0, 1];
  for (let step = 0; step < 12; step += 1) {
    const middle = (low + high) / 2;
    if (contrast(text, over(panel, middle, behind)) >= ratio) high = middle;
    else low = middle;
  }
  return high;
}

/** The chrome's surfaces and the colours of what is drawn on them. */
function chrome(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.color = 'var(--k-panel)';
    document.body.append(probe);
    const rgb = (value: string) => {
      // `rgb(r, g, b)`, `rgba(r, g, b, a)` or `color(srgb r g b / a)`.
      const parts = value.match(/[\d.]+/g)!.map(Number);
      const scale = value.startsWith('color(') ? 255 : 1;
      return {
        colour: parts.slice(0, 3).map((part) => Math.round(part * scale)),
        alpha: parts[3] ?? 1,
      };
    };
    const style = (testId: string) =>
      getComputedStyle(document.querySelector(`[data-testid="${testId}"]`)!);
    const box = (testId: string) => {
      const rect = document
        .querySelector(`[data-testid="${testId}"]`)!
        .getBoundingClientRect();
      return { left: rect.left, middle: rect.top + rect.height / 2 };
    };
    const found = {
      panel: rgb(getComputedStyle(probe).color).colour,
      bar: rgb(style('header').backgroundColor),
      frame: rgb(style('composer').backgroundColor),
      capsule: rgb(style('capsule').backgroundColor),
      dock: rgb(style('dock').backgroundColor),
      title: rgb(style('title').color).colour,
      subtitle: rgb(
        getComputedStyle(document.querySelector('.chat-dock__mobile-eyebrow')!)
          .color,
      ).colour,
      icon: rgb(style('back').color).colour,
      barPoint: box('header'),
      framePoint: box('composer'),
    };
    probe.remove();
    return found;
  });
}

const SCENES = ['valley', 'coast', 'dunes'] as const;
// The share of the page colour laid over the transcript's strip of a scene
// (`--station-transcript-dim`, StationLandscape.css).
const TRANSCRIPT_DIM = { dark: 0.48, light: 0 };

/** A colour token, resolved. */
function token(page: Page, name: string) {
  return page.evaluate((property) => {
    const probe = document.createElement('div');
    probe.style.color = `var(${property})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe)
      .color.match(/[\d.]+/g)!
      .map(Number);
    probe.remove();
    return colour.slice(0, 3);
  }, name) as Promise<Rgb>;
}

/** Every distinct colour of the window's picture, with nothing over it. */
async function pictureColours(page: Page) {
  const style = await page.addStyleTag({ content: HIDE_ALL });
  const whole = PNG.sync.read(await page.screenshot());
  await style.evaluate((element) => (element as Element).remove());
  const colours = new Set<number>();
  for (let index = 0; index < whole.data.length; index += 4)
    colours.add(whole.data.readUIntBE(index, 3));
  return [...colours].map(
    (colour): Rgb => [colour >> 16, (colour >> 8) & 255, colour & 255],
  );
}

test.each(
  THEMES.flatMap((theme) => [
    [390, 844, theme] as const,
    [1440, 900, theme] as const,
  ]),
)(
  'at %ix%i %s replies are bare text over a scene, and the transcript\u2019s dimmed strip of it keeps them readable',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      const share = TRANSCRIPT_DIM[theme];
      const ground = await token(page, '--k-bg');
      const margins: Record<string, number> = {};
      for (const scene of SCENES) {
        for (const [size, next] of [
          ['open', { state: 'maximized' }],
          ['half', { state: 'half', height: 380 }],
        ] as const) {
          const label = `${scene} ${size}`;
          // Full strength: the hardest a person can set.
          await setDock(page, { scene, strength: 1, ...next });
          const area = await readingArea(page);
          const picture = await pixels(page, PICTURE_ONLY);
          const drawn = await pixels(page);

          // The strip is the window's picture under that share of the page
          // colour: the same picture, in place, only dimmed.
          for (const y of area.rows) {
            const expected = over(ground, share, picture(area.edge, y));
            for (const channel of [0, 1, 2])
              expect(
                Math.abs(drawn(area.edge, y)[channel] - expected[channel]),
                `${label}: (${area.edge}, ${y}) is rgb(${drawn(area.edge, y)}), expected rgb(${expected.map(Math.round)})`,
              ).toBeLessThanOrEqual(3);
          }

          // A reply paints nothing of its own, and every pixel behind its
          // text keeps the text readable.
          const behind = await pixels(page, NO_REPLY_TEXT);
          expect(area.replies.length, label).toBeGreaterThan(1);
          for (const reply of area.replies) {
            expect(reply.rowFill, `${label}: reply row`).toBe(
              'rgba(0, 0, 0, 0)',
            );
            expect(reply.rowShadow, `${label}: reply row`).toBe('none');
            let lowest = Number.POSITIVE_INFINITY;
            for (let y = reply.top; y < reply.bottom; y += 1)
              for (let x = reply.left; x < reply.right; x += 1)
                lowest = Math.min(
                  lowest,
                  contrast(reply.text as Rgb, behind(x, y)),
                );
            expect(lowest, `${label}: reply text contrast`).toBeGreaterThan(
              4.5,
            );
          }

          // Wherever the transcript lies over the scene, its brightest and
          // darkest points included.
          if (size === 'open') {
            const text = area.replies[0].text as Rgb;
            let [lowest, needed] = [Number.POSITIVE_INFINITY, 0];
            for (const colour of await pictureColours(page)) {
              lowest = Math.min(
                lowest,
                contrast(text, over(ground, share, colour)),
              );
              needed = Math.max(needed, shareNeeded(text, ground, colour, 4.5));
            }
            margins[`${scene} lowest contrast`] =
              Math.round(lowest * 100) / 100;
            margins[`${scene} share needed`] = Math.round(needed * 100);
            expect(
              lowest,
              `${scene}: reply text over the dimmed scene needs ${Math.round(needed * 100)}% of the page colour`,
            ).toBeGreaterThanOrEqual(4.5);
          }

          // As a person sees it at the stock strength.
          await setDock(page, { strength: 0.65 });
          await shot(page, `transcript-${scene}-${size}-${width}-${theme}`);
        }
      }
      writeFileSync(
        resolve(artifacts, `transcript-dim-needed-${width}-${theme}.json`),
        JSON.stringify(margins, null, 2),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);

// What the visual sheet leaves of the panel in a scene's chrome.
const SHARE = 0.72;
/** The desktop list's own cover, at full strength and at the stock one. */
const LIST_FULL = 0.6;
const LIST_STOCK = 0.45;
const HIDE_ALL = '.app { visibility: hidden !important }';

test.each(
  THEMES.flatMap((theme) => [
    [390, 844, theme] as const,
    [1440, 900, theme] as const,
  ]),
)(
  'at %ix%i %s a scene shows through the dock\u2019s bar and the composer\u2019s frame, and what is on them stays readable',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      const open_ =
        width < 769 ? { state: 'maximized' } : { state: 'half', height: 380 };
      // Plain, and under a person's own photo, the chrome is opaque.
      for (const scene of ['none', 'photo']) {
        await setDock(page, { scene, ...open_ });
        const solid = await chrome(page);
        expect(solid.bar.alpha, `${scene}: bar`).toBe(1);
        expect(solid.frame.alpha, `${scene}: composer frame`).toBe(1);
        await setDock(page, { state: 'collapsed' });
        expect((await chrome(page)).dock.alpha, `${scene}: collapsed`).toBe(1);
      }
      const shares: Record<string, number> = {};
      for (const scene of SCENES) {
        // Full strength: the hardest a person can set.
        await setDock(page, { scene, strength: 1, ...open_ });
        const shown = await chrome(page);
        expect(shown.bar.alpha, `${scene}: bar`).toBeCloseTo(SHARE, 2);
        expect(shown.frame.alpha, `${scene}: frame`).toBeCloseTo(SHARE, 2);
        expect(shown.bar.colour, `${scene}: bar`).toEqual(shown.panel);
        // What is typed stays on the capsule's own surface.
        expect(shown.capsule.alpha, `${scene}: capsule`).toBe(1);

        // The picture is really behind them: each surface is the panel's
        // share over the window's picture at that point.
        const picture = await pixels(page, PICTURE_ONLY);
        const drawn = await pixels(page);
        const panel = shown.panel as Rgb;
        for (const [name, point] of [
          ['bar', shown.barPoint],
          ['frame', shown.framePoint],
        ] as const) {
          const [x, y] = [point.left + 3, point.middle];
          const expected = over(panel, SHARE, picture(x, y));
          for (const channel of [0, 1, 2])
            expect(
              Math.abs(drawn(x, y)[channel] - expected[channel]),
              `${scene} ${name}: rgb(${drawn(x, y)}) drawn, rgb(${expected.map(Math.round)}) expected`,
            ).toBeLessThanOrEqual(3);
        }

        // Every pixel of the scene, wherever a bar or a frame may lie over
        // it: the share each colour drawn on them needs to stay readable.
        const colours = await pictureColours(page);
        for (const [name, text, ratio] of [
          ['title', shown.title, 4.5],
          ['subtitle', shown.subtitle, 4.5],
          ['icon', shown.icon, 3],
        ] as const) {
          let needed = 0;
          for (const colour of colours)
            needed = Math.max(
              needed,
              shareNeeded(text as Rgb, panel, colour, ratio),
            );
          shares[`${scene} ${name}`] = Math.round(needed * 100);
          expect(
            needed,
            `${scene}: the ${name} needs ${Math.round(needed * 100)}% of the panel`,
          ).toBeLessThanOrEqual(SHARE);
        }

        // As a person sees it at the stock strength.
        await setDock(page, { strength: 0.65 });
        await shot(page, `chrome-${scene}-open-${width}-${theme}`);
        await setDock(page, { state: 'collapsed' });
        const bar = await chrome(page);
        expect(bar.dock.alpha, `${scene}: collapsed dock`).toBe(0);
        expect(bar.bar.alpha, `${scene}: collapsed bar`).toBeCloseTo(SHARE, 2);
        await shot(page, `chrome-${scene}-collapsed-${width}-${theme}`);
      }

      // The measured margin, kept beside the pictures.
      writeFileSync(
        resolve(artifacts, `chrome-share-needed-${width}-${theme}.json`),
        JSON.stringify(shares, null, 2),
      );

      // Reduced transparency: every one of them is opaque again.
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      });
      const reduced = await chrome(page);
      expect(reduced.bar.alpha, 'reduced: bar').toBe(1);
      expect(reduced.dock.alpha, 'reduced: collapsed dock').toBe(1);
      await setDock(page, open_);
      expect((await chrome(page)).frame.alpha, 'reduced: frame').toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);

// What is drawn on them, without the ink: only the surfaces behind it.
const NO_INK = '[data-ink] { color: transparent !important }';

/** Every marked ink in the dock: its colour, its ratio, and where it is drawn. */
function inks(page: Page) {
  return page.evaluate(() => {
    const colour = (value: string) => {
      const parts = value.match(/[\d.]+/g)!.map(Number);
      const scale = value.startsWith('color(') ? 255 : 1;
      return parts.slice(0, 3).map((part) => Math.round(part * scale));
    };
    const dock = document.querySelector('#chat-dock')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('[data-ink]')].flatMap(
      (element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const rect = range.getBoundingClientRect();
        const box = {
          left: Math.ceil(rect.left),
          right: Math.floor(rect.right),
          top: Math.max(Math.ceil(rect.top), Math.ceil(dock.top)),
          bottom: Math.min(Math.floor(rect.bottom), Math.floor(dock.bottom)),
        };
        return box.bottom > box.top && box.right > box.left
          ? [
              {
                name: element.dataset.ink ?? '',
                ratio: Number(element.dataset.inkRatio ?? 4.5),
                colour: colour(getComputedStyle(element).color),
                ...box,
              },
            ]
          : [];
      },
    );
  });
}

/** A column's own fill, and a point of it that nothing is drawn on. */
function column(page: Page, testId: string) {
  return page.evaluate((id) => {
    const element = document.querySelector(`[data-testid="${id}"]`)!;
    const rect = element.getBoundingClientRect();
    const parts = getComputedStyle(element)
      .backgroundColor.match(/[\d.]+/g)!
      .map(Number);
    const scale = getComputedStyle(element).backgroundColor.startsWith('color(')
      ? 255
      : 1;
    return {
      colour: parts.slice(0, 3).map((part) => Math.round(part * scale)),
      alpha: parts[3] ?? 1,
      // Inside the column's left edge, in the last of its height.
      point: { x: Math.round(rect.left) + 2, y: Math.floor(rect.bottom) - 3 },
    };
  }, testId);
}

test.each(THEMES)(
  'at 1440x900 %s the dock’s chat list, details column and header keep their text readable over every scene',
  async (theme) => {
    const { browser, page, errors } = await open(1440, 900, theme);
    try {
      // Under a person's own photo the columns keep the share they had, and
      // their text blocks carry their own backing.
      await setDock(page, {
        scene: 'photo',
        state: 'half',
        height: 380,
        columns: true,
      });
      expect((await column(page, 'list')).alpha, 'photo: list').toBeCloseTo(
        0.65,
        2,
      );
      expect(
        (await column(page, 'details')).alpha,
        'photo: details',
      ).toBeCloseTo(0.65, 2);

      const lowest: Record<string, number> = {};
      for (const scene of SCENES) {
        for (const [size, next] of [
          ['half', { state: 'half', height: 380 }],
          ['open', { state: 'maximized' }],
        ] as const) {
          const label = `${scene} ${size}`;
          // Full strength: the hardest a person can set.
          await setDock(page, { scene, strength: 1, columns: true, ...next });
          const panel = (await token(page, '--k-panel')) as Rgb;
          const list = await column(page, 'list');
          const details = await column(page, 'details');
          // The list lets more of the picture through than the chrome, on the
          // page's colour (white in a light theme); the details column is the
          // panel itself.
          const cover =
            theme === 'light' ? panel : ((await token(page, '--k-bg')) as Rgb);
          expect(list.alpha, `${label}: list`).toBeCloseTo(LIST_FULL, 2);
          expect(list.colour, `${label}: list`).toEqual(cover);
          expect(details.alpha, `${label}: details`).toBe(1);
          expect(details.colour, `${label}: details`).toEqual(panel);
          const picture = await pixels(page, PICTURE_ONLY);
          const behind = await pixels(page, NO_INK);
          const shown = over(
            cover,
            LIST_FULL,
            picture(list.point.x, list.point.y),
          );
          for (const channel of [0, 1, 2])
            expect(
              Math.abs(
                behind(list.point.x, list.point.y)[channel] - shown[channel],
              ),
              `${label}: the list at (${list.point.x}, ${list.point.y}) is rgb(${behind(list.point.x, list.point.y)}), expected rgb(${shown.map(Math.round)})`,
            ).toBeLessThanOrEqual(3);

          // As drawn: every pixel behind each line of text and each icon.
          const marked = await inks(page);
          for (const name of [
            'header title',
            'header agent',
            'header icon',
            'header more',
            'list section',
            'list title',
            'list project',
            'list status',
            'list time',
            'list note',
            'details heading',
            'details label',
            'details value',
            'details link',
          ])
            expect(
              marked.some((ink) => ink.name === name),
              `${label}: ${name} is on screen`,
            ).toBe(true);
          for (const ink of marked) {
            let least = Number.POSITIVE_INFINITY;
            for (let y = ink.top; y < ink.bottom; y += 1)
              for (let x = ink.left; x < ink.right; x += 1)
                least = Math.min(
                  least,
                  contrast(ink.colour as Rgb, behind(x, y)),
                );
            const key = `${scene} ${ink.name}`;
            lowest[key] = Math.min(
              lowest[key] ?? Number.POSITIVE_INFINITY,
              Math.round(least * 100) / 100,
            );
            expect(
              least,
              `${label}: ${ink.name} as drawn at (${ink.left}, ${ink.top})`,
            ).toBeGreaterThanOrEqual(ink.ratio);
          }

          // Wherever a row scrolls to and however tall the dock is dragged:
          // every colour of the scene, under the share each region stands on.
          if (size === 'open') {
            const colours = await pictureColours(page);
            for (const ink of marked) {
              const inList = ink.name.startsWith('list');
              const share = ink.name.startsWith('details')
                ? 1
                : inList
                  ? LIST_FULL
                  : SHARE;
              let least = Number.POSITIVE_INFINITY;
              for (const colour of colours)
                least = Math.min(
                  least,
                  contrast(
                    ink.colour as Rgb,
                    over(inList ? cover : panel, share, colour),
                  ),
                );
              const key = `${scene} ${ink.name} anywhere`;
              lowest[key] = Math.min(
                lowest[key] ?? Number.POSITIVE_INFINITY,
                Math.round(least * 100) / 100,
              );
              expect(
                least,
                `${scene}: ${ink.name} over any part of the scene`,
              ).toBeGreaterThanOrEqual(ink.ratio);
            }
          }

          // As a person sees it at the stock strength.
          await setDock(page, { strength: 0.65 });
          if (size === 'open') {
            // The list covers less of a scene at this strength.
            expect(
              (await column(page, 'list')).alpha,
              `${label}: list at the stock strength`,
            ).toBeCloseTo(LIST_STOCK, 2);
            const colours = await pictureColours(page);
            for (const ink of marked.filter(({ name }) =>
              name.startsWith('list'),
            )) {
              const least = Math.min(
                ...colours.map((colour) =>
                  contrast(ink.colour as Rgb, over(cover, LIST_STOCK, colour)),
                ),
              );
              expect(
                least,
                `${scene}: ${ink.name} at the stock strength`,
              ).toBeGreaterThanOrEqual(ink.ratio);
            }
          }
          await shot(page, `columns-${scene}-${size}-1440-${theme}`);
        }
      }
      writeFileSync(
        resolve(artifacts, `columns-lowest-contrast-1440-${theme}.json`),
        JSON.stringify(lowest, null, 2),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);

// What visual-css.ts leaves of a scene behind a phone page's content.
const PAGE_PICTURE = 0.2;
const NO_PAGE_INK = '[data-page-ink] { color: transparent !important }';

// A Mac with a mouse keeps room for its scroll bar beside the page.
const CLASSIC_SCROLL_BAR =
  '.content-view { scrollbar-width: auto !important; scrollbar-color: auto !important } .content-view::-webkit-scrollbar { width: 11px !important }';
const NO_SCROLL_THUMB =
  '.content-view::-webkit-scrollbar-thumb { background: transparent !important }';
const SHORT_PAGE =
  '[data-testid^="row-"]:not([data-testid="row-1"]) { display: none !important }';

/** The page's area in the window, its scroll bar's room and its content's end. */
function pageArea(page: Page) {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="scroller"]',
    )!;
    const { left, right } = scroller.getBoundingClientRect();
    return {
      left: Math.round(left),
      right: Math.round(right),
      bar: scroller.offsetWidth - scroller.clientWidth,
      contentBottom: document
        .querySelector('[data-testid="content"]')!
        .getBoundingClientRect().bottom,
    };
  });
}

/** The page's veil, its content's edges, and each marked line of a row. */
function pageContent(page: Page) {
  return page.evaluate(() => {
    const image = (testId: string) =>
      getComputedStyle(document.querySelector(`[data-testid="${testId}"]`)!)
        .backgroundImage;
    const veil = image('content');
    // `rgba(r, g, b, a)` or `color(srgb r g b / a)` as the gradient's start.
    const stop = veil.match(/rgba?\([^)]*\)|color\([^)]*\)/)?.[0] ?? '';
    const parts = stop.match(/[\d.]+/g)?.map(Number) ?? [];
    const scroller = document
      .querySelector('[data-testid="scroller"]')!
      .getBoundingClientRect();
    const dock = document.querySelector('#chat-dock')!.getBoundingClientRect();
    const colour = (value: string) => {
      const found = value.match(/[\d.]+/g)!.map(Number);
      const scale = value.startsWith('color(') ? 255 : 1;
      return found.slice(0, 3).map((part) => Math.round(part * scale));
    };
    // Clear of the toolbar, and of the shadow a dock casts up the page.
    const top = Math.ceil(scroller.top) + 1;
    const bottom = Math.floor(Math.min(scroller.bottom, dock.top)) - 48;
    return {
      veil,
      share: veil === 'none' ? 0 : (parts[3] ?? 1),
      scroller: image('scroller'),
      route: image('route'),
      // Inside the content's own gutter, beside its rows.
      gutter:
        Math.round(
          document
            .querySelector('[data-testid="content"]')!
            .getBoundingClientRect().left,
        ) + 4,
      top,
      bottom,
      inks: [
        ...document.querySelectorAll<HTMLElement>('[data-page-ink]'),
      ].flatMap((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const rect = range.getBoundingClientRect();
        const box = {
          left: Math.max(Math.ceil(rect.left), 0),
          right: Math.min(Math.floor(rect.right), window.innerWidth),
          top: Math.max(Math.ceil(rect.top), top),
          bottom: Math.min(Math.floor(rect.bottom), bottom),
        };
        return box.bottom > box.top && box.right > box.left
          ? [
              {
                name: element.dataset.pageInk ?? '',
                colour: colour(getComputedStyle(element).color),
                ...box,
              },
            ]
          : [];
      }),
    };
  });
}

test.each(
  THEMES.flatMap((theme) => [
    [390, 844, theme] as const,
    [360, 740, theme] as const,
    [1024, 768, theme] as const,
    [1440, 900, theme] as const,
  ]),
)(
  'at %ix%i %s a page’s content stands on a veil over a scene, and its rows stay readable wherever they scroll',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      // Plain, and under a person's own photo, a page has no veil.
      for (const scene of ['none', 'photo']) {
        await setDock(page, { scene, state: 'collapsed' });
        expect((await pageContent(page)).veil, scene).toBe('none');
      }
      if (width > 768) {
        // A wide window's page stands on the page colour from edge to edge,
        // whole at any strength, the scroll bar's room included. It is drawn
        // behind the scroller, which stays clear itself.
        await page.addStyleTag({ content: CLASSIC_SCROLL_BAR });
        const ground = (await token(page, '--k-bg')) as Rgb;
        const isGround = (colour: Rgb, where: string) => {
          for (const channel of [0, 1, 2])
            expect(
              Math.abs(colour[channel] - ground[channel]),
              `${where} is rgb(${colour})`,
            ).toBeLessThanOrEqual(3);
        };
        for (const scene of SCENES) {
          for (const strength of [0.65, 1]) {
            await setDock(page, { scene, strength, state: 'collapsed' });
            const found = await pageContent(page);
            expect(found.share, `${scene} at ${strength}`).toBe(1);
            expect(found.scroller, `${scene}: scroller`).toBe('none');
            expect(found.route, `${scene}: route frame`).toBe('none');
          }
          const names = new Set<string>();
          for (const step of [0, 1, 2, 3]) {
            await page.evaluate((part) => {
              const scroller = document.querySelector(
                '[data-testid="scroller"]',
              )!;
              scroller.scrollTop =
                ((scroller.scrollHeight - scroller.clientHeight) * part) / 3;
            }, step);
            const found = await pageContent(page);
            const area = await pageArea(page);
            expect(area.bar, 'room for the scroll bar').toBe(11);
            const behind = await pixels(
              page,
              `${NO_PAGE_INK} ${NO_SCROLL_THUMB}`,
            );
            for (const y of [found.top + 40, found.bottom - 4])
              for (const x of [
                area.left + 4,
                found.gutter,
                area.right - area.bar - 4,
                area.right - 5,
              ])
                isGround(behind(x, y), `${scene}: (${x}, ${y})`);
            for (const ink of found.inks) {
              names.add(ink.name);
              let least = Number.POSITIVE_INFINITY;
              for (let y = ink.top; y < ink.bottom; y += 1)
                for (let x = ink.left; x < ink.right; x += 1)
                  least = Math.min(
                    least,
                    contrast(ink.colour as Rgb, behind(x, y)),
                  );
              expect(
                least,
                `${scene}: ${ink.name} as drawn at (${ink.left}, ${ink.top})`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
          expect([...names].sort(), scene).toEqual([
            'project',
            'status',
            'time',
            'title',
          ]);
          // A short page: its colour ends with its content, fades out below
          // it, over no text, and the scene shows from there on.
          const short = await page.addStyleTag({ content: SHORT_PAGE });
          await expect
            .poll(() => pageArea(page).then((area) => area.contentBottom))
            .toBeLessThan(height / 2);
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(done)),
          );
          const area = await pageArea(page);
          const fade = Math.min(160, Math.max(24, width * 0.15 - 130));
          const picture = await pixels(page, PICTURE_ONLY);
          const behind = await pixels(page, NO_PAGE_INK);
          const end = Math.floor(area.contentBottom) - 2;
          const open = Math.ceil(area.contentBottom + fade) + 4;
          for (const x of [area.left + 4, area.right - 5]) {
            isGround(
              behind(x, end),
              `${scene}: the content's end (${x}, ${end})`,
            );
            expect(behind(x, open), `${scene}: below the page`).toEqual(
              picture(x, open),
            );
          }
          await setDock(page, { strength: 0.65 });
          await shot(
            page,
            `page-veil-short-${scene}-${width}x${height}-${theme}`,
          );
          await short.evaluate((element) => (element as Element).remove());
          await shot(page, `page-veil-${scene}-${width}x${height}-${theme}`);
        }
        expect(errors).toEqual([]);
        return;
      }
      const ground = (await token(page, '--k-bg')) as Rgb;
      const lowest: Record<string, number> = {};
      for (const scene of SCENES) {
        // The veil is what keeps the picture's share: lighter under a
        // fainter scene, and none once the scene is fainter than the share.
        for (const strength of [0.65, 0.2, 1]) {
          await setDock(page, { scene, strength, state: 'collapsed' });
          const found = await pageContent(page);
          expect(found.share, `${scene} at ${strength}`).toBeCloseTo(
            Math.max(0, 1 - PAGE_PICTURE / strength),
            2,
          );
          // It is the content's own: the scroller and the frame that fills
          // it stay clear, so the space under a short page shows the scene.
          expect(found.scroller, `${scene}: scroller`).toBe('none');
          expect(found.route, `${scene}: route frame`).toBe('none');
        }

        // Full strength: the hardest a person can set. As drawn, at four
        // places through the scroll, every pixel behind each marked line.
        const share = 1 - PAGE_PICTURE;
        const picture = await pixels(page, PICTURE_ONLY);
        const names = new Set<string>();
        for (const step of [0, 1, 2, 3]) {
          await page.evaluate((part) => {
            const scroller = document.querySelector(
              '[data-testid="scroller"]',
            )!;
            scroller.scrollTop =
              ((scroller.scrollHeight - scroller.clientHeight) * part) / 3;
          }, step);
          const found = await pageContent(page);
          const behind = await pixels(page, NO_PAGE_INK);
          // The veil is really over the picture, at that share: the gutter
          // beside the rows, where nothing else is drawn.
          const x = found.gutter;
          for (const y of [found.top + 40, found.bottom - 4]) {
            const expected = over(ground, share, picture(x, y));
            for (const channel of [0, 1, 2])
              expect(
                Math.abs(behind(x, y)[channel] - expected[channel]),
                `${scene}: (${x}, ${y}) is rgb(${behind(x, y)}), expected rgb(${expected.map(Math.round)})`,
              ).toBeLessThanOrEqual(3);
          }
          for (const ink of found.inks) {
            names.add(ink.name);
            let least = Number.POSITIVE_INFINITY;
            for (let y = ink.top; y < ink.bottom; y += 1)
              for (let x = ink.left; x < ink.right; x += 1)
                least = Math.min(
                  least,
                  contrast(ink.colour as Rgb, behind(x, y)),
                );
            lowest[`${scene} ${ink.name}`] = Math.min(
              lowest[`${scene} ${ink.name}`] ?? Number.POSITIVE_INFINITY,
              Math.round(least * 100) / 100,
            );
            expect(
              least,
              `${scene}: ${ink.name} as drawn at (${ink.left}, ${ink.top})`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect([...names].sort(), scene).toEqual([
          'project',
          'status',
          'time',
          'title',
        ]);

        // Wherever a row scrolls to: every colour of the scene under the veil.
        const found = await pageContent(page);
        const colours = await pictureColours(page);
        for (const ink of found.inks) {
          let [least, needed] = [Number.POSITIVE_INFINITY, 0];
          for (const colour of colours) {
            least = Math.min(
              least,
              contrast(ink.colour as Rgb, over(ground, share, colour)),
            );
            needed = Math.max(
              needed,
              shareNeeded(ink.colour as Rgb, ground, colour, 4.5),
            );
          }
          lowest[`${scene} ${ink.name} anywhere`] =
            Math.round(least * 100) / 100;
          lowest[`${scene} ${ink.name} picture share allowed`] =
            Math.round((1 - needed) * 100) / 100;
          expect(
            least,
            `${scene}: ${ink.name} over any part of the scene allows ${Math.round((1 - needed) * 100)}% of the picture`,
          ).toBeGreaterThanOrEqual(4.5);
        }

        // As a person sees it at the stock strength.
        await setDock(page, { strength: 0.65 });
        await shot(page, `page-veil-${scene}-${width}x${height}-${theme}`);
      }
      writeFileSync(
        resolve(artifacts, `page-veil-lowest-${width}x${height}-${theme}.json`),
        JSON.stringify(lowest, null, 2),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);

// The page's colour once reached below the page area. That let the area itself
// scroll when a field took the focus or a chat went to its last message, and
// its top, with the title and the menu, could not be scrolled back.
test.each(
  THEMES.flatMap((theme) => [
    [1440, 900, theme] as const,
    [1024, 768, theme] as const,
    [390, 844, theme] as const,
  ]),
)(
  'the page area itself never scrolls at %ix%i (%s)',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      await page.evaluate(() => {
        const field = document.createElement('input');
        field.id = 'last-field';
        document.querySelector('[data-testid="content"]')!.append(field);
      });
      const top = () =>
        page.evaluate(() => {
          const area = document.querySelector('.main-content')!;
          return {
            scrolled: area.scrollTop,
            room: area.scrollHeight - area.clientHeight,
            page:
              document.querySelector('.content-view')!.getBoundingClientRect()
                .top - area.getBoundingClientRect().top,
          };
        });
      const back = () =>
        page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          for (const element of document.querySelectorAll(
            '.main-content, .main-content *',
          ))
            element.scrollTop = 0;
        });
      const last = page.locator('#last-field');
      const ways: [string, () => Promise<unknown>][] = [
        ['focus', () => last.evaluate((element) => element.focus())],
        ...(['start', 'center', 'end'] as const).map(
          (block): [string, () => Promise<unknown>] => [
            `scrollIntoView to the ${block}`,
            () =>
              last.evaluate(
                (element, to) => element.scrollIntoView({ block: to }),
                block,
              ),
          ],
        ),
        [
          'the keyboard',
          async () => {
            await page.getByRole('button', { name: 'Automation 14' }).focus();
            await page.keyboard.press('Tab');
            await expect(
              page.evaluate(() => document.activeElement?.id),
            ).resolves.toBe('last-field');
          },
        ],
        [
          'an address with an anchor',
          () =>
            page.evaluate(() => {
              window.location.hash = '';
              window.location.hash = '#last-field';
            }),
        ],
        [
          'scrollTop',
          () =>
            page.evaluate(() => {
              document.querySelector('.main-content')!.scrollTop = 1_000;
            }),
        ],
      ];
      // Home is longer than the window. A Task fills it and scrolls inside.
      for (const kind of ['a long page', 'a page that scrolls inside']) {
        if (kind !== 'a long page')
          await page.addStyleTag({
            content:
              '.content-view > .route-transition { flex: 1; min-height: 0; overflow: hidden } [data-testid="content"] { box-sizing: border-box; height: 100%; min-height: 0; overflow: auto }',
          });
        for (const scene of SCENES) {
          await setDock(page, { scene, strength: 1, state: 'collapsed' });
          for (const [way, go] of ways) {
            await back();
            await go();
            await page.evaluate(
              () => new Promise((done) => requestAnimationFrame(done)),
            );
            expect(await top(), `${scene}, ${kind}, ${way}`).toEqual({
              scrolled: 0,
              room: 0,
              page: 0,
            });
          }
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

// A phone's scroll bar takes no room. In a narrow window on a computer it may,
// and that room shows the page's veil, not the bare scene. The page area goes
// on under the collapsed chat bar, which shows nothing of the veil.
test.each(
  THEMES.flatMap((theme) => [[390, theme] as const, [700, theme] as const]),
)(
  'in a window %ipx wide (%s) the room beside the page looks like the page',
  async (width, theme) => {
    const { browser, page, errors } = await open(width, 844, theme, false);
    try {
      await page.addStyleTag({
        content: `${CLASSIC_SCROLL_BAR} .chat-dock__header > * { visibility: hidden }`,
      });
      for (const framed of [false, true])
        for (const scene of SCENES) {
          await setDock(page, {
            scene,
            framed,
            strength: 1,
            state: 'collapsed',
          });
          const context = `${scene}${framed ? ', framed' : ''}`;
          const area = await pageArea(page);
          expect(area.bar, 'room for the scroll bar').toBe(11);
          const {
            room,
            page: end,
            bar,
            veils,
          } = await page.evaluate(() => {
            const box = (selector: string) =>
              document.querySelector(selector)!.getBoundingClientRect();
            const area = document.querySelector('.main-content')!;
            return {
              room: area.scrollHeight - area.clientHeight,
              page: Math.floor(box('.content-view').bottom),
              bar: Math.ceil(box('.chat-dock__header').top),
              veils: [
                ...document.querySelectorAll('.page-frame, .home-view'),
              ].filter(
                (element) =>
                  getComputedStyle(element).backgroundImage !== 'none',
              ).length,
            };
          });
          expect(room, `${context}: the area itself never scrolls`).toBe(0);
          expect(veils, `${context}: one veil`).toBe(1);
          const { top } = await pageContent(page);
          const drawn = await pixels(page, `${NO_PAGE_INK} ${NO_SCROLL_THUMB}`);
          const x = area.right - area.bar;
          const same = (y: number, where: string) => {
            for (const channel of [0, 1, 2])
              expect(
                Math.abs(drawn(x + 1, y)[channel] - drawn(x - 2, y)[channel]),
                `${context}: ${where} at ${y}`,
              ).toBeLessThanOrEqual(4);
          };
          for (let y = top + 8; y < end - 4; y += 20)
            same(y, 'beside the page');
          same(end - 4, 'at the end of the page');
          for (let y = bar + 4; y < 840; y += 8) same(y, 'in the chat bar');
        }
      // A short page ends in the window: the strip fades out with it.
      await page.addStyleTag({ content: SHORT_PAGE });
      for (const scene of SCENES) {
        await setDock(page, { scene, framed: false });
        const area = await pageArea(page);
        const drawn = await pixels(page, `${NO_PAGE_INK} ${NO_SCROLL_THUMB}`);
        const x = area.right - area.bar;
        const end = Math.round(area.contentBottom);
        expect(end, `${scene}: a short page`).toBeLessThan(700);
        for (let y = end - 40; y < end + 24; y += 4)
          for (const channel of [0, 1, 2])
            expect(
              Math.abs(drawn(x + 1, y)[channel] - drawn(x - 2, y)[channel]),
              `${scene}: at a short page's end, ${y - end}`,
            ).toBeLessThanOrEqual(6);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

/** The scene's box and its marked subjects, as the dock's layer draws them. */
function subjects(page: Page) {
  return page.evaluate(() => {
    const layer = document.querySelector(
      '.chat-dock__workspace > .workspace-landscape',
    )!;
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    return {
      scene: box(layer.querySelector('.station-landscape')!),
      composerTop: document
        .querySelector('[data-testid="composer"]')!
        .getBoundingClientRect().top,
      subjects: Object.fromEntries(
        [...layer.querySelectorAll('[data-subject]')].map(
          (element): [string, ReturnType<typeof box>] => [
            element.getAttribute('data-subject') ?? '',
            box(element),
          ],
        ),
      ),
    };
  });
}

// In a full-screen chat on a 390px phone with a one-line composer: what stands
// wholly above the composer, and what only begins above it (the rest is drawn
// through the composer's frame). The low parts of a drawing, a river or a
// cactus's foot, cannot clear a composer without lifting the picture, and a
// scene whose two subjects are far apart stays smaller so both stay in view.
const PHONE_SCENES = {
  valley: { clear: ['sun'], begins: [], round: 'sun' },
  coast: { clear: ['lighthouse'], begins: ['sun'], round: 'sun' },
  dunes: { clear: ['moon'], begins: ['cactus'], round: 'moon' },
} as const;

test.each(
  THEMES.flatMap((theme) => [
    [390, 844, theme] as const,
    [360, 740, theme] as const,
    [1440, 900, theme] as const,
  ]),
)(
  'at %ix%i %s each scene is one picture on every screen, and a phone draws it larger, unstretched, with its subject above the composer',
  async (width, height, theme) => {
    const { browser, page, errors } = await open(width, height, theme);
    try {
      for (const scene of SCENES) {
        const screens: [string, Record<string, unknown>][] = [
          ['home', { state: 'collapsed', draft: false }],
          ['new-chat', { state: 'maximized', draft: true }],
          ['chat', { state: 'maximized', draft: false }],
          ['half', { state: 'half', height: 380, draft: false }],
        ];
        let home: Box | null = null;
        for (const [name, next] of screens) {
          await setDock(page, { scene, strength: 0.65, composer: 76, ...next });
          const found = await scenes(page);
          // The page's layer never moves; a dock's copy is the same box.
          home ??= found.page;
          expect(found.page, `${scene} ${name}: page scene`).toEqual(home);
          if (name !== 'home')
            expect(found.dock, `${scene} ${name}: dock scene`).toEqual(home);
          await shot(page, `tall-${scene}-${name}-${width}x${height}-${theme}`);
        }

        await setDock(page, { state: 'maximized', draft: false });
        const drawn = await subjects(page);
        const expected = PHONE_SCENES[scene];
        // Never stretched, on any window.
        expect(
          Math.abs(drawn.scene.width / drawn.scene.height - 3.6),
          `${scene}: proportions`,
        ).toBeLessThan(0.01);
        const round = drawn.subjects[expected.round];
        expect(
          Math.abs(round.width - round.height),
          `${scene}: the ${expected.round} is ${round.width} by ${round.height}`,
        ).toBeLessThan(0.5);
        // Every subject is inside the window's width.
        for (const [name, box] of Object.entries(drawn.subjects)) {
          expect(box.left, `${scene}: ${name}`).toBeGreaterThanOrEqual(-0.5);
          expect(box.right, `${scene}: ${name}`).toBeLessThanOrEqual(
            width + 0.5,
          );
        }
        if (width > 768) {
          // A wide window shows the drawing as drawn, across the width.
          expect(drawn.scene, scene).toMatchObject({
            left: 0,
            width,
            height: 400,
          });
          continue;
        }
        // Larger than the strip its width alone gives it.
        expect(drawn.scene.height, scene).toBeGreaterThan(
          (width * 400) / 1440 + 30,
        );
        // The sun or moon is centred above the composer on any phone.
        expect(
          (round.top + round.bottom) / 2,
          `${scene}: the ${expected.round}'s centre`,
        ).toBeLessThan(drawn.composerTop);
        if (width !== 390) continue;
        for (const name of expected.clear)
          expect(
            drawn.subjects[name].bottom,
            `${scene}: the ${name} ends above the composer`,
          ).toBeLessThanOrEqual(drawn.composerTop + 0.5);
        for (const name of expected.begins)
          expect(
            drawn.subjects[name].top,
            `${scene}: the ${name} begins above the composer`,
          ).toBeLessThan(drawn.composerTop);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);

/** Geometry of the dock's top edge, relative to the dock's own top. */
function edge(page: Page) {
  return page.evaluate(() => {
    const rect = (testId: string) =>
      document
        .querySelector(`[data-testid="${testId}"]`)!
        .getBoundingClientRect();
    const dock = rect('dock');
    const header = rect('header');
    const lines = rect('identity');
    const title = rect('title');
    const back = rect('back');
    const handle = document.querySelector('.chat-dock__resize-handle')!;
    const band = handle.getBoundingClientRect();
    const grip = getComputedStyle(handle, '::after');
    const gripHeight = Number.parseFloat(grip.height);
    const gripTop = band.top + (band.height - gripHeight) / 2;
    const headerStyle = getComputedStyle(
      document.querySelector('[data-testid="header"]')!,
    );
    const dockStyle = getComputedStyle(
      document.querySelector('[data-testid="dock"]')!,
    );
    // The row is the header below the band and above its own hairline.
    const rowTop = band.bottom;
    const rowBottom =
      header.bottom - Number.parseFloat(headerStyle.borderBottomWidth);
    const hit = document.elementFromPoint(
      back.left + back.width / 2,
      back.top + 1,
    );
    const centre = dock.left + dock.width / 2;
    return {
      dockTop: dock.top,
      toolbarBottom: rect('toolbar').bottom,
      dockHeight: dock.height,
      dockBorderTop: dockStyle.borderTopWidth,
      dockShadow: dockStyle.boxShadow,
      band: { top: band.top - dock.top, height: band.height },
      bandWidth: band.width,
      bandFill: getComputedStyle(handle).backgroundColor,
      rowFill: headerStyle.backgroundColor,
      gripFill: grip.backgroundColor,
      grip: { top: gripTop - dock.top, height: gripHeight },
      headerTop: header.top - dock.top,
      headerHeight: header.height,
      titleTop: title.top - dock.top,
      linesAbove: lines.top - rowTop,
      linesBelow: rowBottom - lines.bottom,
      backTop: back.top - dock.top,
      backHeight: back.height,
      backTakesItsTopEdge: hit?.getAttribute('data-testid') === 'back',
      // Check the strip and the page immediately above it separately.
      stripTakesBand:
        document.elementFromPoint(centre, dock.top + band.height / 2) ===
        handle,
      stripTakesAbove:
        document.elementFromPoint(centre, dock.top - 6) === handle,
    };
  });
}

test.each(THEMES)(
  'at 390x844 %s the phone dock starts at one grab band, and the title sits centred under it in every state',
  async (theme) => {
    const { browser, page, errors } = await open(390, 844, theme);
    try {
      const states: [string, Record<string, unknown>][] = [
        ['collapsed', { state: 'collapsed' }],
        ['half', { state: 'half', height: 380 }],
        ['half-dragging', { state: 'half', dragging: true, live: 430 }],
        ['full', { state: 'maximized' }],
        ['full-dragging', { state: 'maximized', dragging: true, live: 520 }],
      ];
      const found: Record<string, Awaited<ReturnType<typeof edge>>> = {};
      for (const [name, next] of states) {
        await setDock(page, { dragging: false, live: null, ...next });
        found[name] = await edge(page);
        await shot(page, `edge-${name}-390-${theme}`);
      }
      for (const [name, measured] of Object.entries(found)) {
        // One band across the dock's top edge, the same in every state.
        expect(measured.band, `${name}: band`).toEqual({ top: 0, height: 8 });
        expect(measured.bandWidth, `${name}: band width`).toBe(390);
        expect(measured.dockBorderTop, `${name}: no border moves the row`).toBe(
          '0px',
        );
        // The row begins under the band: nothing of it is behind the grip.
        expect(measured.headerTop, `${name}: header`).toBe(0);
        expect(measured.headerHeight, `${name}: header height`).toBe(53);
        expect(measured.grip, `${name}: grip`).toEqual({ top: 2, height: 4 });
        expect(
          measured.titleTop,
          `${name}: the title starts below the band`,
        ).toBeGreaterThanOrEqual(measured.band.top + measured.band.height);
        // Title and subtitle are centred in the 44px row.
        expect(
          Math.abs(measured.linesAbove - measured.linesBelow),
          `${name}: ${measured.linesAbove} above, ${measured.linesBelow} below`,
        ).toBeLessThanOrEqual(1);
        expect(measured.linesAbove, `${name}: room above`).toBeGreaterThan(3);
        // The row's controls keep their 44px, and the band is not over them.
        expect(measured.backTop, `${name}: control top`).toBe(8);
        expect(measured.backHeight, `${name}: control height`).toBe(44);
        expect(measured.backTakesItsTopEdge, `${name}: control hit`).toBe(true);
        expect(measured.stripTakesBand, `${name}: strip hit`).toBe(true);
        // A resting bar must leave visible page controls tappable right to its edge.
        expect(measured.stripTakesAbove, `${name}: reach above`).toBe(
          name !== 'full' && name !== 'collapsed',
        );
        // The band is a surface of its own, and the grip reads on it.
        expect(measured.bandFill, `${name}: band fill`).not.toBe(
          measured.rowFill,
        );
        expect(measured.gripFill, `${name}: grip fill`).not.toBe(
          measured.bandFill,
        );
        // Nothing moves between states: a drag starts from the same geometry.
        expect(measured.titleTop, `${name}: title offset`).toBe(
          found.half.titleTop,
        );
      }
      // Full screen, the band meets the toolbar: no sliver of page between.
      expect(found.full.dockTop).toBe(found.full.toolbarBottom);
      // The collapsed bar is exactly its header.
      expect(found.collapsed.dockHeight).toBe(53);
      // A drag tints the band; the resting states share one fill.
      expect(found.half.bandFill).toBe(found.collapsed.bandFill);
      expect(found.half.bandFill).toBe(found.full.bandFill);
      expect(found['half-dragging'].bandFill).not.toBe(found.half.bandFill);
      expect(found['full-dragging'].bandFill).toBe(
        found['half-dragging'].bandFill,
      );
      // An open dock stands over the page; a full-screen one has none above.
      expect(found.half.dockShadow).not.toBe('none');
      expect(found['full-dragging'].dockShadow).toBe(found.half.dockShadow);
      expect(found.full.dockShadow).toBe('none');

      // Keyboard focus is visible on the band.
      await setDock(page, { state: 'half', dragging: false, live: null });
      await page.keyboard.press('Tab');
      await page.locator('.chat-dock__resize-handle').focus();
      await page.evaluate(() =>
        Promise.all(
          document.getAnimations().map((animation) => animation.finished),
        ),
      );
      const focused = await edge(page);
      expect(focused.bandFill).toBe(found['half-dragging'].bandFill);
      expect(focused.gripFill).toBe(found['half-dragging'].gripFill);
      expect(focused.titleTop).toBe(found.half.titleTop);
      await shot(page, `edge-half-focused-390-${theme}`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

test('at 844x390 a phone held sideways keeps a thinner band clear of the title', async () => {
  const { browser, page, errors } = await open(844, 390, 'dark');
  try {
    for (const state of ['collapsed', 'maximized']) {
      await setDock(page, { state });
      const measured = await edge(page);
      // The compact bar is 44px of controls and a hairline; the band lies
      // over the row's top edge at half its usual height.
      expect(measured.headerHeight, state).toBe(45);
      expect(measured.band, state).toEqual({ top: 0, height: 4 });
      expect(measured.grip, state).toEqual({ top: 1, height: 2 });
      expect(measured.titleTop, state).toBeGreaterThanOrEqual(4);
      expect(
        Math.abs(measured.linesAbove + 4 - measured.linesBelow),
        `${state}: ${measured.linesAbove} + 4 above, ${measured.linesBelow} below`,
      ).toBeLessThanOrEqual(1);
      await shot(page, `edge-${state}-844x390-dark`);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

/** How many distinct colours a screenshot of this viewport band holds. */
async function coloursIn(page: Page, top: number, bottom: number) {
  const image = PNG.sync.read(
    await page.screenshot({
      clip: { x: 0, y: top, width: 390, height: bottom - top },
    }),
  );
  const colours = new Set<number>();
  for (let index = 0; index < image.data.length; index += 4)
    colours.add(image.data.readUInt32BE(index));
  return colours.size;
}

test.each(THEMES)(
  'at 390x844 %s the page under a full-screen dock paints for a drag down, and stays inert',
  async (theme) => {
    const { browser, page, errors } = await open(390, 844, theme);
    try {
      // No picture: whatever paints above the dock is the page itself.
      await setDock(page, { scene: 'none', state: 'maximized' });
      const state = () =>
        page.evaluate(() => {
          const main = document.querySelector<HTMLElement>('#station-main')!;
          const slot = document.querySelector<HTMLElement>(
            '[data-testid="footer-slot"]',
          )!;
          const row = document.querySelector('[data-testid="row-2"]')!;
          return {
            painted: getComputedStyle(main).visibility,
            slotPainted: getComputedStyle(slot).visibility,
            inert: main.inert,
            ariaHidden: main.getAttribute('aria-hidden'),
            rowBottom: row.getBoundingClientRect().bottom,
            dockTop: document
              .querySelector('[data-testid="dock"]')!
              .getBoundingClientRect().top,
            toolbarBottom: document
              .querySelector('[data-testid="toolbar"]')!
              .getBoundingClientRect().bottom,
          };
        });
      const full = await state();
      expect(full).toMatchObject({
        painted: 'hidden',
        slotPainted: 'hidden',
        inert: true,
        ariaHidden: 'true',
      });

      // Dragged down to 520px: 272px of the page is uncovered below the toolbar.
      await setDock(page, { dragging: true, live: 520 });
      const dragging = await state();
      expect(dragging.dockTop).toBe(844 - 520);
      expect(dragging).toMatchObject({
        painted: 'visible',
        slotPainted: 'visible',
        inert: true,
        ariaHidden: 'true',
      });
      // A row of the page is in the uncovered area, and it is drawn there.
      expect(dragging.rowBottom).toBeLessThan(dragging.dockTop);
      expect(
        await coloursIn(
          page,
          dragging.toolbarBottom + 1,
          dragging.dockTop - 40,
        ),
      ).toBeGreaterThan(8);
      await shot(page, `drag-from-full-390-${theme}`);

      // Released back to full screen: covered again.
      await setDock(page, { dragging: false, live: null });
      expect((await state()).painted).toBe('hidden');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

test('at 390x844 the page scrolls its last row clear of the collapsed bar, home indicator included', async () => {
  const { browser, page, errors } = await open(390, 844, 'dark');
  try {
    // A phone with a 24px home indicator: the bar grows by it.
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--safe-bottom', '24px'),
    );
    await setDock(page, { state: 'collapsed' });
    const found = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="scroller"]')!;
      scroller.scrollTop = scroller.scrollHeight;
      const rect = (testId: string) =>
        document
          .querySelector(`[data-testid="${testId}"]`)!
          .getBoundingClientRect();
      return {
        scrolls: scroller.scrollHeight - scroller.clientHeight,
        dockTop: rect('dock').top,
        dockBottom: rect('dock').bottom,
        scrollerBottom: rect('scroller').bottom,
        lastRowBottom: rect('row-14').bottom,
      };
    });
    expect(found.scrolls).toBeGreaterThan(100);
    expect(found.dockBottom).toBe(844);
    expect(found.dockTop).toBe(844 - 53 - 24);
    expect(found.scrollerBottom).toBeLessThanOrEqual(found.dockTop);
    expect(found.lastRowBottom).toBeLessThanOrEqual(found.dockTop);
    await shot(page, 'collapsed-last-row-390-dark');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test.each(THEMES)(
  'at 390x844 %s a row scrolled up to the collapsed bar keeps 4.5:1 under its top edge',
  async (theme) => {
    const { browser, page, errors } = await open(390, 844, theme);
    try {
      for (const scene of ['none', 'coast']) {
        await setDock(page, { scene, strength: 0.65, state: 'collapsed' });
        const names = new Set<string>();
        for (const name of ['title', 'project', 'status', 'time']) {
          // That line of the last row, its foot 4px above the bar's edge:
          // inside the band where a sheet's shadow would fall.
          const found = await page.evaluate((ink) => {
            const element = document.querySelector<HTMLElement>(
              `[data-testid="row-14"] [data-page-ink="${ink}"]`,
            )!;
            const scroller = document.querySelector(
              '[data-testid="scroller"]',
            )!;
            const edge = document
              .querySelector('#chat-dock')!
              .getBoundingClientRect().top;
            const range = document.createRange();
            range.selectNodeContents(element);
            scroller.scrollTop +=
              range.getBoundingClientRect().bottom - (edge - 4);
            const rect = range.getBoundingClientRect();
            // `rgb(r, g, b)` or `color(srgb r g b)`.
            const value = getComputedStyle(element).color;
            const scale = value.startsWith('color(') ? 255 : 1;
            return {
              edge,
              colour: value
                .match(/[\d.]+/g)!
                .slice(0, 3)
                .map((part) => Math.round(Number(part) * scale)),
              left: Math.ceil(rect.left),
              right: Math.floor(rect.right),
              top: Math.max(Math.ceil(rect.top), Math.ceil(edge - 40)),
              bottom: Math.floor(Math.min(rect.bottom, edge)),
            };
          }, name);
          expect(found.bottom, name).toBeGreaterThan(found.top);
          const behind = await pixels(page, NO_PAGE_INK);
          let least = Number.POSITIVE_INFINITY;
          for (let y = found.top; y < found.bottom; y += 1)
            for (let x = found.left; x < found.right; x += 1)
              least = Math.min(
                least,
                contrast(found.colour as Rgb, behind(x, y)),
              );
          names.add(name);
          expect(
            least,
            `${scene}: ${name} under the bar's edge at y ${found.top}-${found.bottom}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(names.size).toBe(4);
        await shot(page, `collapsed-edge-${scene}-390-${theme}`);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

/** Where the sky's stars show: pixels that change when they are taken away. */
async function starPixels(page: Page) {
  const drawn = PNG.sync.read(await page.screenshot());
  const style = await page.addStyleTag({
    content: '.station-sky__stars { display: none !important }',
  });
  const starless = PNG.sync.read(await page.screenshot());
  await style.evaluate((element) => (element as Element).remove());
  const shown: [number, number][] = [];
  for (let index = 0; index < drawn.data.length; index += 4)
    if (
      [0, 1, 2].some(
        (channel) =>
          Math.abs(
            drawn.data[index + channel] - starless.data[index + channel],
          ) > 2,
      )
    )
      shown.push([
        (index / 4) % drawn.width,
        Math.floor(index / 4 / drawn.width),
      ]);
  return shown;
}

test.each([
  [1440, 900],
  [1024, 768],
  [390, 844],
] as const)(
  'at %ix%i the sky’s stars stay in open sky, off the sidebar, the toolbar, the content column and the dock',
  async (width, height) => {
    const { browser, page, errors } = await open(width, height, 'dark');
    try {
      // A window's sidebar beside the page, as App.tsx places it: chrome a
      // scene shows through (visual-css.ts), with the sky's stars behind it.
      const sidebar = width > 768;
      if (sidebar)
        await page.evaluate(() => {
          const aside = document.createElement('aside');
          aside.dataset.surface = 'sidebar';
          aside.dataset.testid = 'sidebar';
          aside.style.cssText = 'flex: none; width: 216px; height: 100%';
          document.querySelector('.app')!.prepend(aside);
        });
      // The stars sit high in the sky and a wide window's page covers its
      // whole width, so only an empty page leaves them open sky.
      if (width >= 1440)
        await page.addStyleTag({
          content: '[data-testid="content"] > * { display: none !important }',
        });
      for (const scene of SCENES) {
        await setDock(page, { scene, strength: 1, state: 'collapsed' });
        const boxes = await page.evaluate(
          (names) =>
            Object.fromEntries(
              names.map((testId) => {
                const rect = document
                  .querySelector(`[data-testid="${testId}"]`)!
                  .getBoundingClientRect();
                return [testId, rect.toJSON() as DOMRect];
              }),
            ),
          sidebar
            ? ['sidebar', 'toolbar', 'content', 'dock']
            : ['toolbar', 'content', 'dock'],
        );
        const shown = await starPixels(page);
        const over = Object.entries(boxes).flatMap(([name, box]) =>
          shown
            .filter(
              ([x, y]) =>
                x >= box.left &&
                x < box.right &&
                y >= box.top &&
                y < box.bottom,
            )
            .map(([x, y]) => `${name} (${x}, ${y})`),
        );
        expect(over.slice(0, 8), scene).toEqual([]);
        // A wide window has open sky below an empty page, and the stars are
        // drawn there; a phone's page spans the window.
        if (width >= 1440) expect(shown.length, scene).toBeGreaterThan(0);
        if (width <= 768) expect(shown.length, scene).toBe(0);
      }
      await shot(page, `stars-${width}x${height}-dark`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

test('centering a desktop row uses the visible space above the inline chat', async () => {
  const { browser, page, errors } = await open(1440, 844, 'light');
  try {
    await setDock(page, { state: 'half', height: 380 });
    const row = page.getByTestId('row-7');
    await row.evaluate((node) =>
      node.scrollIntoView({ block: 'center', behavior: 'instant' }),
    );
    const bounds = await row.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const top = document
        .querySelector('.app-toolbar')!
        .getBoundingClientRect().bottom;
      const bottom = document
        .querySelector('#chat-dock')!
        .getBoundingClientRect().top;
      return {
        above: rect.top - top,
        below: bottom - rect.bottom,
      };
    });
    expect(bounds.above).toBeGreaterThan(0);
    expect(Math.abs(bounds.above - bounds.below)).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
