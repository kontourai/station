import { copyFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import {
  encodeLiveSurfaceRecord,
  LIVE_SURFACE_FRAMES_CONTENT_TYPE,
  type LiveSurfaceControlLease,
} from '@kontourai/station-contracts/live-surface';
import { expect, type Page } from '@playwright/test';
import { installSpeechInput } from './dictation';
import { rejectUnexpectedFixtureRequest, test } from './fixture-audit';

export async function checkLiveConversation(
  page: Page,
  surfaceId: string,
  open: () => Promise<void>,
  theme: 'dark' | 'light',
  width: number,
) {
  const device = surfaceId.startsWith('device:');
  const kind = device ? 'device' : 'browser';
  const source = await page.context().newPage();
  const size = device
    ? { width: 390, height: 780 }
    : { width: 1120, height: 680 };
  await source.setViewportSize(size);
  await source.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  body{margin:0;font:18px system-ui;color:#17243a;background:#f3f6fa}header{background:#1b3147;color:white;padding:22px 6%}main{margin:7%}h1{font-size:30px}p{color:#526479}
  article{background:white;border:1px solid #cfdae4;border-radius:12px;padding:22px;margin-bottom:16px}
  button{font:inherit;background:#116959;color:white;padding:12px 22px;border:0;border-radius:8px}
  </style><header>Field notes</header><main><h1>Weekend trip</h1><p>Saturday · 9:00 AM</p>
  <article>Forest trail</article><article>Lookout point</article><button>Save trip</button></main>`);
  await expect
    .poll(() => source.evaluate(() => window.innerWidth))
    .toBe(size.width);
  const before = await source.screenshot({ scale: 'css' });
  await source.getByRole('button').evaluate((button) => {
    button.textContent = 'Trip saved';
  });
  const after = await source.screenshot({ scale: 'css' });
  const box = await source.getByRole('button').boundingBox();
  if (!box) throw Error('Source button missing');
  const x = Math.round((100 * (box.x + box.width / 2)) / size.width);
  const y = Math.round((100 * (box.y + box.height / 2)) / size.height);
  await source.close();
  const viewer = {
    principal: 'human:local:operator',
    device: 'fixture-device',
  };
  const human = { kind: 'human' as const, ...viewer };
  let lease: LiveSurfaceControlLease = {
    surfaceId,
    epoch: 1,
    holder: human,
    expiresAt: Date.now() + 60000,
  };
  let saved = false;
  let seq = 0;
  const server = createServer((req, res) => {
    if (!req.url?.includes('/frames')) {
      res.writeHead(404).end();
      return;
    }
    const cors = {
      'Access-Control-Allow-Origin': new URL(page.url()).origin,
      'Access-Control-Allow-Credentials': 'true',
    };
    if (req.method === 'OPTIONS') {
      res
        .writeHead(204, {
          ...cors,
          'Access-Control-Allow-Methods': 'GET',
          'Access-Control-Allow-Headers':
            req.headers['access-control-request-headers'] ?? '',
        })
        .end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': LIVE_SURFACE_FRAMES_CONTENT_TYPE,
      ...cors,
      'Cache-Control': 'no-store',
    });
    res.write(
      encodeLiveSurfaceRecord({
        kind: 'state',
        state: {
          surfaceId,
          lease,
          viewer,
          effectiveParams: {
            maxFps: 5,
            quality: 70,
            maxWidth: 1280,
            maxHeight: 1280,
          },
        },
      }),
    );
    const publish = () =>
      res.write(
        encodeLiveSurfaceRecord({
          kind: 'frame',
          header: {
            surfaceId,
            seq: ++seq,
            epoch: lease.epoch,
            codec: 'png',
            ...size,
            deviceScaleFactor: 1,
            capturedAt: Date.now(),
          },
          body: saved ? after : before,
        }),
      );
    publish();
    const timer = setInterval(publish, 200);
    res.once('close', () => clearInterval(timer));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw Error('Frame server unavailable');
    await installSpeechInput(page);
    await page.addInitScript(() => {
      let utterance: SpeechSynthesisUtterance | undefined;
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          speak(item: SpeechSynthesisUtterance) {
            utterance = item;
            document.body.dataset.reply = item.text;
            item.dispatchEvent(new Event('start'));
          },
          cancel() {
            delete document.body.dataset.reply;
            utterance = undefined;
          },
        },
      });
      window.addEventListener('finish-playback', () => {
        const played = utterance;
        window.speechSynthesis.cancel();
        played?.dispatchEvent(new Event('end'));
      });
    });
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.route('**/api/feature-previews', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            'visual-assistance',
            'browser-artifacts',
            'browser-experience',
          ].map((id) => ({ id, enabled: true })),
        },
      }),
    );
    const sourceId = '00000000-0000-4000-8000-000000000001';
    await page.route('**/api/live-surfaces/**', (route) => {
      const url = new URL(route.request().url());
      if (!decodeURIComponent(url.pathname).includes(`/${surfaceId}/`))
        return rejectUnexpectedFixtureRequest(route);
      if (url.pathname.endsWith('/frames'))
        return route.continue({
          url: `http://127.0.0.1:${address.port}${url.pathname}${url.search}`,
        });
      const body = route.request().postDataJSON();
      if (
        url.pathname.endsWith('/lease') &&
        body.action === 'open-input-source'
      )
        return route.fulfill({ json: { success: true, data: { sourceId } } });
      if (
        url.pathname.endsWith('/lease') &&
        body.action === 'close-input-source'
      )
        return route.fulfill({ json: { success: true } });
      if (
        url.pathname.endsWith('/lease') &&
        (body.action === 'release' || body.action === 'claim')
      ) {
        if (body.action === 'release') expect(body.epoch).toBe(lease.epoch);
        lease = {
          ...lease,
          epoch: lease.epoch + 1,
          holder:
            body.action === 'release'
              ? {
                  kind: 'agent',
                  principal: 'agent:fixture',
                  sessionId: 'session',
                }
              : human,
        };
        return route.fulfill({
          json: { success: true, data: { ok: true, lease } },
        });
      }
      if (url.pathname.endsWith('/input') && body.sourceId === sourceId) {
        const down = body.events.find(
          (event: { kind: string; type: string }) =>
            event.kind === 'pointer' && event.type === 'down',
        );
        if (down) {
          expect(down.x).toBeGreaterThanOrEqual(box.x);
          expect(down.x).toBeLessThan(box.x + box.width);
          expect(down.y).toBeGreaterThanOrEqual(box.y);
          expect(down.y).toBeLessThan(box.y + box.height);
          if (lease.holder?.kind === 'agent')
            lease = { ...lease, epoch: lease.epoch + 1, holder: human };
          saved = !saved;
        }
        return route.fulfill({
          json: {
            success: true,
            data: { ok: true, accepted: body.events.length, lease },
          },
        });
      }
      return rejectUnexpectedFixtureRequest(route);
    });
    const requests: { prompt: string; visual: { frames: string[] } }[] = [];
    await page.route('**/invoke', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          success: true,
          response: `${saved ? 'The button now says “Trip saved”.' : 'Choose “Save trip” to save the route.'}\nPOINT ${x} ${y}`,
        },
      });
    });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) =>
      pageErrors.push(error.stack || error.message),
    );
    await open();
    const canvas = page.getByTestId('live-surface-canvas');
    const ask = page.getByRole('button', { name: 'Visual assistance' });
    const screenshot = async (step: string) => {
      const root = `.kontourai/live-view/${page.context().browser()?.browserType().name()}`;
      await mkdir(root, { recursive: true });
      const testInfo = test.info();
      const name = `${kind}-${width}-${theme}-${step}.png`;
      await page.screenshot({
        path: testInfo.outputPath(name),
        animations: 'disabled',
      });
      await copyFile(testInfo.outputPath(name), `${root}/${name}`);
    };
    await expect(ask).toBeVisible();
    await screenshot('before');
    await ask.click();
    await expect(
      page.getByRole('region', { name: 'Share live view' }),
    ).toBeVisible();
    await screenshot('consent');
    await page.getByRole('button', { name: 'Share live view' }).click();
    const bar = page.getByRole('region', { name: 'Live conversation' });
    await expect(bar).toBeVisible();
    await expect(
      bar.getByRole('button', { name: 'End', exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await bar.getByRole('button', { name: 'Speak a question' }).click();
    await expect(bar.getByText('Listening', { exact: true })).toBeVisible();
    const target = async () => {
      const rect = await canvas.boundingBox();
      if (!rect) throw Error('Missing live canvas');
      const scale = Math.min(
        rect.width / size.width,
        rect.height / size.height,
      );
      return {
        x: rect.x + rect.width / 2 + (x / 100 - 0.5) * size.width * scale,
        y: rect.y + rect.height / 2 + (y / 100 - 0.5) * size.height * scale,
      };
    };
    const pixels = () =>
      canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
    const original = await pixels();
    const first = await target();
    await page.mouse.click(first.x, first.y);
    await expect.poll(() => saved).toBe(true);
    await expect.poll(async () => (await pixels()) !== original).toBe(true);
    await bar.getByRole('button', { name: 'Done' }).click();
    const question = bar.getByRole('textbox');
    await expect(question).toHaveValue('the release notes');
    expect(requests).toHaveLength(0);
    const edited = 'What changed when I clicked Save trip?';
    await question.click();
    await expect(question).toBeFocused();
    await question.selectText();
    await page.keyboard.type(edited);
    await expect(question).toHaveValue(edited);
    await bar.getByRole('button', { name: 'Ask', exact: true }).click();
    const marker = page.getByRole('img', { name: 'Suggested location' });
    await expect(marker).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt.endsWith(edited)).toBe(true);
    expect(requests[0]!.visual.frames).toHaveLength(2);
    expect(new Set(requests[0]!.visual.frames).size).toBe(2);
    await expect
      .poll(async () => {
        const point = await target();
        const bounds = await marker.boundingBox();
        if (!bounds) throw Error('No marker');
        return Math.max(
          Math.abs(bounds.x + bounds.width / 2 - point.x),
          Math.abs(bounds.y + bounds.height / 2 - point.y),
        );
      })
      .toBeLessThan(2);
    await screenshot('answer');
    await bar.getByRole('button', { name: 'Conversation options' }).click();
    await page.getByRole('menuitem', { name: 'Recent questions' }).click();
    await expect(bar.getByText(edited)).toBeVisible();
    await bar.getByRole('button', { name: 'Conversation options' }).click();
    await page.getByRole('menuitem', { name: 'Hide history' }).click();
    const bottomDock =
      device && width === 1440 && test.info().project.use.hasTouch;
    const layout = async () => {
      await expect(question).toBeInViewport({ ratio: 1 });
      const picture = await canvas.boundingBox();
      if (!picture) throw Error('Missing live picture');
      expect(picture.height).toBeGreaterThanOrEqual(180);
      expect(picture.width).toBeGreaterThanOrEqual(90);
      if (bottomDock) {
        const stage = await page.locator('.live-surface__stage').boundingBox();
        if (!stage) throw Error('Missing Device stage');
        expect(stage.width - picture.width).toBeLessThanOrEqual(120);
        expect(Math.abs(picture.height - stage.height)).toBeLessThan(1);
        const fullscreen = await page
          .locator('.live-surface__fullscreen')
          .boundingBox();
        if (!fullscreen) throw Error('Missing Full screen control');
        expect(fullscreen.x - picture.x - picture.width).toBeGreaterThanOrEqual(
          3,
        );
      }
      const rows = await bar
        .locator('.view-talk__bar, .view-talk__input')
        .evaluateAll((items) =>
          items.map((row) =>
            [...row.querySelectorAll('button,input')].map((item) => {
              const { x, y, width, height } = item.getBoundingClientRect();
              return {
                x,
                y,
                width,
                height,
                hit: item.contains(
                  document.elementFromPoint(x + width / 2, y + height / 2),
                ),
              };
            }),
          ),
        );
      expect(rows).toHaveLength(2);
      const right = rows.map((row) => {
        const last = row.at(-1)!;
        return last.x + last.width;
      });
      const [status, field] = rows.map((row) => row[0]!);
      const paneWidth = await bar.evaluate((el) => el.clientWidth);
      if (paneWidth < 560) {
        expect(Math.abs(right[0]! - right[1]!)).toBeLessThan(1);
        expect(field!.y - status!.y - status!.height).toBeGreaterThanOrEqual(4);
      } else {
        expect(Math.abs(status!.y - field!.y)).toBeLessThan(1);
        expect(field!.x - right[0]!).toBeGreaterThanOrEqual(4);
      }
      if (device) {
        const handoff = await page
          .getByRole('button', { name: 'Hand back to agent' })
          .boundingBox();
        if (!handoff) throw Error('Missing Device handoff');
        const home = await page
          .getByRole('toolbar', { name: /iPhone/ })
          .getByRole('button', { name: 'Home' })
          .boundingBox();
        if (!home) throw Error('Missing Device Home');
        expect(handoff.height).toBeGreaterThanOrEqual(44);
        expect(
          Math.abs(handoff.y + handoff.height / 2 - home.y - home.height / 2),
        ).toBeLessThan(1);
        expect(home.x - handoff.x - handoff.width).toBeGreaterThanOrEqual(4);
      }
      for (const controls of rows) {
        expect(controls.length).toBeGreaterThan(1);
        for (const [index, control] of controls.entries()) {
          expect(control.hit).toBe(true);
          expect(control.height).toBeGreaterThanOrEqual(44);
          expect(control.width).toBeGreaterThanOrEqual(44);
          if (index > 0) {
            const previous = controls[index - 1]!;
            expect(Math.abs(previous.y - control.y)).toBeLessThan(1);
            expect(Math.abs(previous.height - control.height)).toBeLessThan(1);
            expect(
              control.x - previous.x - previous.width,
            ).toBeGreaterThanOrEqual(4);
          }
        }
      }
    };
    await layout();
    const preferences = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = {
        density: root.dataset.density,
        scale: root.style.getPropertyValue('--st-font-scale'),
      };
      root.dataset.density = 'compact';
      root.style.setProperty('--st-font-scale', '1.25');
      return previous;
    });
    await screenshot('compact');
    await layout();
    if (width === 390) {
      await page.evaluate(() =>
        document.documentElement.style.setProperty('--st-font-scale', '0.9'),
      );
      expect(
        await question.evaluate((el) =>
          parseFloat(getComputedStyle(el).fontSize),
        ),
      ).toBeGreaterThanOrEqual(16);
    }
    await page.evaluate(({ density, scale }) => {
      const root = document.documentElement;
      if (density) root.dataset.density = density;
      else delete root.dataset.density;
      root.style.setProperty('--st-font-scale', scale);
    }, preferences);
    expect(
      await bar.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (!device)
      await page.getByRole('button', { name: /Control options/ }).click();
    await page
      .getByRole(device ? 'button' : 'menuitem', { name: 'Hand back to agent' })
      .click();
    await expect.poll(() => lease.holder?.kind).toBe('agent');
    await expect(bar).toBeVisible();
    if (device) {
      await page.getByRole('button', { name: 'Take control' }).click();
      await expect.poll(() => lease.holder?.kind).toBe('human');
    } else
      await expect(
        page.getByRole('button', { name: /Recent actions/ }),
      ).toBeVisible();
    const current = await target();
    await page.mouse.click(current.x, current.y);
    await expect.poll(() => saved).toBe(false);
    await expect.poll(() => lease.holder?.kind).toBe('human');
    await expect(marker).toHaveCount(0);
    await question.fill('What did I ask you before?');
    await bar.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]!.prompt).toContain(edited);
    await bar.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(marker).toHaveCount(0);
    await expect(question).toHaveCount(0);
    await bar.getByRole('button', { name: 'Resume' }).click();
    await question.click();
    await expect(question).toBeFocused();
    await page.keyboard.type('What is visible?');
    await expect(question).toHaveValue('What is visible?');
    await expect(question).toHaveCSS('outline-style', 'solid');
    await screenshot('focus');
    const ringRight = await question.evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        el.getBoundingClientRect().right +
        parseFloat(style.outlineOffset) +
        parseFloat(style.outlineWidth)
      );
    });
    const send = bar.getByRole('button', { name: 'Ask', exact: true });
    expect(
      (await send.evaluate((el) => el.getBoundingClientRect().left)) -
        ringRight,
    ).toBeGreaterThanOrEqual(4);
    await send.click();
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.prompt).toMatch(/What is visible\?$/);
    expect(requests[2]!.visual.frames).toHaveLength(1);
    await bar.getByRole('button', { name: 'Hands-free' }).click();
    await expect(bar.getByText('Listening', { exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(3);
    await screenshot('voice-consent');
    await bar.getByRole('button', { name: 'Start listening' }).click();
    const listening = bar.getByText('Listening', { exact: true });
    await expect(listening).toBeVisible();
    await expect(bar.getByText('Auto-send', { exact: true })).toBeVisible();
    const recipient = bar
      .getByRole('status')
      .getByText('Station', { exact: true });
    await expect(recipient).toBeVisible();
    expect(
      await recipient.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const controls = bar.locator('.view-talk__controls');
    expect(
      await controls.evaluate((el) => el.clientHeight),
    ).toBeLessThanOrEqual(48);
    const wave = controls.locator('.view-talk__wave i').first();
    await expect(wave).toBeVisible();
    expect(
      await wave.evaluate((el) =>
        Number(getComputedStyle(el).animationIterationCount),
      ),
    ).toBeGreaterThan(1);
    const motion = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = root.dataset.motion;
      root.dataset.motion = 'reduce';
      return previous;
    });
    await expect(wave).toHaveCSS('animation-iteration-count', '1');
    await page.evaluate((previous) => {
      if (previous) document.documentElement.dataset.motion = previous;
      else delete document.documentElement.dataset.motion;
    }, motion);
    await screenshot('talk');
    await page.evaluate(() => window.dispatchEvent(new Event('finish-speech')));
    await expect(bar.getByText('Speaking', { exact: true })).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute(
      'data-reply',
      'Choose “Save trip” to save the route.',
    );
    expect(requests).toHaveLength(4);
    expect(requests[3]!.prompt).toMatch(/the release notes$/);
    await page.evaluate(() =>
      window.dispatchEvent(new Event('finish-playback')),
    );
    await expect(listening).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-speech')));
    await expect(bar.getByText('Speaking', { exact: true })).toBeVisible();
    await bar.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(page.locator('body')).not.toHaveAttribute('data-reply', /.+/);
    await expect(listening).toHaveCount(0);
    expect(requests).toHaveLength(5);
    await bar.getByRole('button', { name: 'End', exact: true }).click();
    await expect(bar).toHaveCount(0);
    await expect(ask).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
