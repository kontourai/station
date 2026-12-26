import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type BrowserHost,
  type CdpTransport,
  createLocalBrowserHostResolver,
} from '../browser-host.js';
import {
  BROWSER_SESSION_HISTORY_LIMIT,
  type BrowserSessionActor,
  BrowserSessionError,
  BrowserSessionRegistry,
  browserProfileDir,
  browserProfileFor,
  browserViewportProblem,
  redactBrowserUrl,
} from '../browser-session-registry.js';

const OPERATOR: BrowserSessionActor = { kind: 'operator' };
const AGENT: BrowserSessionActor = {
  kind: 'agent',
  principalId: 'agent-principal',
  sessionId: 'agent-session-1',
};

/** A fake host: one per launch, like the real single-use Chromium host. */
interface Holds {
  /** Read at call time: the gate openTarget / Page.navigate waits on. */
  open?: () => Promise<void> | undefined;
  navigate?: () => Promise<void> | undefined;
}

function fakeHost(id: number, holds: Holds = {}) {
  const exitListeners = new Set<(reason: string) => void>();
  const sent: Array<{ method: string; params?: object; sessionId?: string }> =
    [];
  let targetSeq = 0;
  let closed: ((targetId: string) => void) | undefined;
  let popup: Parameters<NonNullable<BrowserHost['onPopup']>>[0] | undefined;
  let title:
    | Parameters<NonNullable<BrowserHost['onTitleChanged']>>[0]
    | undefined;
  const cdp: CdpTransport = {
    async send<R>(method: string, params?: object, sessionId?: string) {
      sent.push({ method, params, sessionId });
      if (method === 'Page.navigate') await holds.navigate?.();
      return {} as R;
    },
    on: () => () => {},
    close: async () => {},
    closed: new Promise(() => {}),
  };
  const host = {
    kind: 'server-chromium' as const,
    profileDirs: [] as string[],
    closedTargets: [] as string[],
    shutdown: vi.fn(async () => {}),
    async openTarget(p: { profileDir: string }) {
      host.profileDirs.push(p.profileDir);
      await holds.open?.();
      targetSeq += 1;
      return {
        targetId: `H${id}-T${targetSeq}`,
        cdpSessionId: `H${id}-S${targetSeq}`,
      };
    },
    cdp: () => cdp,
    async closeTarget(targetId: string) {
      host.closedTargets.push(targetId);
    },
    onTargetClosed(fn: (targetId: string) => void) {
      closed = fn;
      return () => {
        closed = undefined;
      };
    },
    emitClosed: (targetId: string) => closed?.(targetId),
    onPopup(fn: NonNullable<typeof popup>) {
      popup = fn;
      return () => {
        popup = undefined;
      };
    },
    emitPopup: (opener: string, targetId: string, url: string) =>
      popup?.(opener, { targetId, cdpSessionId: `S-${targetId}` }, url),
    onTitleChanged(fn: NonNullable<typeof title>) {
      title = fn;
      return () => {
        title = undefined;
      };
    },
    emitTitle: (target: string, value: string) => title?.(target, value),
    onExit(fn: (reason: string) => void) {
      exitListeners.add(fn);
      return () => exitListeners.delete(fn);
    },
    crash(reason = 'browser process exited (signal SIGKILL)') {
      for (const fn of [...exitListeners]) fn(reason);
    },
    sent,
  } satisfies BrowserHost & Record<string, unknown>;
  return host;
}

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

function harness(
  options: {
    stationHome?: string;
    idleShutdownMs?: number;
    holds?: Holds;
    experience?: { enabled: boolean };
    projectExists?: (projectId: string) => boolean;
  } = {},
) {
  const stationHome =
    options.stationHome ?? mkdtempSync(join(tmpdir(), 'station-browser-reg-'));
  if (!options.stationHome) homes.push(stationHome);
  const hosts: Array<ReturnType<typeof fakeHost>> = [];
  let ids = 0;
  const registry = new BrowserSessionRegistry({
    stationHome,
    experienceEnabled: () => options.experience?.enabled ?? true,
    idleShutdownMs: options.idleShutdownMs ?? 1_000,
    ...(options.projectExists ? { projectExists: options.projectExists } : {}),
    hostResolver: createLocalBrowserHostResolver(() => {
      const host = fakeHost(hosts.length + 1, options.holds);
      hosts.push(host);
      return host;
    }),
    newId: () => `bs_${++ids}`,
  });
  return { registry, hosts, stationHome };
}

describe('BrowserSessionRegistry', () => {
  test('zoom changes only the selected target and follows its nominal viewport', async () => {
    const { registry, hosts } = harness();
    const first = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    const second = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    const next = await registry.setZoom(first.browserSessionId, 0.5, {
      generation: first.generation,
      actor: OPERATOR,
      guard: () => {},
    });
    expect(next.viewport).toEqual(first.viewport);
    expect(next.zoomFactor).toBe(0.5);
    expect(registry.getSession(second.browserSessionId)?.zoomFactor ?? 1).toBe(
      1,
    );
    expect(hosts[0]!.sent).toContainEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      params: {
        width: first.viewport.width * 2,
        height: first.viewport.height * 2,
        deviceScaleFactor: first.viewport.deviceScaleFactor,
        mobile: false,
      },
      sessionId: 'H1-S1',
    });
    await registry.setViewport(
      first.browserSessionId,
      { width: 600, height: 400, deviceScaleFactor: 1 },
      { actor: OPERATOR, generation: first.generation, chosen: 'person' },
    );
    expect(hosts[0]!.sent).toContainEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false },
      sessionId: 'H1-S1',
    });
    await expect(
      registry.setZoom(first.browserSessionId, 0.25, {
        actor: OPERATOR,
        guard: () => {},
      }),
    ).rejects.toMatchObject({ code: 'invalid-zoom' });
    await registry.shutdown();
  });
  test('a page that follows a pane is one line in the history, however often its size changes', async () => {
    const { registry } = harness();
    const { browserSessionId: id } = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com/',
      actor: OPERATOR,
    });
    const size = (
      width: number,
      chosen: 'fit' | 'person' = 'fit',
      actor:
        | typeof OPERATOR
        | { kind: 'project-admin'; principalId: string } = OPERATOR,
    ) =>
      registry.setViewport(
        id,
        { width, height: 600, deviceScaleFactor: 1 },
        { actor, chosen },
      );
    for (let width = 500; width < 760; width += 1) await size(width);
    const sizes = () =>
      registry
        .getSession(id)!
        .history.entries.filter((entry) => entry.kind === 'viewport-changed')
        .map((entry) => entry.detail);
    expect(sizes()).toEqual(['759x600@1 to fit']);
    // Who opened the page is still known; an agent's close goes by it.
    expect(registry.getSession(id)!.history.entries[0]?.kind).toBe('created');
    // A choice, and another person's fit, are lines of their own.
    await size(800, 'person');
    await size(700);
    await size(650, 'fit', { kind: 'project-admin', principalId: 'casey' });
    await size(640, 'fit', { kind: 'project-admin', principalId: 'casey' });
    expect(sizes()).toEqual([
      '759x600@1 to fit',
      '800x600@1',
      '700x600@1 to fit',
      '640x600@1 to fit',
    ]);
    await registry.shutdown();
  });

  test('turning Browser experience off refuses zoom and appearance, drops zoom on the next viewport change and both on reopen, and turning it on again restores control', async () => {
    const experience = { enabled: true };
    const { registry, hosts } = harness({ experience });
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com',
      actor: OPERATOR,
    });
    const id = session.browserSessionId;
    const control = { actor: OPERATOR, guard: () => {} };
    await registry.setZoom(id, 1.5, control);
    await registry.setColorScheme(id, 'dark', control);
    expect(registry.getSession(id)).toMatchObject({
      zoomFactor: 1.5,
      colorScheme: 'dark',
    });

    experience.enabled = false;
    await expect(registry.setZoom(id, 1, control)).rejects.toMatchObject({
      code: 'feature-preview-disabled',
    });
    await expect(
      registry.setColorScheme(id, 'light', control),
    ).rejects.toMatchObject({ code: 'feature-preview-disabled' });
    hosts[0]!.sent.length = 0;
    await registry.setViewport(
      id,
      { width: 600, height: 400, deviceScaleFactor: 1 },
      { actor: OPERATOR, generation: session.generation, chosen: 'person' },
    );
    // The nominal size, not 600/1.5 x 400/1.5: the earlier zoom is gone.
    expect(hosts[0]!.sent).toContainEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: 600, height: 400, deviceScaleFactor: 1, mobile: false },
      sessionId: 'H1-S1',
    });
    expect(registry.getSession(id)?.zoomFactor).toBeUndefined();

    // Tab recovery while off: the reopened page gets no earlier appearance.
    hosts[0]!.crash();
    const reopened = await registry.reopenSession(id, OPERATOR);
    expect(reopened).toMatchObject({ state: 'live', generation: 2 });
    expect(reopened.colorScheme).toBeUndefined();
    expect(reopened.zoomFactor).toBeUndefined();
    expect(
      hosts[1]!.sent.filter((m) => m.method === 'Emulation.setEmulatedMedia'),
    ).toEqual([]);

    experience.enabled = true;
    const zoomed = await registry.setZoom(id, 0.75, control);
    expect(zoomed).toMatchObject({ zoomFactor: 0.75, generation: 2 });
    await registry.shutdown();
  });

  test('a title observed while the first navigation is in flight is kept', async () => {
    const hostsRef: Array<ReturnType<typeof fakeHost>> = [];
    const { registry, hosts } = harness({
      holds: {
        navigate: async () => {
          hostsRef[0]?.emitTitle('H1-T1', 'Example Domain');
        },
      },
    });
    const pending = registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com/',
      actor: OPERATOR,
    });
    // The host exists once openTarget has run; navigate is called after.
    await vi.waitFor(() => expect(hosts.length).toBe(1));
    hostsRef.push(hosts[0]!);
    const session = await pending;
    expect(registry.getSession(session.browserSessionId)?.title).toBe(
      'Example Domain',
    );
    await registry.shutdown();
  });

  test.each([
    ['a size a person chose', 'person'],
    ['a size an agent chose', 'agent'],
    ['a page that follows its pane', undefined],
  ] as const)(
    'a new tab opens like the page it came from: %s',
    async (_what, chosen) => {
      const { registry, hosts } = harness();
      const { browserSessionId } = await registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'https://example.com/',
        actor: OPERATOR,
      });
      const viewport = { width: 820, height: 1180, deviceScaleFactor: 2 };
      await registry.setViewport(browserSessionId, viewport, {
        actor: OPERATOR,
        chosen: chosen ?? 'fit',
      });
      hosts[0]!.emitPopup('H1-T1', 'POPUP', 'https://example.com/next');
      const tab = registry
        .listSessions()
        .find((entry) => entry.openerBrowserSessionId === browserSessionId)!;
      const opened = registry.getSession(tab.browserSessionId)!;
      expect(opened.viewport).toEqual(viewport);
      expect(opened.fixedSize).toBe(chosen);
      await registry.shutdown();
    },
  );

  test('popup adoption creates a separate session, preserves the opener target, and retires listeners on host exit', async () => {
    const { registry, hosts } = harness();
    const opener = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      threadId: 'thread-1',
      url: 'https://example.com/',
      actor: OPERATOR,
    });
    const host = hosts[0]!;
    expect(
      host.emitPopup(
        'H1-T1',
        'POPUP',
        'https://example.com/submit?secret=value',
      ),
    ).toBe(true);
    const sessions = registry.listSessions(
      (entry) => entry.projectId === 'alpha',
    );
    const adopted = sessions.find(
      (entry) => entry.openerBrowserSessionId === opener.browserSessionId,
    )!;
    expect(adopted).toMatchObject({
      projectId: opener.projectId,
      threadId: opener.threadId,
      principalKey: opener.principalKey,
      generation: opener.generation,
      state: 'live',
    });
    expect(adopted.url).not.toContain('secret=value');
    expect(registry.liveTarget(opener.browserSessionId)?.target.targetId).toBe(
      'H1-T1',
    );
    expect(registry.liveTarget(adopted.browserSessionId)?.target.targetId).toBe(
      'POPUP',
    );
    host.emitTitle('POPUP', 'Observed popup');
    expect(registry.getSession(adopted.browserSessionId)?.title).toBe(
      'Observed popup',
    );
    host.crash();
    expect(
      host.emitPopup('H1-T1', 'STALE', 'https://example.com/'),
    ).toBeUndefined();
    expect(registry.getSession(opener.browserSessionId)?.state).toBe(
      'needs-reopen',
    );
    await registry.shutdown();
  });

  describe('the chat of a page and of the pages it opened', () => {
    /** A page a person opened, and a way to open windows from a page. */
    const family = async () => {
      const h = harness();
      const { registry } = h;
      const { browserSessionId: page } = await registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'https://example.com/',
        actor: OPERATOR,
      });
      const host = h.hosts[0]!;
      const opens = (opener: string, target: string) => {
        const before = new Set(
          registry.listSessions().map((entry) => entry.browserSessionId),
        );
        expect(host.emitPopup(opener, target, 'https://example.com/')).toBe(
          true,
        );
        return registry
          .listSessions()
          .find((entry) => !before.has(entry.browserSessionId))!
          .browserSessionId;
      };
      const chats = (...ids: string[]) =>
        ids.map((id) => registry.getSession(id)?.threadId);
      return { ...h, page, host, opens, chats, first: 'H1-T1' };
    };

    test('letting a chat use a page leaves the tabs that were already open alone; the ones it opens afterwards join', async () => {
      const h = await family();
      const earlier = h.opens(h.first, 'EARLIER');
      const earliersOwn = h.opens('EARLIER', 'EARLIER-2');
      const { total } = h.registry.getSession(earlier)!.history;
      h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
      expect(h.chats(h.page, earlier, earliersOwn)).toEqual([
        'conv-1',
        undefined,
        undefined,
      ]);
      const later = h.opens(h.first, 'LATER');
      expect(h.chats(later)).toEqual(['conv-1']);
      expect(h.registry.getSession(earlier)?.history.total).toBe(total);

      h.registry.setSessionChat(h.page, null, OPERATOR);
      expect(h.chats(h.page, earlier, earliersOwn, later)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      await h.registry.shutdown();
    });

    test('taking a page back reaches a page whose opener has closed itself', async () => {
      const h = await family();
      h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
      const signIn = h.opens(h.first, 'SIGN-IN');
      const third = h.opens('SIGN-IN', 'THIRD');
      h.host.emitClosed('SIGN-IN');
      expect(h.registry.getSession(signIn)?.state).toBe('closed');
      expect(h.chats(h.page, third)).toEqual(['conv-1', 'conv-1']);

      h.registry.setSessionChat(h.page, null, OPERATOR);
      expect(h.chats(h.page, third)).toEqual([undefined, undefined]);
      expect(
        h.registry.listSessions(
          (entry) => entry.state !== 'closed' && entry.threadId === 'conv-1',
        ),
      ).toEqual([]);
      // What has closed keeps its record as it was.
      expect(h.chats(signIn)).toEqual(['conv-1']);
      await h.registry.shutdown();
    });

    test('a page taken back while the disk refuses is free at once, says it is unsaved, and is stored as soon as the disk allows', async () => {
      const h = await family();
      h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
      const later = h.opens(h.first, 'LATER');
      const file = join(h.stationHome, 'browser', 'sessions.json');
      const stored = () =>
        (
          JSON.parse(readFileSync(file, 'utf8')) as {
            sessions: Array<{ browserSessionId: string; threadId?: string }>;
          }
        ).sessions
          .filter((s) => [h.page, later].includes(s.browserSessionId))
          .map((s) => s.threadId);
      expect(stored()).toEqual(['conv-1', 'conv-1']);
      expect(h.registry.chatUnsaved(h.page)).toBe(false);

      vi.useFakeTimers();
      try {
        // A folder in the file's place: every save fails, whoever runs this.
        renameSync(file, `${file}.kept`);
        mkdirSync(join(file, 'in-the-way'), { recursive: true });
        const answer = h.registry.setSessionChat(h.page, null, OPERATOR);
        expect(answer.threadId).toBeUndefined();
        expect(h.chats(h.page, later)).toEqual([undefined, undefined]);
        expect([h.page, later].map((id) => h.registry.chatUnsaved(id))).toEqual(
          [true, true],
        );
        await vi.advanceTimersByTimeAsync(12_000);
        expect(h.registry.chatUnsaved(h.page)).toBe(true);

        rmSync(file, { recursive: true });
        renameSync(`${file}.kept`, file);
        expect(stored()).toEqual(['conv-1', 'conv-1']);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(stored()).toEqual([undefined, undefined]);
        expect([h.page, later].map((id) => h.registry.chatUnsaved(id))).toEqual(
          [false, false],
        );
      } finally {
        vi.useRealTimers();
      }
      await h.registry.shutdown();
    });

    test('once Station stops, a refused save is not tried again: the file is the next one’s', async () => {
      const h = await family();
      const file = join(h.stationHome, 'browser', 'sessions.json');
      vi.useFakeTimers();
      try {
        renameSync(file, `${file}.kept`);
        mkdirSync(join(file, 'in-the-way'), { recursive: true });
        h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
        await h.registry.shutdown();
        rmSync(file, { recursive: true });
        writeFileSync(file, 'the next one’s');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(readFileSync(file, 'utf8')).toBe('the next one’s');
      } finally {
        vi.useRealTimers();
      }
    });

    test.each(['too old', 'one too many'])(
      'and also once the closed ones are no longer kept, being %s',
      async (why) => {
        const h = await family();
        h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
        const signIn = h.opens(h.first, 'SIGN-IN');
        const second = h.opens('SIGN-IN', 'SECOND');
        const third = h.opens('SECOND', 'THIRD');
        h.host.emitClosed('SIGN-IN');
        h.host.emitClosed('SECOND');
        await h.registry.shutdown();
        const file = join(h.stationHome, 'browser', 'sessions.json');
        const stored = JSON.parse(readFileSync(file, 'utf8')) as {
          sessions: Array<{
            browserSessionId: string;
            state: string;
            updatedAt: string;
          }>;
        };
        const closed = stored.sessions.filter(
          ({ state }) => state === 'closed',
        );
        for (const entry of closed)
          entry.updatedAt =
            why === 'too old'
              ? '2020-01-01T00:00:00.000Z'
              : new Date(Date.now() - 60_000).toISOString();
        // Enough newer ones that the list has no room for these two.
        if (why === 'one too many')
          for (let n = 0; n < 498; n += 1)
            stored.sessions.push({
              ...closed[0]!,
              browserSessionId: `bs_other_${n}`,
              updatedAt: new Date().toISOString(),
            });
        writeFileSync(file, JSON.stringify(stored));
        if (why === 'one too many')
          await harness({ stationHome: h.stationHome }).registry.shutdown();

        const { registry } = harness({ stationHome: h.stationHome });
        expect(registry.getSession(signIn)).toBeUndefined();
        expect(registry.getSession(second)).toBeUndefined();
        expect(registry.getSession(third)?.threadId).toBe('conv-1');
        registry.setSessionChat(h.page, null, OPERATOR);
        expect(registry.getSession(third)?.threadId).toBeUndefined();
        await registry.shutdown();
      },
    );

    test('from one chat to another, the pages that shared the old one follow; one that is somebody else’s stays, and whoever hears of one change finds all made', async () => {
      const h = await family();
      h.registry.setSessionChat(h.page, 'conv-1', OPERATOR);
      const shared = h.opens(h.first, 'P1');
      const sharedToo = h.opens('P1', 'P2');
      const given = h.opens(h.first, 'P3');
      h.registry.setSessionChat(given, 'conv-3', OPERATOR);
      const all = [h.page, shared, sharedToo, given];
      const heard: unknown[] = [];
      const off = h.registry.onSessionChange(() => heard.push(h.chats(...all)));

      h.registry.setSessionChat(h.page, 'conv-2', OPERATOR);
      const moved = ['conv-2', 'conv-2', 'conv-2', 'conv-3'];
      expect(heard).toEqual([moved, moved, moved]);
      heard.length = 0;
      h.registry.setSessionChat(h.page, null, OPERATOR);
      const taken = [undefined, undefined, undefined, 'conv-3'];
      expect(heard).toEqual([taken, taken, taken]);
      off();
      // Each says so in its own history.
      for (const id of [h.page, shared, sharedToo])
        expect(
          h.registry
            .getSession(id)!
            .history.entries.slice(-2)
            .map((entry) => entry.kind),
        ).toEqual(['chat-allowed', 'chat-removed']);
      await h.registry.shutdown();
    });
  });

  test('creates a live session in the Project profile and navigates it', async () => {
    const { registry, hosts, stationHome } = harness();
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      threadId: 'thread-1',
      url: 'localhost:5173',
      actor: OPERATOR,
    });
    expect(session).toMatchObject({
      browserSessionId: 'bs_1',
      projectId: 'alpha',
      projectSlug: 'alpha',
      threadId: 'thread-1',
      url: 'http://localhost:5173/',
      generation: 1,
      hostKind: 'server-chromium',
      principalKey: 'operator',
      reach: 'operator',
      profileRef: browserProfileFor('alpha', OPERATOR)?.profileRef,
      state: 'live',
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    });
    expect(hosts[0]?.profileDirs).toEqual([
      browserProfileDir(
        stationHome,
        browserProfileFor('alpha', OPERATOR)!.profileRef,
      ),
    ]);
    expect(hosts[0]?.sent).toContainEqual({
      method: 'Page.navigate',
      params: { url: 'http://localhost:5173/' },
      sessionId: 'H1-S1',
    });
  });

  test('one browser process per Project profile, several targets in it', async () => {
    const { registry, hosts } = harness();
    await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.createSession({
      projectId: 'beta',
      projectSlug: 'beta',
      url: 'about:blank',
      actor: OPERATOR,
    });
    expect(hosts).toHaveLength(2);
    expect(hosts[0]?.profileDirs).toHaveLength(2);
  });

  test('refuses out-of-scope URLs, bad Project ids and bad viewports before launching anything', async () => {
    const { registry, hosts } = harness();
    await expect(
      registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'file:///etc/passwd',
        actor: OPERATOR,
      }),
    ).rejects.toMatchObject({
      code: 'url-not-allowed',
      detail: { urlRejection: 'unsupported-scheme' },
    });
    for (const projectId of ['..', '../x', 'a/b', '', '.hidden']) {
      await expect(
        registry.createSession({
          projectId,
          projectSlug: projectId,
          url: 'about:blank',
          actor: OPERATOR,
        }),
      ).rejects.toMatchObject({ code: 'invalid-project' });
    }
    await expect(
      registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'about:blank',
        viewport: { width: 99999, height: 10, deviceScaleFactor: 1 },
        actor: OPERATOR,
      }),
    ).rejects.toMatchObject({ code: 'invalid-viewport' });
    expect(hosts).toEqual([]);
    expect(registry.listSessions()).toEqual([]);
  });

  test('viewport bounds are inclusive: 100..4096 and 0.5..4 (#3304)', async () => {
    const { registry } = harness();
    const open = (viewport: {
      width: number;
      height: number;
      deviceScaleFactor: number;
    }) =>
      registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'about:blank',
        viewport,
        actor: OPERATOR,
      });
    const ok = { width: 400, height: 400, deviceScaleFactor: 1 };
    const accepted = [
      { ...ok, width: 100 },
      { ...ok, width: 4096 },
      { ...ok, height: 100 },
      { ...ok, height: 4096 },
      { ...ok, deviceScaleFactor: 0.5 },
      { ...ok, deviceScaleFactor: 4 },
    ];
    const refused = [
      { ...ok, width: 99 },
      { ...ok, width: 4097 },
      { ...ok, height: 99 },
      { ...ok, height: 4097 },
      { ...ok, deviceScaleFactor: 0.49 },
      { ...ok, deviceScaleFactor: 4.01 },
    ];
    for (const viewport of accepted) {
      await expect(
        open(viewport),
        JSON.stringify(viewport),
      ).resolves.toBeDefined();
    }
    for (const viewport of refused) {
      await expect(
        open(viewport),
        JSON.stringify(viewport),
      ).rejects.toMatchObject({
        code: 'invalid-viewport',
      });
    }
  });

  test('an unknown viewport key is echoed capped (#3304)', () => {
    const problem = browserViewportProblem({
      width: 400,
      height: 400,
      deviceScaleFactor: 1,
      ['k'.repeat(500)]: 1,
    });
    expect(problem).toBe(
      `viewport.${'k'.repeat(64)}... is not a viewport field`,
    );
  });

  test('a crash marks sessions needs-reopen; reopening bumps the generation and stale references fail', async () => {
    const { registry, hosts } = harness();
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com',
      actor: OPERATOR,
    });
    expect(session.generation).toBe(1);
    hosts[0]?.crash();
    expect(registry.getSession(session.browserSessionId)).toMatchObject({
      state: 'needs-reopen',
      endReason: 'host-exited',
      generation: 1,
    });
    await expect(
      registry.navigate(session.browserSessionId, 'https://example.org', {
        actor: AGENT,
      }),
    ).rejects.toMatchObject({ code: 'not-live' });
    const reopened = await registry.reopenSession(
      session.browserSessionId,
      OPERATOR,
    );
    expect(reopened).toMatchObject({ state: 'live', generation: 2 });
    expect(hosts).toHaveLength(2);
    // The reopened session lands on its last URL in the NEW browser.
    expect(hosts[1]?.sent).toContainEqual({
      method: 'Page.navigate',
      params: { url: 'https://example.com/' },
      sessionId: 'H2-S1',
    });
    const stale = await registry
      .navigate(session.browserSessionId, 'https://example.org', {
        generation: 1,
        actor: AGENT,
      })
      .catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(BrowserSessionError);
    expect(stale).toMatchObject({
      code: 'stale-generation',
      detail: { generation: 2 },
    });
    const fresh = await registry.navigate(
      session.browserSessionId,
      'https://example.org',
      {
        generation: 2,
        actor: AGENT,
      },
    );
    expect(fresh.session.url).toBe('https://example.org/');
  });

  test('closing the last session shuts the browser down after the idle delay', async () => {
    vi.useFakeTimers();
    const { registry, hosts } = harness({ idleShutdownMs: 5_000 });
    const a = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    const b = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.closeSession(a.browserSessionId, OPERATOR);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hosts[0]?.shutdown).not.toHaveBeenCalled();
    await registry.closeSession(b.browserSessionId, OPERATOR);
    expect(hosts[0]?.closedTargets).toEqual(['H1-T1', 'H1-T2']);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(hosts[0]?.shutdown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hosts[0]?.shutdown).toHaveBeenCalledTimes(1);
    expect(registry.hasRunningHost('alpha')).toBe(false);
    expect(registry.getSession(b.browserSessionId)).toMatchObject({
      state: 'closed',
    });
  });

  test('a new session during the idle delay keeps the browser', async () => {
    vi.useFakeTimers();
    const { registry, hosts } = harness({ idleShutdownMs: 5_000 });
    const a = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.closeSession(a.browserSessionId, OPERATOR);
    await vi.advanceTimersByTimeAsync(2_000);
    await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hosts[0]?.shutdown).not.toHaveBeenCalled();
    expect(hosts).toHaveLength(1);
  });

  test('server stop shuts every browser down and refuses new work', async () => {
    const { registry, hosts } = harness();
    const a = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.createSession({
      projectId: 'beta',
      projectSlug: 'beta',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.shutdown();
    for (const host of hosts) expect(host.shutdown).toHaveBeenCalledTimes(1);
    expect(registry.getSession(a.browserSessionId)).toMatchObject({
      state: 'needs-reopen',
      endReason: 'server-stopped',
    });
    await expect(
      registry.createSession({
        projectId: 'alpha',
        projectSlug: 'alpha',
        url: 'about:blank',
        actor: OPERATOR,
      }),
    ).rejects.toMatchObject({ code: 'stopped' });
  });

  test('a restart never resurrects a session as live, and generations keep growing', async () => {
    const first = harness();
    const live = await first.registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com',
      actor: OPERATOR,
    });
    const closed = await first.registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await first.registry.closeSession(closed.browserSessionId, OPERATOR);
    // Simulate the server dying WITHOUT a graceful shutdown.
    const second = harness({ stationHome: first.stationHome });
    expect(second.registry.getSession(live.browserSessionId)).toMatchObject({
      state: 'needs-reopen',
      endReason: 'server-restarted',
      generation: 1,
      url: 'https://example.com/',
    });
    expect(second.registry.getSession(closed.browserSessionId)).toMatchObject({
      state: 'closed',
    });
    expect(second.registry.hasRunningHost('alpha')).toBe(false);
    expect(second.hosts).toEqual([]);
    await expect(
      second.registry.navigate(live.browserSessionId, 'https://example.org', {
        generation: 1,
        actor: AGENT,
      }),
    ).rejects.toMatchObject({ code: 'not-live' });
    const reopened = await second.registry.reopenSession(
      live.browserSessionId,
      OPERATOR,
    );
    expect(reopened.generation).toBe(2);
  });

  test('an unreadable store starts empty and cannot let an old generation match', async () => {
    const stationHome = mkdtempSync(join(tmpdir(), 'station-browser-reg-'));
    homes.push(stationHome);
    mkdirSync(join(stationHome, 'browser'), { recursive: true });
    writeFileSync(join(stationHome, 'browser', 'sessions.json'), '{not json');
    const { registry } = harness({ stationHome });
    expect(registry.listSessions()).toEqual([]);
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    expect(session.generation).toBeGreaterThan(1_000_000);
    const stored = JSON.parse(
      readFileSync(join(stationHome, 'browser', 'sessions.json'), 'utf8'),
    );
    expect(stored.generations[browserProfileFor('alpha', OPERATOR)!.key]).toBe(
      session.generation,
    );
  });

  test('persisted records hold no live state after a clean shutdown either', async () => {
    const { registry, stationHome } = harness();
    await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await registry.shutdown();
    const stored = JSON.parse(
      readFileSync(join(stationHome, 'browser', 'sessions.json'), 'utf8'),
    ) as { sessions: Array<{ state: string }> };
    expect(stored.sessions.map((s) => s.state)).toEqual(['needs-reopen']);
  });

  test('records an attributed, append-only action history for every session (D6)', async () => {
    const { registry, hosts } = harness();
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com',
      actor: AGENT,
    });
    await registry.navigate(session.browserSessionId, 'https://example.org', {
      actor: AGENT,
    });
    await expect(
      registry.navigate(session.browserSessionId, 'file:///etc/passwd', {
        actor: AGENT,
      }),
    ).rejects.toMatchObject({ code: 'url-not-allowed' });
    hosts[0]?.crash('browser process exited (code none, signal SIGKILL)');
    await registry.reopenSession(session.browserSessionId, OPERATOR);
    await registry.closeSession(session.browserSessionId, {
      kind: 'project-admin',
      principalId: 'p-1',
    });
    const history = registry.getSession(session.browserSessionId)?.history;
    expect(history?.total).toBe(6);
    expect(
      history?.entries.map((e) => [
        e.seq,
        e.kind,
        e.actor.kind,
        e.url ?? e.detail ?? null,
        e.generation,
      ]),
    ).toEqual([
      [1, 'created', 'agent', 'https://example.com/', 1],
      [2, 'navigated', 'agent', 'https://example.org/', 1],
      [3, 'navigation-refused', 'agent', 'unsupported-scheme', 1],
      [
        4,
        'host-exited',
        'system',
        'browser process exited (code none, signal SIGKILL)',
        1,
      ],
      [5, 'reopened', 'operator', 'https://example.org/', 2],
      [6, 'closed', 'project-admin', null, 2],
    ]);
  });

  test('history is bounded, and the drop is counted rather than silent', async () => {
    const { registry } = harness();
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: AGENT,
    });
    for (let i = 0; i < BROWSER_SESSION_HISTORY_LIMIT + 10; i += 1) {
      await registry.navigate(
        session.browserSessionId,
        `https://example.com/${i}`,
        { actor: AGENT },
      );
    }
    const history = registry.getSession(session.browserSessionId)?.history;
    expect(history?.entries).toHaveLength(BROWSER_SESSION_HISTORY_LIMIT);
    expect(history?.total).toBe(BROWSER_SESSION_HISTORY_LIMIT + 11);
    expect(history?.entries.at(-1)?.url).toBe(
      `https://example.com/${BROWSER_SESSION_HISTORY_LIMIT + 9}`,
    );
    expect(history?.entries[0]?.seq).toBe(12);
  });

  test('every session stays listed, with a history summary, in any state', async () => {
    const { registry, hosts } = harness();
    const live = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: AGENT,
    });
    const crashed = await registry.createSession({
      projectId: 'beta',
      projectSlug: 'beta',
      url: 'about:blank',
      actor: AGENT,
    });
    const closed = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: AGENT,
    });
    await registry.closeSession(closed.browserSessionId, OPERATOR);
    hosts[1]?.crash();
    for (let i = 0; i < 8; i += 1)
      await registry.navigate(
        live.browserSessionId,
        `https://example.com/${i}`,
        { actor: AGENT },
      );
    const listed = registry.listSessions();
    expect(listed.map((s) => [s.browserSessionId, s.state]).sort()).toEqual(
      [
        [live.browserSessionId, 'live'],
        [crashed.browserSessionId, 'needs-reopen'],
        [closed.browserSessionId, 'closed'],
      ].sort(),
    );
    const summary = listed.find(
      (s) => s.browserSessionId === live.browserSessionId,
    );
    expect(summary?.history.total).toBe(9);
    expect(summary?.history.entries).toHaveLength(5);
    expect(summary?.history.omittedFromSummary).toBe(4);
    expect(
      registry
        .listSessions((s) => s.projectId === 'beta')
        .map((s) => s.browserSessionId),
    ).toEqual([crashed.browserSessionId]);
  });

  test('a restart appends a server-restarted action to sessions it demotes', async () => {
    const first = harness();
    const live = await first.registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: AGENT,
    });
    const second = harness({ stationHome: first.stationHome });
    const history = second.registry.getSession(live.browserSessionId)?.history;
    expect(history?.entries.map((e) => e.kind)).toEqual([
      'created',
      'server-restarted',
    ]);
  });

  test('D7: profiles are per (Project ID, principal): operator and each admin get their own', async () => {
    const { registry, hosts, stationHome } = harness();
    const ADMIN_A: BrowserSessionActor = {
      kind: 'project-admin',
      principalId: 'a',
    };
    const ADMIN_B: BrowserSessionActor = {
      kind: 'project-admin',
      principalId: 'b',
    };
    const op = await registry.createSession({
      projectId: 'p-1',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    const a = await registry.createSession({
      projectId: 'p-1',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: ADMIN_A,
    });
    const b = await registry.createSession({
      projectId: 'p-1',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: ADMIN_B,
    });
    expect(hosts).toHaveLength(3);
    expect(new Set([op.profileRef, a.profileRef, b.profileRef]).size).toBe(3);
    expect([op, a, b].map((s) => [s.principalKey, s.reach])).toEqual([
      ['operator', 'operator'],
      ['principal:a', 'project'],
      ['principal:b', 'project'],
    ]);
    // The directory never contains the slug or the raw ids.
    for (const ref of [op.profileRef, a.profileRef, b.profileRef]) {
      expect(ref).toMatch(/^browser\/profiles\/[0-9a-f]{32}\/[0-9a-f]{32}$/);
      expect(browserProfileDir(stationHome, ref).startsWith(stationHome)).toBe(
        true,
      );
    }
    expect(registry.hasRunningHost('p-1', 'principal:a')).toBe(true);
  });

  test('D7 / review S5: the profile follows the canonical Project ID, not the slug', async () => {
    const { registry, hosts } = harness();
    const before = await registry.createSession({
      projectId: 'p-1',
      projectSlug: 'old-slug',
      url: 'about:blank',
      actor: OPERATOR,
    });
    const renamed = await registry.createSession({
      projectId: 'p-1',
      projectSlug: 'new-slug',
      url: 'about:blank',
      actor: OPERATOR,
    });
    expect(renamed.profileRef).toBe(before.profileRef);
    expect(hosts).toHaveLength(1);
    // A different Project that later takes the old slug gets a fresh profile.
    const reused = await registry.createSession({
      projectId: 'p-2',
      projectSlug: 'old-slug',
      url: 'about:blank',
      actor: OPERATOR,
    });
    expect(reused.profileRef).not.toBe(before.profileRef);
    expect(hosts).toHaveLength(2);
  });

  test('a caller that cannot own a profile is refused', async () => {
    const { registry, hosts } = harness();
    await expect(
      registry.createSession({
        projectId: 'p-1',
        projectSlug: 'alpha',
        url: 'about:blank',
        actor: { kind: 'system' },
      }),
    ).rejects.toMatchObject({ code: 'invalid-actor' });
    await expect(
      registry.createSession({
        projectId: 'p-1',
        projectSlug: 'alpha',
        url: 'about:blank',
        actor: { kind: 'agent', sessionId: 's' },
      }),
    ).rejects.toMatchObject({ code: 'invalid-actor' });
    expect(hosts).toEqual([]);
  });

  test('review S4: list summaries drop query strings and fragments; the single view keeps them', async () => {
    const { registry } = harness();
    const session = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com/cb?code=SECRET#token=T',
      actor: OPERATOR,
    });
    const [summary] = registry.listSessions();
    expect(summary?.url).toBe('https://example.com/cb');
    expect(summary?.history.entries.map((e) => e.url)).toEqual([
      'https://example.com/cb',
    ]);
    expect(JSON.stringify(summary)).not.toContain('SECRET');
    expect(registry.getSession(session.browserSessionId)?.url).toBe(
      'https://example.com/cb?code=SECRET#token=T',
    );
    expect(redactBrowserUrl('about:blank')).toBe('about:blank');
  });

  test('concurrency: parallel creates for one profile share one launch', async () => {
    const { registry, hosts } = harness();
    await Promise.all(
      Array.from({ length: 5 }, () =>
        registry.createSession({
          projectId: 'alpha',
          projectSlug: 'alpha',
          url: 'about:blank',
          actor: OPERATOR,
        }),
      ),
    );
    expect(hosts).toHaveLength(1);
    expect(hosts[0]?.profileDirs).toHaveLength(5);
  });

  test('concurrency: a session closed while its target is opening never loads its URL', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { registry, hosts } = harness({ holds: { open: () => gate } });
    const pending = registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com/private',
      actor: OPERATOR,
    });
    await new Promise((r) => setTimeout(r, 0));
    const host = hosts[0]!;
    const [opening] = registry.listSessions();
    expect(opening?.state).toBe('opening');
    expect(
      (await registry.closeSession(opening!.browserSessionId, OPERATOR)).state,
    ).toBe('closed');
    release();
    const result = await pending;
    expect(result.state).toBe('closed');
    expect(host.closedTargets).toEqual(['H1-T1']);
    // The closed session's page was never navigated.
    expect(host.sent.filter((c) => c.method === 'Page.navigate')).toEqual([]);
    expect(
      registry
        .getSession(result.browserSessionId)
        ?.history.entries.map((e) => e.kind),
    ).toEqual(['created', 'closed']);
  });

  test('concurrency: a session closed during its first navigation does not become live', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { registry, hosts } = harness({ holds: { navigate: () => gate } });
    const pending = registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'https://example.com/',
      actor: OPERATOR,
    });
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    const [opening] = registry.listSessions();
    await registry.closeSession(opening!.browserSessionId, OPERATOR);
    release();
    const result = await pending;
    expect(result.state).toBe('closed');
    expect(hosts[0]?.closedTargets).toEqual(['H1-T1']);
  });

  test('concurrency: closing another session during an open does not shut the browser down under it', async () => {
    let gate: Promise<void> | undefined;
    let release!: () => void;
    const { registry, hosts } = harness({
      idleShutdownMs: 1,
      holds: { open: () => gate },
    });
    const first = await registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    gate = new Promise<void>((r) => {
      release = r;
    });
    const second = registry.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: 'about:blank',
      actor: OPERATOR,
    });
    await new Promise((r) => setTimeout(r, 0));
    // The browser has no live target now, but one is being opened on it.
    await registry.closeSession(first.browserSessionId, OPERATOR);
    await new Promise((r) => setTimeout(r, 20));
    expect(hosts[0]?.shutdown).not.toHaveBeenCalled();
    release();
    expect((await second).state).toBe('live');
    expect(hosts).toHaveLength(1);
    expect(registry.hasRunningHost('alpha')).toBe(true);
  });

  test('a restart demotes `opening` records too, never loading them as live', async () => {
    const stationHome = mkdtempSync(join(tmpdir(), 'station-browser-reg-'));
    homes.push(stationHome);
    const profile = browserProfileFor('alpha', OPERATOR)!;
    mkdirSync(join(stationHome, 'browser'), { recursive: true });
    const at = new Date().toISOString();
    writeFileSync(
      join(stationHome, 'browser', 'sessions.json'),
      JSON.stringify({
        version: 2,
        generations: { [profile.key]: 3 },
        sessions: [
          {
            browserSessionId: 'bs_opening',
            projectId: 'alpha',
            projectSlug: 'alpha',
            principalKey: 'operator',
            reach: 'operator',
            url: 'about:blank',
            viewport: { width: 800, height: 600, deviceScaleFactor: 1 },
            generation: 3,
            hostKind: 'server-chromium',
            profileRef: profile.profileRef,
            state: 'opening',
            createdAt: at,
            updatedAt: at,
            history: { entries: [], total: 0 },
          },
        ],
      }),
    );
    const { registry } = harness({ stationHome });
    expect(registry.getSession('bs_opening')).toMatchObject({
      state: 'needs-reopen',
      endReason: 'server-restarted',
    });
    const reopened = await registry.reopenSession('bs_opening', OPERATOR);
    expect(reopened.generation).toBe(4);
  });
});

describe('removing a Project', () => {
  const ADMIN: BrowserSessionActor = {
    kind: 'project-admin',
    principalId: 'person-2',
  };
  const open = (
    registry: BrowserSessionRegistry,
    projectId: string,
    actor: BrowserSessionActor,
  ) =>
    registry.createSession({
      projectId,
      projectSlug: projectId,
      url: 'https://example.com/account',
      actor,
    });
  /** What a real browser leaves in a profile. */
  const signIn = (
    stationHome: string,
    projectId: string,
    actor: BrowserSessionActor,
  ) => {
    const dir = browserProfileDir(
      stationHome,
      browserProfileFor(projectId, actor)!.profileRef,
    );
    mkdirSync(join(dir, 'Default'), { recursive: true });
    writeFileSync(join(dir, 'Default', 'Cookies'), 'signed in');
    return dir;
  };

  test('closes every person’s browser and deletes their logins, and only there', async () => {
    const { registry, hosts, stationHome } = harness();
    const mine = await open(registry, 'alpha', OPERATOR);
    const theirs = await open(registry, 'alpha', ADMIN);
    // A Project whose id starts the same is another Project.
    const other = await open(registry, 'alpha-2', OPERATOR);
    const gone = [
      signIn(stationHome, 'alpha', OPERATOR),
      signIn(stationHome, 'alpha', ADMIN),
    ];
    const kept = signIn(stationHome, 'alpha-2', OPERATOR);
    const told: string[] = [];
    registry.onSessionChange((record) =>
      told.push(`${record.browserSessionId} ${record.state}`),
    );

    await registry.removeProjectProfiles('alpha');

    expect(gone.map((dir) => existsSync(dir))).toEqual([false, false]);
    expect(existsSync(join(kept, 'Default', 'Cookies'))).toBe(true);
    expect(told).toEqual([
      `${mine.browserSessionId} closed`,
      `${theirs.browserSessionId} closed`,
    ]);
    expect(hosts.map((host) => host.shutdown.mock.calls.length)).toEqual([
      1, 1, 0,
    ]);
    expect(registry.listSessions().map((s) => s.browserSessionId)).toEqual([
      other.browserSessionId,
    ]);
    const stored = readFileSync(
      join(stationHome, 'browser', 'sessions.json'),
      'utf8',
    );
    expect(stored).not.toContain(mine.browserSessionId);
    expect(Object.keys(JSON.parse(stored).generations)).toEqual([
      'alpha-2\u001foperator',
    ]);
  });

  test('with a chat using the Browser and the disk refusing, the deletion says so, and what else was unsaved is still saved', async () => {
    const { registry, stationHome } = harness();
    const used = await open(registry, 'alpha', OPERATOR);
    const other = await open(registry, 'beta', OPERATOR);
    registry.setSessionChat(used.browserSessionId, 'conv-1', OPERATOR);
    registry.setSessionChat(other.browserSessionId, 'conv-2', OPERATOR);
    const dir = signIn(stationHome, 'alpha', OPERATOR);
    const file = join(stationHome, 'browser', 'sessions.json');
    const stored = () =>
      (
        JSON.parse(readFileSync(file, 'utf8')) as {
          sessions: Array<{ browserSessionId: string; threadId?: string }>;
        }
      ).sessions.map((s) => [s.browserSessionId, s.threadId]);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // A folder in the file's place: every save fails, whoever runs this.
      renameSync(file, `${file}.kept`);
      mkdirSync(join(file, 'in-the-way'), { recursive: true });
      registry.setSessionChat(other.browserSessionId, null, OPERATOR);
      expect(registry.chatUnsaved(other.browserSessionId)).toBe(true);

      await expect(registry.removeProjectProfiles('alpha')).rejects.toThrow();
      expect(existsSync(dir)).toBe(false);
      expect(registry.getSession(used.browserSessionId)).toBeUndefined();

      rmSync(file, { recursive: true });
      renameSync(`${file}.kept`, file);
      await vi.advanceTimersByTimeAsync(5_000);
      // Nobody asked again: the deleted Project's page is off the disk, and
      // the other page's chat with it.
      expect(stored()).toEqual([[other.browserSessionId, undefined]]);
      expect(registry.chatUnsaved(other.browserSessionId)).toBe(false);
      await registry.removeProjectProfiles('alpha');
    } finally {
      vi.useRealTimers();
    }
    await registry.shutdown();
  });

  test('touches no file until the browser process has ended', async () => {
    const { registry, hosts, stationHome } = harness();
    await open(registry, 'alpha', OPERATOR);
    const dir = signIn(stationHome, 'alpha', OPERATOR);
    let ended = () => {};
    hosts[0]!.shutdown.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          ended = resolve;
        }),
    );
    const removal = registry.removeProjectProfiles('alpha');
    await vi.waitFor(() => expect(hosts[0]!.shutdown).toHaveBeenCalled());
    expect(existsSync(dir)).toBe(true);
    // Nothing opens in it meanwhile either.
    await expect(open(registry, 'alpha', OPERATOR)).rejects.toMatchObject({
      code: 'invalid-project',
    });
    ended();
    await removal;
    expect(existsSync(dir)).toBe(false);
    expect(hosts).toHaveLength(1);
  });

  test('waits for a browser that was already closing because nobody used it', async () => {
    const { registry, hosts, stationHome } = harness({ idleShutdownMs: 1 });
    const session = await open(registry, 'alpha', OPERATOR);
    const dir = signIn(stationHome, 'alpha', OPERATOR);
    let ended = () => {};
    hosts[0]!.shutdown.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          ended = resolve;
        }),
    );
    await registry.closeSession(session.browserSessionId, OPERATOR);
    await vi.waitFor(() => expect(hosts[0]!.shutdown).toHaveBeenCalled());
    let removed = false;
    const removal = registry.removeProjectProfiles('alpha').then(() => {
      removed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(removed).toBe(false);
    expect(existsSync(dir)).toBe(true);
    ended();
    await removal;
    expect(existsSync(dir)).toBe(false);
  });

  test('keeps the files and says so while a browser will not stop, and finishes on the next call', async () => {
    const { registry, hosts, stationHome } = harness();
    await open(registry, 'alpha', OPERATOR);
    const dir = signIn(stationHome, 'alpha', OPERATOR);
    hosts[0]!.shutdown
      .mockRejectedValueOnce(new Error('still running'))
      .mockRejectedValueOnce(new Error('still running'));
    await expect(registry.removeProjectProfiles('alpha')).rejects.toThrow(
      'still running',
    );
    expect(existsSync(dir)).toBe(true);
    await registry.removeProjectProfiles('alpha');
    expect(existsSync(dir)).toBe(false);
  });

  test('deletes a profile left from before a restart, with no record of it', async () => {
    const { registry, stationHome } = harness();
    const dir = signIn(stationHome, 'alpha', ADMIN);
    await registry.removeProjectProfiles('alpha');
    expect(existsSync(dir)).toBe(false);
  });

  test('nothing opens or reopens in a Project that no longer exists', async () => {
    let exists = true;
    const { registry, hosts, stationHome } = harness({
      projectExists: () => exists,
    });
    const session = await open(registry, 'alpha', OPERATOR);
    hosts[0]!.crash();
    exists = false;
    const refused = { code: 'invalid-project' };
    await expect(
      registry.reopenSession(session.browserSessionId, OPERATOR),
    ).rejects.toMatchObject(refused);
    await expect(open(registry, 'alpha', OPERATOR)).rejects.toMatchObject(
      refused,
    );
    expect(hosts).toHaveLength(1);
    expect(existsSync(join(stationHome, 'browser', 'profiles'))).toBe(false);
  });
});
