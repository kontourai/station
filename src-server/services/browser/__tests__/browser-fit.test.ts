/**
 * The page fits the pane of the person in control: whose size counts, when
 * it is applied, and what a size chosen on purpose does.
 */
import { describe, expect, test, vi } from 'vitest';
import { BrowserFit } from '../browser-fit.js';
import type { BrowserViewport } from '../browser-host.js';
import type {
  BrowserSessionActor,
  BrowserSessionRecord,
} from '../browser-session-registry.js';

const ID = 'bs_1';
const OPERATOR: BrowserSessionActor = { kind: 'operator' };
const phone = { principal: 'me', device: 'phone', pane: 'phone-pane' };
const desk = { principal: 'me', device: 'desk', pane: 'desk-pane' };
/** A second window of the same browser: one sign-in, two panes. */
const window2 = { ...desk, pane: 'desk-window-2' };
const PHONE: BrowserViewport = {
  width: 350,
  height: 560,
  deviceScaleFactor: 2,
  mobile: true,
};
const DESK: BrowserViewport = {
  width: 1100,
  height: 700,
  deviceScaleFactor: 1,
};
const NARROW = { ...DESK, width: 640 };
const yes = async () => true;
type Viewer = typeof phone;

function harness() {
  const record = {
    state: 'live',
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  } as BrowserSessionRecord;
  const now = {
    holder: null as
      | { kind: 'human'; principal: string; device: string }
      | { kind: 'agent'; principal: string; sessionId: string }
      | null,
    open: new Set(['phone', 'desk']),
    claimable: true,
  };
  const setViewport = vi.fn(
    async (
      _id: string,
      viewport: BrowserViewport,
      options: { chosen: 'fit' | 'person' | 'agent' },
    ) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      record.viewport = { ...viewport };
      if (options.chosen === 'fit') delete record.fixedSize;
      else record.fixedSize = options.chosen;
      return record;
    },
  );
  const hold = (viewer: { principal: string; device?: string }) => {
    now.holder = {
      kind: 'human',
      principal: viewer.principal,
      device: viewer.device!,
    };
    fit.controlTaken(ID, viewer, OPERATOR);
  };
  const fit: BrowserFit = new BrowserFit({
    sessions: { getSession: () => structuredClone(record), setViewport },
    holder: () => now.holder,
    claim: (_id, viewer) => {
      if (now.claimable) hold(viewer);
      return now.claimable;
    },
    watching: (_id, viewer) => now.open.has(viewer.device!),
  });
  const settled = () => vi.waitFor(() => expect(fit.settled(ID)).toBe(true));
  const take = async (viewer: Viewer) => {
    hold(viewer);
    await settled();
  };
  const report = (viewer: Viewer, viewport: BrowserViewport) =>
    fit.report(ID, viewer, viewport, OPERATOR, yes);
  return { fit, record, now, setViewport, take, report, settled };
}

describe('BrowserFit', () => {
  test('watching changes nothing; taking control fits that device, the same person’s other one included', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.report(phone, PHONE);
    h.now.holder = { kind: 'agent', principal: 'me', sessionId: 'run' };
    await h.report(phone, PHONE);
    expect(h.setViewport).not.toHaveBeenCalled();
    await h.take(phone);
    expect(h.record.viewport).toEqual(PHONE);
    await h.take(desk);
    expect(h.record.viewport).toEqual(DESK);
  });

  test('the page follows the person in control, and only them', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.report(phone, PHONE);
    await h.take(phone);
    const turned = { ...PHONE, width: 700, height: 300 };
    await h.report(phone, turned);
    expect(h.record.viewport).toEqual(turned);
    await h.report(desk, NARROW);
    expect(h.record.viewport).toEqual(turned);
  });

  test('of two windows of one browser, only the one that took control decides', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.take(desk);
    expect(h.fit.followedPane(ID)).toBe('desk-pane');
    // The second window opens, and is dragged narrower: it only watches.
    await h.report(window2, NARROW);
    await h.report(window2, { ...NARROW, width: 500 });
    expect(h.record.viewport).toEqual(DESK);
    expect(h.fit.followedPane(ID)).toBe('desk-pane');
    // Pressed there, that window is the one.
    await h.fit.fitNow(ID, window2, OPERATOR, yes);
    expect(h.record.viewport.width).toBe(500);
    expect(h.fit.followedPane(ID)).toBe('desk-window-2');
    await h.report(desk, { ...DESK, width: 1000 });
    expect(h.record.viewport.width).toBe(500);
  });

  test.each([
    ['named before control passes', 'named'],
    ['named after it', 'claimed'],
  ])(
    'two windows, control taken the ordinary way: the window it is taken in decides, %s',
    async (_when, first) => {
      const h = harness();
      await h.report(desk, DESK);
      await h.report(window2, NARROW);
      await h.take(desk);
      expect(h.record.viewport).toEqual(NARROW);
      // Another device had it in between, so taking it back is a new claim.
      await h.report(phone, PHONE);
      await h.take(phone);
      const name = () => h.fit.report(ID, desk, DESK, OPERATOR, yes, true);
      if (first === 'named') await name();
      await h.take(desk);
      if (first === 'claimed') await name();
      expect(h.record.viewport).toEqual(DESK);
      expect(h.fit.followedPane(ID)).toBe('desk-pane');
      // The other window only watches again, and naming one gives no control.
      await h.report(window2, { ...NARROW, width: 500 });
      await h.fit.report(ID, phone, PHONE, OPERATOR, yes, true);
      expect(h.record.viewport).toEqual(DESK);
      expect(h.now.holder).toMatchObject({ device: 'desk' });
    },
  );

  test('naming the window keeps a size somebody chose', async () => {
    const h = harness();
    h.record.fixedSize = 'agent';
    await h.fit.report(ID, desk, DESK, OPERATOR, yes, true);
    await h.take(desk);
    expect(h.setViewport).not.toHaveBeenCalled();
  });

  test('a closed pane decides nothing: opened again at another width, the new one counts', async () => {
    const h = harness();
    await h.fit.report(ID, desk, DESK, OPERATOR, yes, true);
    await h.take(desk);
    await h.take(phone);
    h.fit.closed(ID, desk);
    expect(h.fit.newestPane(ID)).toBeUndefined();
    await h.report(window2, NARROW);
    await h.take(desk);
    expect(h.record.viewport).toEqual(NARROW);
    // Closed while in control: the next pane that speaks is the one.
    h.fit.closed(ID, window2);
    expect(h.fit.followedPane(ID)).toBeUndefined();
    await h.report({ ...desk, pane: 'desk-again' }, DESK);
    expect(h.record.viewport).toEqual(DESK);
  });

  test('opening a page fits it without taking control, and not over somebody who has it', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.fit.fitOpened(ID, desk, OPERATOR, yes);
    expect(h.record.viewport).toEqual(DESK);
    expect(h.now.holder).toBeNull();
    // The agent asked right after opening is in control: its page stays.
    const taken = harness();
    taken.now.holder = { kind: 'agent', principal: 'me', sessionId: 'run' };
    await taken.report(desk, DESK);
    await taken.fit.fitOpened(ID, desk, OPERATOR, yes);
    expect(taken.setViewport).not.toHaveBeenCalled();
    expect(taken.now.holder).toMatchObject({ kind: 'agent' });
  });

  test('two people who open one page together do not make it jump: the first pane counts, once', async () => {
    const h = harness();
    const other = { principal: 'casey', device: 'laptop', pane: 'casey-pane' };
    const LAPTOP = { ...DESK, width: 900 };
    const opens = async (viewer: Viewer, viewport: BrowserViewport) => {
      await h.report(viewer, viewport);
      await h.fit.fitOpened(ID, viewer, OPERATOR, yes);
    };
    await Promise.all([opens(desk, DESK), opens(other, LAPTOP)]);
    await h.settled();
    expect(h.setViewport).toHaveBeenCalledTimes(1);
    expect(h.record.viewport).toEqual(DESK);
    // Neither pane moves it afterwards, until somebody takes control.
    await h.report(desk, NARROW);
    await opens(other, { ...LAPTOP, width: 880 });
    expect(h.setViewport).toHaveBeenCalledTimes(1);
    expect(h.now.holder).toBeNull();
    await h.take(other);
    expect(h.record.viewport.width).toBe(880);
  });

  test('a preset takes control first and is the only size applied; without control or the right, nothing is', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.report(phone, PHONE);
    await h.take(phone);
    h.setViewport.mockClear();
    const preset = { width: 820, height: 1180, deviceScaleFactor: 2 };
    let holderThen: unknown;
    h.setViewport.mockImplementationOnce(async (_id, viewport) => {
      holderThen = h.now.holder;
      h.record.viewport = { ...viewport };
      h.record.fixedSize = 'person';
      return h.record;
    });
    await h.fit.choose(ID, desk, preset, OPERATOR, yes, 7);
    await h.settled();
    expect(holderThen).toMatchObject({ kind: 'human', device: 'desk' });
    expect(h.setViewport.mock.calls).toEqual([
      [ID, preset, { actor: OPERATOR, chosen: 'person', generation: 7 }],
    ]);
    await h.fit.choose(ID, phone, DESK, OPERATOR, async () => false);
    expect(h.now.holder).toMatchObject({ device: 'desk' });
    h.now.claimable = false;
    await expect(
      h.fit.choose(ID, phone, DESK, OPERATOR, yes),
    ).rejects.toMatchObject({ code: 'control-refused' });
    expect(h.setViewport).toHaveBeenCalledTimes(1);
  });

  test('several sizes in a row end at the last one', async () => {
    const h = harness();
    await h.take(desk);
    await Promise.all(
      [800, 820, 840, 860].map((width) => h.report(desk, { ...DESK, width })),
    );
    expect(h.record.viewport.width).toBe(860);
    expect(h.setViewport).toHaveBeenCalledTimes(1);
  });

  test('Fit to my screen takes control from whoever has it, and ends a chosen size', async () => {
    const h = harness();
    await h.report(phone, PHONE);
    await h.report(desk, DESK);
    h.record.fixedSize = 'person';
    await h.take(phone);
    // A size somebody chose stays when control changes.
    expect(h.setViewport).not.toHaveBeenCalled();
    await h.fit.fitNow(ID, desk, OPERATOR, yes);
    expect(h.now.holder).toMatchObject({ kind: 'human', device: 'desk' });
    expect(h.record.viewport).toEqual(DESK);
    expect(h.record.fixedSize).toBeUndefined();
  });

  test('without control there is no fit', async () => {
    const h = harness();
    await h.report(desk, DESK);
    h.now.claimable = false;
    await expect(h.fit.fitNow(ID, desk, OPERATOR, yes)).rejects.toMatchObject({
      code: 'control-refused',
    });
    expect(h.setViewport).not.toHaveBeenCalled();
  });

  test('it is asked again before control passes and before the size is applied', async () => {
    const h = harness();
    await h.report(desk, DESK);
    await h.fit.fitNow(ID, desk, OPERATOR, async () => false);
    expect(h.now.holder).toBeNull();
    let asked = 0;
    await h.fit.fitNow(ID, desk, OPERATOR, async () => {
      asked += 1;
      return asked === 1;
    });
    await h.settled();
    expect(h.now.holder).toMatchObject({ device: 'desk' });
    await h.take(phone);
    await h.fit.report(ID, phone, PHONE, OPERATOR, async () => false);
    expect(h.setViewport).not.toHaveBeenCalled();
  });

  test('an agent’s fit means the newest pane that is still open', async () => {
    const h = harness();
    expect(h.fit.newestPane(ID)).toBeUndefined();
    await h.report(phone, PHONE);
    await h.report(desk, DESK);
    expect(h.fit.newestPane(ID)).toEqual(DESK);
    h.now.open.delete('desk');
    expect(h.fit.newestPane(ID)).toEqual(PHONE);
    h.now.open.clear();
    expect(h.fit.newestPane(ID)).toBeUndefined();
  });

  test('nothing is applied for a pane nobody reported, a page that is not live or one forgotten', async () => {
    const h = harness();
    await h.take(phone);
    await h.fit.fitNow(ID, phone, OPERATOR, yes);
    await h.report(desk, DESK);
    h.record.state = 'needs-reopen';
    await h.take(desk);
    h.record.state = 'live';
    h.fit.forget(ID);
    await h.take(desk);
    expect(h.setViewport).not.toHaveBeenCalled();
    expect(h.fit.newestPane(ID)).toBeUndefined();
  });

  test('a size change that fails does not hold up the next one', async () => {
    const h = harness();
    await h.take(desk);
    h.setViewport.mockRejectedValueOnce(new Error('the page is busy'));
    await expect(h.report(desk, DESK)).rejects.toThrow('busy');
    await h.report(desk, NARROW);
    expect(h.record.viewport).toEqual(NARROW);
  });
});
