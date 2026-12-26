/**
 * The page fits the screen of the person in control.
 *
 * A session is one page with one size for everybody. Each pane says how big
 * it is; the page takes the size of the pane whose person takes control, and
 * follows it while they hold control. Watching changes nothing.
 *
 * A size somebody chose (`fixedSize`: a preset, a rotation, an agent's
 * resize) stays until a person asks for the page to fit again.
 */
import type { LiveSurfaceController } from '@kontourai/station-contracts/live-surface';
import type { BrowserViewport } from './browser-host.js';
import {
  type BrowserSessionActor,
  BrowserSessionError,
  type BrowserSessionRegistry,
} from './browser-session-registry.js';

type HumanViewer = Pick<
  Extract<LiveSurfaceController, { kind: 'human' }>,
  'principal' | 'device'
>;

/** One pane of a person: they may have two windows open in one browser. */
export interface BrowserPaneViewer extends HumanViewer {
  /** Made by the pane when it opens. */
  pane: string;
}

/** Asked again right before a size is applied. */
type StillAllowed = () => Promise<boolean>;

export interface BrowserFitOptions {
  sessions: Pick<BrowserSessionRegistry, 'getSession' | 'setViewport'>;
  /** Who holds the session's control now. */
  holder(browserSessionId: string): LiveSurfaceController | null;
  /** Give this person control, from whoever has it. False if they can't. */
  claim(browserSessionId: string, viewer: HumanViewer): boolean;
  /** Whether this device has the page's picture open now. */
  watching(browserSessionId: string, viewer: HumanViewer): boolean;
  onError?: (message: string, error: unknown) => void;
}

interface Pane {
  viewer: BrowserPaneViewer;
  viewport: BrowserViewport;
}

const deviceKey = ({ principal, device }: HumanViewer) =>
  JSON.stringify([principal, device]);
const paneKey = (viewer: BrowserPaneViewer) =>
  JSON.stringify([viewer.principal, viewer.device, viewer.pane]);

export function sameViewport(a: BrowserViewport, b: BrowserViewport): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.deviceScaleFactor === b.deviceScaleFactor &&
    (a.mobile === true) === (b.mobile === true)
  );
}

export class BrowserFit {
  /** session → pane → its size; the newest report is last. */
  private readonly panes = new Map<string, Map<string, Pane>>();
  /** session → device → the pane that person used last to take control. */
  private readonly used = new Map<string, Map<string, string>>();
  /** session → the pane its page follows while that person is in control. */
  private readonly followed = new Map<string, string>();
  /** Sessions that got the size of the pane that opened them. */
  private readonly opened = new Set<string>();
  /** The session a call below takes control of: it sets the size itself. */
  private claiming: string | undefined;
  /** One size change at a time per session, so the newest one wins. */
  private readonly changes = new Map<string, Promise<void>>();

  constructor(private readonly options: BrowserFitOptions) {}

  /** The pane the page follows now, by the id it gave itself. */
  followedPane(browserSessionId: string): string | undefined {
    const pane = this.followedOf(browserSessionId);
    return pane && this.holds(browserSessionId, pane.viewer)
      ? pane.viewer.pane
      : undefined;
  }

  /** The newest pane somebody still has open: the screen an agent may fit. */
  newestPane(browserSessionId: string): BrowserViewport | undefined {
    return this.of(browserSessionId)
      .filter(({ viewer }) => this.options.watching(browserSessionId, viewer))
      .at(-1)?.viewport;
  }

  /**
   * A pane says how big it is; the page follows if it is the followed one.
   * `using`: its person is taking control in this pane, by whatever way. That
   * and the claim travel apart, so either may arrive first.
   */
  async report(
    browserSessionId: string,
    viewer: BrowserPaneViewer,
    viewport: BrowserViewport,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
    using = false,
  ): Promise<void> {
    const key = paneKey(viewer);
    const panes = this.panes.get(browserSessionId) ?? new Map<string, Pane>();
    panes.delete(key);
    panes.set(key, { viewer: { ...viewer }, viewport: { ...viewport } });
    this.panes.set(browserSessionId, panes);
    if (using) this.use(browserSessionId, viewer);
    // In control without a pane yet: this is the first to say how big it is.
    if (
      this.holds(browserSessionId, viewer) &&
      (using || !this.followedPane(browserSessionId))
    )
      this.followed.set(browserSessionId, key);
    if (this.followed.get(browserSessionId) === key)
      await this.follow(browserSessionId, actor, allowed);
  }

  /** A pane was closed: its size counts for nothing any more. */
  closed(browserSessionId: string, viewer: BrowserPaneViewer): void {
    const key = paneKey(viewer);
    this.panes.get(browserSessionId)?.delete(key);
    const used = this.used.get(browserSessionId);
    if (used?.get(deviceKey(viewer)) === key) used.delete(deviceKey(viewer));
    if (this.followed.get(browserSessionId) === key)
      this.followed.delete(browserSessionId);
  }

  /** Control has passed to a person: only now may the page change for them. */
  controlTaken(
    browserSessionId: string,
    viewer: HumanViewer,
    actor: BrowserSessionActor,
  ): void {
    if (this.claiming === browserSessionId) return;
    const device = deviceKey(viewer);
    const used = this.used.get(browserSessionId)?.get(device);
    const theirs = this.of(browserSessionId).filter(
      (pane) => deviceKey(pane.viewer) === device,
    );
    const pane =
      theirs.find((candidate) => paneKey(candidate.viewer) === used) ??
      theirs.at(-1);
    if (!pane) {
      this.followed.delete(browserSessionId);
      return;
    }
    this.followed.set(browserSessionId, paneKey(pane.viewer));
    void this.follow(browserSessionId, actor, async () => true).catch((error) =>
      this.options.onError?.('the page could not be fitted', error),
    );
  }

  /**
   * "Fit to my screen": this pane's person takes control, and the page fits
   * this pane, also over a size that was chosen before.
   */
  async fitNow(
    browserSessionId: string,
    viewer: BrowserPaneViewer,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
  ): Promise<void> {
    const key = paneKey(viewer);
    if (!this.panes.get(browserSessionId)?.has(key)) return;
    if (!(await allowed())) return;
    this.take(browserSessionId, viewer);
    this.use(browserSessionId, viewer);
    this.followed.set(browserSessionId, key);
    await this.fitTo(browserSessionId, key, actor, allowed);
  }

  /**
   * A page this pane has just opened starts at the pane's size. Its person
   * does not take control by that, so their agent can use the page at once;
   * if somebody already does, the page stays as it is. Of two who open one
   * page together the first counts, or it would jump between their screens.
   */
  async fitOpened(
    browserSessionId: string,
    viewer: BrowserPaneViewer,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
  ): Promise<void> {
    if (this.opened.has(browserSessionId)) return;
    this.opened.add(browserSessionId);
    await this.fitTo(
      browserSessionId,
      paneKey(viewer),
      actor,
      async () =>
        this.options.holder(browserSessionId) === null && (await allowed()),
    );
  }

  /** A person chose a size: they take control first, and the size stays. */
  async choose(
    browserSessionId: string,
    viewer: HumanViewer,
    viewport: BrowserViewport,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
    generation?: number,
  ): Promise<void> {
    if (!(await allowed())) return;
    this.take(browserSessionId, viewer);
    await this.change(browserSessionId, async () => {
      if (!(await allowed())) return;
      await this.options.sessions.setViewport(browserSessionId, viewport, {
        actor,
        chosen: 'person',
        ...(generation === undefined ? {} : { generation }),
      });
    });
  }

  /** Whether no size change is under way (tests). */
  settled(browserSessionId: string): boolean {
    return !this.changes.has(browserSessionId);
  }

  forget(browserSessionId: string): void {
    this.panes.delete(browserSessionId);
    this.used.delete(browserSessionId);
    this.opened.delete(browserSessionId);
    this.followed.delete(browserSessionId);
  }

  /** Take control without the page following by itself. */
  private take(browserSessionId: string, viewer: HumanViewer): void {
    this.claiming = browserSessionId;
    let claimed: boolean;
    try {
      claimed = this.options.claim(browserSessionId, viewer);
    } finally {
      this.claiming = undefined;
    }
    if (!claimed)
      throw new BrowserSessionError(
        'control-refused',
        'Control of the page could not be taken.',
      );
  }

  private use(browserSessionId: string, viewer: BrowserPaneViewer): void {
    const used = this.used.get(browserSessionId) ?? new Map<string, string>();
    used.set(deviceKey(viewer), paneKey(viewer));
    this.used.set(browserSessionId, used);
  }

  /** Fit the page to this pane, over a chosen size too. */
  private fitTo(
    browserSessionId: string,
    key: string,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
  ): Promise<void> {
    return this.change(browserSessionId, async () => {
      const viewport = this.panes.get(browserSessionId)?.get(key)?.viewport;
      const record = this.options.sessions.getSession(browserSessionId);
      if (!viewport || record?.state !== 'live') return;
      if (!record.fixedSize && sameViewport(record.viewport, viewport)) return;
      if (!(await allowed())) return;
      await this.options.sessions.setViewport(browserSessionId, viewport, {
        actor,
        chosen: 'fit',
      });
    });
  }

  private of(browserSessionId: string): Pane[] {
    return [...(this.panes.get(browserSessionId)?.values() ?? [])];
  }

  private followedOf(browserSessionId: string): Pane | undefined {
    const key = this.followed.get(browserSessionId);
    return key ? this.panes.get(browserSessionId)?.get(key) : undefined;
  }

  private holds(browserSessionId: string, viewer: HumanViewer): boolean {
    const holder = this.options.holder(browserSessionId);
    return holder?.kind === 'human' && deviceKey(holder) === deviceKey(viewer);
  }

  private follow(
    browserSessionId: string,
    actor: BrowserSessionActor,
    allowed: StillAllowed,
  ): Promise<void> {
    return this.change(browserSessionId, async () => {
      const pane = this.followedOf(browserSessionId);
      const record = this.options.sessions.getSession(browserSessionId);
      if (
        !pane ||
        record?.state !== 'live' ||
        record.fixedSize ||
        sameViewport(record.viewport, pane.viewport) ||
        !this.holds(browserSessionId, pane.viewer) ||
        !(await allowed())
      )
        return;
      await this.options.sessions.setViewport(browserSessionId, pane.viewport, {
        actor,
        chosen: 'fit',
      });
    });
  }

  private change(
    browserSessionId: string,
    run: () => Promise<void>,
  ): Promise<void> {
    const before = this.changes.get(browserSessionId) ?? Promise.resolve();
    const mine = before.catch(() => {}).then(run);
    this.changes.set(browserSessionId, mine);
    void mine
      .catch(() => {})
      .then(() => {
        if (this.changes.get(browserSessionId) === mine)
          this.changes.delete(browserSessionId);
      });
    return mine;
  }
}
