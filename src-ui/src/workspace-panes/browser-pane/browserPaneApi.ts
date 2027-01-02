import type {
  BrowserAcquisitionView,
  BrowserConsoleView,
  BrowserLocalTargetSuggestionsView,
  BrowserLocalTargetView,
  BrowserNavigationView,
  BrowserNetworkView,
  BrowserPaneAccessView,
  BrowserPickedElementView,
  BrowserSessionView,
  BrowserUrlRejectionView,
  BrowserViewportView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import { authenticatedFetch } from '@kontourai/station-sdk';

/**
 * `/api/browser/*` for the Browser pane (#90). Every call goes through the
 * SDK's authenticated fetch; the server decides every refusal and this module
 * only carries its typed code back to the view.
 */

export type BrowserFetch = typeof authenticatedFetch;

/** A refusal the server made, with its typed code when it sent one. */
export class BrowserApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly detail?: { urlRejection?: BrowserUrlRejectionView },
  ) {
    super(code ? `Browser request refused: ${code}` : `HTTP ${status}`);
    this.name = 'BrowserApiError';
  }
}

async function call<T>(
  fetcher: BrowserFetch,
  url: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const response = await fetcher(url, {
    method: init?.method ?? 'GET',
    ...(init?.body !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(init.body),
        }
      : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  const envelope = (payload ?? {}) as {
    success?: boolean;
    data?: unknown;
    code?: unknown;
    detail?: unknown;
  };
  if (!response.ok || envelope.success !== true) {
    throw new BrowserApiError(
      response.status,
      typeof envelope.code === 'string' ? envelope.code : undefined,
      typeof envelope.detail === 'object' && envelope.detail !== null
        ? (envelope.detail as { urlRejection?: BrowserUrlRejectionView })
        : undefined,
    );
  }
  return envelope.data as T;
}

const enc = encodeURIComponent;

export const browserPaneKeys = {
  navigation: (apiBase: string, id: string) =>
    ['browser-pane', apiBase, 'navigation', id] as const,
  access: (apiBase: string, projectSlug: string) =>
    ['browser-pane', apiBase, 'access', projectSlug] as const,
  acquisition: (apiBase: string) =>
    ['browser-pane', apiBase, 'acquisition'] as const,
  sessions: (apiBase: string, projectSlug: string) =>
    ['browser-pane', apiBase, 'sessions', projectSlug] as const,
  session: (apiBase: string, browserSessionId: string) =>
    ['browser-pane', apiBase, 'session', browserSessionId] as const,
  fullHistory: (apiBase: string, browserSessionId: string) =>
    ['browser-pane', apiBase, 'full-history', browserSessionId] as const,
  localTargets: (apiBase: string, projectSlug: string) =>
    ['browser-pane', apiBase, 'local-targets', projectSlug] as const,
  suggestions: (apiBase: string, projectSlug: string) =>
    ['browser-pane', apiBase, 'suggestions', projectSlug] as const,
  settings: (apiBase: string, projectSlug: string) =>
    ['browser-pane', apiBase, 'settings', projectSlug] as const,
  console: (apiBase: string, browserSessionId: string) =>
    ['browser-pane', apiBase, 'console', browserSessionId] as const,
};

/** Per-Project browser permissions (#90 D4). */
export interface BrowserProjectSettingsView {
  browserEvaluate: boolean;
  updatedBy?: string;
  updatedAt?: string;
}

export function browserPaneApi(apiBase: string, fetcher: BrowserFetch) {
  const root = `${apiBase}/api/browser`;
  return {
    navigation: (id: string, signal?: AbortSignal) =>
      call<BrowserNavigationView>(
        fetcher,
        `${root}/sessions/${enc(id)}/navigation`,
        { signal },
      ),
    access: (projectSlug: string, signal?: AbortSignal) =>
      call<BrowserPaneAccessView>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/access`,
        { signal },
      ),
    acquisition: (signal?: AbortSignal) =>
      call<BrowserAcquisitionView>(fetcher, `${root}/acquisition`, { signal }),
    download: () =>
      call<BrowserAcquisitionView>(fetcher, `${root}/acquisition/download`, {
        method: 'POST',
        body: { consent: true },
      }),
    sessions: (projectSlug: string, signal?: AbortSignal) =>
      call<BrowserSessionView[]>(
        fetcher,
        `${root}/sessions?projectSlug=${enc(projectSlug)}`,
        { signal },
      ),
    /** What the pane polls: the session with only its latest actions. */
    sessionSummary: (browserSessionId: string, signal?: AbortSignal) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}?view=summary`,
        { signal },
      ),
    /** The session with its full retained history, read on demand. */
    session: (browserSessionId: string, signal?: AbortSignal) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}`,
        { signal },
      ),
    create: (input: {
      projectSlug: string;
      url: string;
      viewport?: BrowserViewportView;
      /** Restore the caller's own open session for exactly this URL. */
      reuse?: boolean;
    }) =>
      call<BrowserSessionView>(fetcher, `${root}/sessions`, {
        method: 'POST',
        body: input,
      }),
    navigate: (browserSessionId: string, url: string, generation?: number) =>
      call<{
        session: BrowserSessionView;
        errorText?: string;
        blocked?: 'station-listener';
      }>(fetcher, `${root}/sessions/${enc(browserSessionId)}/navigate`, {
        method: 'POST',
        body: generation === undefined ? { url } : { url, generation },
      }),
    history: (
      browserSessionId: string,
      action: 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop',
      generation?: number,
    ) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/history`,
        {
          method: 'POST',
          body: generation === undefined ? { action } : { action, generation },
        },
      ),
    viewport: (
      browserSessionId: string,
      viewport: BrowserViewportView,
      generation?: number,
    ) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/viewport`,
        {
          method: 'POST',
          body:
            generation === undefined ? { viewport } : { viewport, generation },
        },
      ),
    /**
     * How big this pane is. `fit` takes control and fits the page to it,
     * `opened` fits a page this pane has just opened, and `using` says that
     * control is being taken here.
     */
    pane: (
      browserSessionId: string,
      size: {
        pane: string;
        viewport: BrowserViewportView;
        intent?: 'fit' | 'opened' | 'using';
      },
    ) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/pane`,
        { method: 'PUT', body: size },
      ),
    /** This pane is gone; its size counts for nothing any more. */
    paneClosed: (browserSessionId: string, pane: string) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/pane`,
        { method: 'PUT', body: { pane, closed: true } },
      ),
    zoom: (browserSessionId: string, factor: number, generation?: number) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/zoom`,
        {
          method: 'POST',
          body: generation === undefined ? { factor } : { factor, generation },
        },
      ),
    appearance: (
      browserSessionId: string,
      scheme: 'system' | 'light' | 'dark',
      generation?: number,
    ) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/appearance`,
        {
          method: 'POST',
          body: generation === undefined ? { scheme } : { scheme, generation },
        },
      ),
    /** Let one chat's agents use the session, or take it back with null. */
    setChat: (browserSessionId: string, conversationId: string | null) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/chat`,
        { method: 'PUT', body: { conversationId } },
      ),
    /** A person's answer to the dialog the page holds for them. */
    answerDialog: (
      browserSessionId: string,
      answer: { dialogId: string; accept: boolean; promptText?: string },
    ) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/dialog`,
        { method: 'POST', body: answer },
      ),
    /** Console entries newer than `after` (every retained one when absent). */
    console: (browserSessionId: string, after?: number, signal?: AbortSignal) =>
      call<BrowserConsoleView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/console${after === undefined ? '' : `?after=${after}`}`,
        { signal },
      ),
    network: (browserSessionId: string, after: number, signal?: AbortSignal) =>
      call<BrowserNetworkView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/network?after=${after}`,
        { signal },
      ),
    pick: (
      browserSessionId: string,
      point: { x: number; y: number },
      generation: number,
      screenshot: boolean,
      expectedScroll?: { x: number; y: number },
      signal?: AbortSignal,
    ) =>
      call<BrowserPickedElementView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/pick`,
        {
          method: 'POST',
          body: {
            ...point,
            generation,
            screenshot,
            ...(expectedScroll ? { expectedScroll } : {}),
          },
          signal,
        },
      ),
    startRecording: (id: string, generation: number, taskSessionId?: string) =>
      call<{ recordingId: string }>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings`,
        {
          method: 'POST',
          body: { generation, ...(taskSessionId ? { taskSessionId } : {}) },
        },
      ),
    recordingStatus: (id: string, recordingId: string, signal?: AbortSignal) =>
      call<{
        id: string;
        state: 'starting' | 'recording' | 'encoding' | 'ready' | 'failed';
        error?: string;
        task?:
          | { kind: 'ready'; taskId: string }
          | { kind: 'unavailable'; reason: string };
      }>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}`,
        { signal },
      ),
    stopRecording: (id: string, recordingId: string) =>
      call<void>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}/stop`,
        { method: 'POST', body: {} },
      ),
    cancelRecording: (id: string, recordingId: string) =>
      call<void>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}`,
        { method: 'DELETE' },
      ),
    publishRecordingToTask: (id: string, recordingId: string) =>
      call<{ walkthroughId: string }>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}/task`,
        { method: 'POST', body: {} },
      ),
    recordingFrames: (id: string, recordingId: string) =>
      call<{
        frames: Array<{
          data: string;
          atMs: number;
          capturedAt: string;
          url: string;
          viewport: { width: number; height: number };
        }>;
      }>(
        fetcher,
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}/frames`,
      ),
    recordingVideo: async (
      id: string,
      recordingId: string,
      signal?: AbortSignal,
    ): Promise<Blob> => {
      const response = await fetcher(
        `${root}/sessions/${enc(id)}/recordings/${enc(recordingId)}/video`,
        { signal },
      );
      const unavailable = () =>
        new BrowserApiError(
          response.status,
          'recording-unavailable',
          undefined,
        );
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').startsWith('video/webm')
      )
        throw unavailable();
      const reader = response.body?.getReader();
      if (!reader) throw unavailable();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let total = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          total += next.value.byteLength;
          if (total > 16 * 1024 * 1024) throw new Error('Recording too large.');
          parts.push(new Uint8Array(next.value));
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      }
      if (!total) throw unavailable();
      return new Blob(parts, { type: 'video/webm' });
    },
    /** The page as an image (PNG, or JPEG for a very large page). */
    screenshot: async (browserSessionId: string): Promise<Blob> => {
      const response = await fetcher(
        `${root}/sessions/${enc(browserSessionId)}/screenshot`,
        { method: 'GET' },
      );
      const type = response.headers.get('content-type') ?? '';
      if (!response.ok || !type.startsWith('image/')) {
        let code: string | undefined;
        try {
          const envelope = (await response.json()) as { code?: unknown };
          if (typeof envelope.code === 'string') code = envelope.code;
        } catch {
          // No typed refusal: the status says what there is to say.
        }
        throw new BrowserApiError(response.status, code);
      }
      return response.blob();
    },
    annotationScreenshot: async (
      browserSessionId: string,
    ): Promise<{ blob: Blob; scroll: { x: number; y: number } }> => {
      const result = await call<{
        image: string;
        mimeType: 'image/png' | 'image/jpeg';
        scroll: { x: number; y: number };
      }>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/screenshot?annotation=1`,
      );
      const bytes = Uint8Array.from(atob(result.image), (character) =>
        character.charCodeAt(0),
      );
      return {
        blob: new Blob([bytes], { type: result.mimeType }),
        scroll: result.scroll,
      };
    },
    reopen: (browserSessionId: string) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}/reopen`,
        { method: 'POST', body: {} },
      ),
    close: (browserSessionId: string) =>
      call<BrowserSessionView>(
        fetcher,
        `${root}/sessions/${enc(browserSessionId)}`,
        { method: 'DELETE' },
      ),
    localTargets: (projectSlug: string, signal?: AbortSignal) =>
      call<BrowserLocalTargetView[]>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/local-targets`,
        { signal },
      ),
    suggestions: (projectSlug: string, signal?: AbortSignal) =>
      call<BrowserLocalTargetSuggestionsView>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/local-target-suggestions`,
        { signal },
      ),
    addTarget: (
      projectSlug: string,
      target: { host: string; port: number; label: string },
    ) =>
      call<BrowserLocalTargetView>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/local-targets`,
        { method: 'POST', body: target },
      ),
    settings: (projectSlug: string, signal?: AbortSignal) =>
      call<BrowserProjectSettingsView>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/settings`,
        { signal },
      ),
    setBrowserEvaluate: (projectSlug: string, browserEvaluate: boolean) =>
      call<BrowserProjectSettingsView>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/settings`,
        { method: 'PUT', body: { browserEvaluate } },
      ),
    removeTarget: (projectSlug: string, targetId: string) =>
      call<unknown>(
        fetcher,
        `${root}/projects/${enc(projectSlug)}/local-targets/${enc(targetId)}`,
        { method: 'DELETE' },
      ),
  };
}

export type BrowserPaneApi = ReturnType<typeof browserPaneApi>;

/** The scheme the user typed, for an honest "can't open X: URLs". */
function typedScheme(input: string): string | undefined {
  return /^\s*([A-Za-z][A-Za-z0-9+.-]*):/.exec(input)?.[1]?.toLowerCase();
}

/** Say why the server refused a URL, in the user's terms. */
function describeUrlRefusal(
  rejection: BrowserUrlRejectionView | undefined,
  typed: string,
): string {
  switch (rejection) {
    case 'unsupported-scheme': {
      const scheme = typedScheme(typed);
      return scheme
        ? `Station can't open ${scheme}: URLs. Only http and https pages open here.`
        : 'Station opens only http and https pages.';
    }
    case 'credentials':
      return "Station can't open a URL with a username or password in it.";
    case 'too-long':
      return 'That address is too long.';
    case 'empty':
      return 'Enter an address to open.';
    case 'malformed':
      return "That doesn't look like a web address.";
    default:
      return 'Station refused that address.';
  }
}

const BROWSER_GUIDE_URL =
  'https://github.com/kontourai/station/blob/main/docs/guides/browser-workspace.md';

/** A guide section that fixes this failure, when one exists. */
export function browserFailureHelpUrl(error: unknown): string | undefined {
  if (!(error instanceof BrowserApiError)) return undefined;
  switch (error.code) {
    case 'browser-sandbox-unavailable':
      return `${BROWSER_GUIDE_URL}#no-usable-sandbox-on-linux`;
    case 'browser-mac-sandbox-blocked':
      return `${BROWSER_GUIDE_URL}#mac-blocked-the-browser`;
    case 'browser-host-failed':
      return `${BROWSER_GUIDE_URL}#troubleshooting`;
  }
}

/** Why a browser request failed, for a notice line. */
export function describeBrowserFailure(error: unknown, typed = ''): string {
  if (!(error instanceof BrowserApiError))
    return 'Station could not reach the browser.';
  switch (error.code) {
    case 'feature_preview_disabled':
      return 'Enable Browser experience in Settings → Advanced → Feature previews.';
    case 'not-supported':
      return 'This Station cannot perform that Browser action. Update the Station host.';
    case 'control-interrupted':
      return 'Browser control changed before the action finished.';
    case 'url-not-allowed':
      return error.detail?.urlRejection
        ? describeUrlRefusal(error.detail.urlRejection, typed)
        : 'That page is outside what Station opens (only http and https).';
    case 'access-denied':
      return 'You do not have access to this browser session.';
    case 'browser-unavailable':
      return 'The browser is not set up on this Station yet.';
    case 'browser-mac-sandbox-blocked':
      return 'macOS blocked the browser from starting.';
    case 'browser-host-failed':
      return 'The browser could not start, or stopped unexpectedly.';
    case 'browser-sandbox-unavailable':
      return 'This Station’s Linux host blocks the browser sandbox. Its operator must allow it.';
    case 'browser-refused':
      return 'The browser refused that request.';
    case 'browser-error':
      return 'The browser reported an error for that request.';
    case 'not-live':
      return 'The browser behind this session is not running.';
    case 'stale-generation':
      return 'The browser restarted. Reload this session to continue.';
    case 'no-history-entry':
      return 'There is no page to go to in that direction.';
    case 'not-found':
      return 'This browser session no longer exists.';
    case 'invalid-viewport':
      return 'That viewport size is not supported.';
    case 'station-listener':
      return 'Station’s own ports can never be shared.';
    case 'duplicate':
      return 'That target is already shared with this Project.';
    case 'no-dialog':
      return 'That dialog is no longer open on the page.';
    case 'page-busy':
      return 'The page did not respond in time.';
    case 'screenshot-too-large':
      return 'The page is too large to capture. Choose a smaller viewport and try again.';
    default:
      return 'The browser refused the request.';
  }
}
