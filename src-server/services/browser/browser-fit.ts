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
import type {
  BrowserSessionActor,
  BrowserSessionRegistry,
} from './browser-session-registry.js';

export type HumanViewer = Extract<LiveSurfaceController, { kind: 'human' }>;

export interface BrowserFitOptions {
  sessions: Pick<BrowserSessionRegistry, 'getSession' | 'setViewport'>;
  /** Who holds the session's control now. */
  holder(browserSessionId: string): LiveSurfaceController | null;
  onError?: (message: string, error: unknown) => void;
}

/** A person may have the page open on two devices, each of its own size. */
const viewerKey = (viewer: Pick<HumanViewer, 'principal' | 'device'>) =>
  JSON.stringify([viewer.principal, viewer.device]);

export function sameViewport(a: BrowserViewport, b: BrowserViewport): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.deviceScaleFactor === b.deviceScaleFactor &&
    (a.mobile === true) === (b.mobile === true)
  );
}

export class BrowserFit {
  /** session → viewer → the size of their pane; the newest report is last. */
  private readonly panes = new Map<string, Map<string, BrowserViewport>>();
  /** One size change at a time per session, so the newest one wins. */
  private readonly changes = new Map<string, Promise<void>>();

  constructor(private readonly options: BrowserFitOptions) {}

  /** The size of the pane that reported last, whoever is in control. */
  newestPane(browserSessionId: string): BrowserViewport | undefined {
    return [...(this.panes.get(browserSessionId)?.values() ?? [])].at(-1);
  }

  /** A pane says how big it is; the page follows if its person is in control. */
  async report(
    browserSessionId: string,
    viewer: Pick<HumanViewer, 'principal' | 'device'>,
    viewport: BrowserViewport,
    actor: BrowserSessionActor,
  ): Promise<void> {
    const key = viewerKey(viewer);
    const panes = this.panes.get(browserSessionId) ?? new Map();
    panes.delete(key);
    panes.set(key, { ...viewport });
    this.panes.set(browserSessionId, panes);
    await this.follow(browserSessionId, key, actor);
  }

  /** Control has passed to a person: only now may the page change for them. */
  controlTaken(
    browserSessionId: string,
    viewer: HumanViewer,
    actor: BrowserSessionActor,
  ): void {
    void this.follow(browserSessionId, viewerKey(viewer), actor).catch(
      (error) => this.options.onError?.('the page could not be fitted', error),
    );
  }

  /** A person asks for it: also over a size that was chosen before. */
  fitNow(
    browserSessionId: string,
    viewer: Pick<HumanViewer, 'principal' | 'device'>,
    actor: BrowserSessionActor,
  ): Promise<void> {
    const key = viewerKey(viewer);
    return this.change(browserSessionId, async () => {
      const viewport = this.panes.get(browserSessionId)?.get(key);
      const record = this.options.sessions.getSession(browserSessionId);
      if (!viewport || record?.state !== 'live') return;
      if (!record.fixedSize && sameViewport(record.viewport, viewport)) return;
      await this.options.sessions.setViewport(browserSessionId, viewport, {
        actor,
        chosen: 'fit',
        // Asked for while an agent works, it is meant for the agent too.
        keepAgentSize: this.holds(browserSessionId, key),
      });
    });
  }

  /** Whether no size change is under way (tests). */
  settled(browserSessionId: string): boolean {
    return !this.changes.has(browserSessionId);
  }

  forget(browserSessionId: string): void {
    this.panes.delete(browserSessionId);
  }

  private holds(browserSessionId: string, key: string): boolean {
    const holder = this.options.holder(browserSessionId);
    return holder?.kind === 'human' && viewerKey(holder) === key;
  }

  private follow(
    browserSessionId: string,
    key: string,
    actor: BrowserSessionActor,
  ): Promise<void> {
    return this.change(browserSessionId, async () => {
      const viewport = this.panes.get(browserSessionId)?.get(key);
      const record = this.options.sessions.getSession(browserSessionId);
      if (
        !viewport ||
        record?.state !== 'live' ||
        record.fixedSize ||
        sameViewport(record.viewport, viewport) ||
        !this.holds(browserSessionId, key)
      )
        return;
      await this.options.sessions.setViewport(browserSessionId, viewport, {
        actor,
        chosen: 'fit',
        keepAgentSize: true,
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
