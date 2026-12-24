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
const phone = { kind: 'human', principal: 'me', device: 'phone' } as const;
const desk = { kind: 'human', principal: 'me', device: 'desk' } as const;
const agent = { kind: 'agent', principal: 'me', sessionId: 'run' } as const;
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

function harness() {
  const record = {
    state: 'live',
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  } as BrowserSessionRecord;
  const now: { holder: typeof phone | typeof desk | typeof agent | null } = {
    holder: null,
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
  const fit = new BrowserFit({
    sessions: { getSession: () => structuredClone(record), setViewport },
    holder: () => now.holder as never,
  });
  const take = async (who: typeof phone | typeof desk) => {
    now.holder = who;
    fit.controlTaken(ID, who, OPERATOR);
    await vi.waitFor(() => expect(fit.settled(ID)).toBe(true));
  };
  return { fit, record, now, setViewport, take };
}

describe('BrowserFit', () => {
  test('watching changes nothing; taking control fits that device, the same person’s other one included', async () => {
    const h = harness();
    await h.fit.report(ID, desk, DESK, OPERATOR);
    await h.fit.report(ID, phone, PHONE, OPERATOR);
    h.now.holder = agent;
    await h.fit.report(ID, phone, PHONE, OPERATOR);
    expect(h.setViewport).not.toHaveBeenCalled();
    await h.take(phone);
    expect(h.record.viewport).toEqual(PHONE);
    await h.take(desk);
    expect(h.record.viewport).toEqual(DESK);
  });

  test('the page follows the person in control, and only them', async () => {
    const h = harness();
    await h.fit.report(ID, desk, DESK, OPERATOR);
    await h.fit.report(ID, phone, PHONE, OPERATOR);
    await h.take(phone);
    const turned = { ...PHONE, width: 700, height: 300 };
    await h.fit.report(ID, phone, turned, OPERATOR);
    expect(h.record.viewport).toEqual(turned);
    await h.fit.report(ID, desk, { ...DESK, width: 900 }, OPERATOR);
    expect(h.record.viewport).toEqual(turned);
    // The newest report is the screen an agent's "fit" means.
    expect(h.fit.newestPane(ID)?.width).toBe(900);
  });

  test('several sizes in a row end at the last one', async () => {
    const h = harness();
    h.now.holder = desk;
    await Promise.all(
      [800, 820, 840, 860].map((width) =>
        h.fit.report(ID, desk, { ...DESK, width }, OPERATOR),
      ),
    );
    expect(h.record.viewport.width).toBe(860);
    expect(h.setViewport).toHaveBeenCalledTimes(1);
  });

  test('a size somebody chose stays when control changes, until a person asks for the fit', async () => {
    const h = harness();
    await h.fit.report(ID, phone, PHONE, OPERATOR);
    h.record.fixedSize = 'person';
    await h.take(phone);
    expect(h.setViewport).not.toHaveBeenCalled();
    await h.fit.fitNow(ID, phone, OPERATOR);
    expect(h.record).toMatchObject({ viewport: PHONE });
    expect(h.record.fixedSize).toBeUndefined();
  });

  test('the agent’s size is kept for later only when the person holds control', async () => {
    const h = harness();
    await h.fit.report(ID, desk, DESK, OPERATOR);
    h.now.holder = agent;
    h.record.fixedSize = 'agent';
    await h.fit.fitNow(ID, desk, OPERATOR);
    expect(h.setViewport.mock.lastCall?.[2]).toMatchObject({
      keepAgentSize: false,
    });
    h.record.fixedSize = 'agent';
    h.now.holder = desk;
    await h.fit.fitNow(ID, desk, OPERATOR);
    expect(h.setViewport.mock.lastCall?.[2]).toMatchObject({
      keepAgentSize: true,
    });
  });

  test('nothing is applied for a pane nobody reported, a page that is not live or one forgotten', async () => {
    const h = harness();
    await h.take(phone);
    await h.fit.fitNow(ID, phone, OPERATOR);
    await h.fit.report(ID, desk, DESK, OPERATOR);
    h.record.state = 'needs-reopen';
    await h.take(desk);
    h.record.state = 'live';
    h.fit.forget(ID);
    await h.take(desk);
    expect(h.setViewport).not.toHaveBeenCalled();
    expect(h.fit.newestPane(ID)).toBeUndefined();
  });
});
