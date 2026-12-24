/**
 * Browser tools (#90 #122/#123): agents drive the SAME visible browser the
 * user sees in the Browser pane, through Station's built-in `station-browser`
 * MCP server (`station-browser-mcp-server.ts`, #90 D14).
 *
 * Authority never comes from arguments. Every tool first resolves the
 * VERIFIED calling session (`requireStationControlCaller`) and refuses unless
 * its credential is `bound`, its principal is a recorded session owner, and
 * its Project was recorded when it started. Station's REST side re-derives
 * the same caller from the forwarded credential and adds the D5 check (the
 * operator or an admin of that Project), so this module's checks only give an
 * early, typed answer; the route is the enforcement. A `browserSessionId`
 * argument only SELECTS among sessions the caller may drive.
 *
 * This module is loaded by the stdio station-control child too, so it may
 * import nothing from Station's services: it speaks REST (`api`).
 */
import { z } from 'zod';

import {
  BROWSER_RECORD_MAX_DURATION_MS,
  BROWSER_RECORD_MAX_ENCODED_BYTES,
} from './station-browser-policy.js';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import {
  api,
  jsonToolResult,
  requireStationControlCaller,
  type StationControlCaller,
  StationControlCallerRequiredError,
} from './station-control-shared.js';

/** Where Station serves the browser tools (personal hosts only). */
const BROWSER_AGENT_API_PATH = '/api/browser-agent';

export type BrowserAgentCallerRefusalCode =
  | 'caller-required'
  | 'caller-not-bound'
  | 'principal-unverified'
  | 'project-unverified';

export interface BrowserAgentCallerRefusal {
  readonly code: BrowserAgentCallerRefusalCode;
  readonly message: string;
}

const NEED = 'Browser tools need a verified agent session';

/**
 * Why a caller may not use the browser tools at all, or undefined when it
 * passes the caller-level checks (D5's Project-role check comes after, on
 * Station's side). The one definition shared by this module and the route.
 */
export function browserAgentCallerRefusal(
  caller: StationControlCaller | null,
): BrowserAgentCallerRefusal | undefined {
  if (!caller)
    return {
      code: 'caller-required',
      message: `${NEED}; this engine's station-control connection does not carry one, so Station cannot tell which session is asking.`,
    };
  if (caller.assurance !== 'bound')
    return {
      code: 'caller-not-bound',
      message: `${NEED}; this engine's credential is not bound (assurance: ${caller.assurance}), so another process could be using it. Only engines Station runs in-process can drive the browser.`,
    };
  if (!caller.principal?.elevationEligible)
    return {
      code: 'principal-unverified',
      message: `${NEED}; Station has no recorded owner for this session, so it cannot tell whose browser this agent would use.`,
    };
  if (!caller.localProjectId || caller.projectIdSource !== 'session-record')
    return {
      code: 'project-unverified',
      message: `${NEED}; this session's Project was not recorded when it started, so Station will not grant it a Project's browser. Start a new session in the Project.`,
    };
  return undefined;
}

// Presets mirror the Browser pane's device menu.
const VIEWPORT_PRESETS = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1 },
  laptop: { width: 1440, height: 900, deviceScaleFactor: 1 },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true },
  phone: { width: 393, height: 852, deviceScaleFactor: 3, mobile: true },
  'phone-android': {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
  },
} as const;

const sessionId = z
  .string()
  .min(1)
  .max(80)
  .describe('From browser_status or browser_open.');
const targetShape = {
  ref: z
    .string()
    .optional()
    .describe('Latest browser_snapshot ref, e.g. "e12".'),
  locator: z
    .string()
    .optional()
    .describe(
      'Playwright-style role=button[name="Save"], text=Sign in or css=#email.',
    ),
  x: z
    .number()
    .optional()
    .describe('Viewport CSS px. Use with y instead of ref/locator.'),
  y: z.number().optional().describe('Viewport CSS px.'),
};

type TargetArgs = {
  ref?: string;
  locator?: string;
  x?: number;
  y?: number;
};

function targetOf(args: TargetArgs): Record<string, unknown> | undefined {
  if (args.ref !== undefined) return { ref: args.ref };
  if (args.locator !== undefined) return { locator: args.locator };
  if (args.x !== undefined || args.y !== undefined)
    return { x: args.x, y: args.y };
  return undefined;
}

type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * Resolve the caller, refuse early when it cannot pass, then call Station.
 * Every refusal is a normal, typed result the model can read and act on.
 */
async function callBrowser(
  operation: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ content: ToolContent[]; isError?: boolean }> {
  let caller: StationControlCaller | null;
  try {
    caller = await requireStationControlCaller();
  } catch (error) {
    if (!(error instanceof StationControlCallerRequiredError)) throw error;
    caller = null;
  }
  const refusal = browserAgentCallerRefusal(caller);
  if (refusal) return jsonToolResult({ ok: false, ...refusal });
  let response: unknown;
  try {
    response = await api(`${BROWSER_AGENT_API_PATH}/${operation}`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    if (signal?.aborted)
      return jsonToolResult({
        ok: false,
        code: 'cancelled',
        message: 'Recording was cancelled.',
      });
    return jsonToolResult({
      ok: false,
      code: 'unavailable',
      message:
        'The browser tools did not answer. They run only on a personal Station host; if this is one, Station could not be reached.',
    });
  }
  const result = (response ?? {}) as Record<string, unknown>;
  // A route that is not mounted (a hosted deployment) answers without our
  // envelope.
  if (typeof result.ok !== 'boolean')
    return jsonToolResult({
      ok: false,
      code: 'unavailable',
      message:
        'The browser is not available on this Station (browser tools run only on a personal Station host).',
    });
  const screenshot = result.screenshot as
    | { data?: unknown; mimeType?: unknown }
    | undefined;
  if (
    screenshot &&
    typeof screenshot.data === 'string' &&
    typeof screenshot.mimeType === 'string'
  ) {
    const { screenshot: _image, ...rest } = result;
    const { data: _data, ...meta } = screenshot;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ ...rest, screenshot: meta }, null, 2),
        },
        {
          type: 'image',
          data: screenshot.data,
          mimeType: screenshot.mimeType,
        },
      ],
    };
  }
  return result.code === 'feature_preview_disabled'
    ? { ...jsonToolResult(result), isError: true }
    : jsonToolResult(result);
}

export function registerBrowserTools(registry: StationControlToolRegistry) {
  registry.tool(
    'browser_status',
    'List Browser pane sessions you may drive in this Project, newest first (URL, viewport, controller, live viewers), and JavaScript evaluation permission. A null nextCursor ends the list.',
    {
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe('Sessions per page. Default 20.'),
      cursor: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('Pass nextCursor from the previous page.'),
    },
    async (args) =>
      callBrowser('status', {
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
        ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
      }),
  );

  registry.tool(
    'browser_open',
    "Open a page in this Project's shared Browser pane or reuse your session. Returns browserSessionId.",
    {
      url: z
        .string()
        .max(4096)
        .optional()
        .describe('http(s) URL to open. Default about:blank.'),
      browserSessionId: sessionId
        .optional()
        .describe('Reuse or reopen this session.'),
      viewport: z
        .enum(Object.keys(VIEWPORT_PRESETS) as [keyof typeof VIEWPORT_PRESETS])
        .optional()
        .describe('New session preset. Default desktop.'),
      visible: z
        .boolean()
        .optional()
        .describe(
          'User expected to watch (default true). All sessions remain listed and watchable live.',
        ),
    },
    async (args) =>
      callBrowser('open', {
        ...(args.url !== undefined ? { url: args.url } : {}),
        ...(args.browserSessionId !== undefined
          ? { browserSessionId: args.browserSessionId }
          : {}),
        ...(args.viewport ? { viewport: VIEWPORT_PRESETS[args.viewport] } : {}),
        visible: args.visible ?? true,
      }),
  );

  registry.tool(
    'browser_close',
    'Close a browser session you opened in this conversation. Refused for a session a person opened, one from another conversation, or one a person or another agent is driving right now.',
    { browserSessionId: sessionId },
    async (args) =>
      callBrowser('close', { browserSessionId: args.browserSessionId }),
  );

  registry.tool(
    'browser_navigate',
    'Load a URL, go back or forward, or reload.',
    {
      browserSessionId: sessionId,
      url: z.string().max(4096).optional().describe('http(s) URL to load.'),
      action: z
        .enum(['back', 'forward', 'reload'])
        .optional()
        .describe('Use instead of url.'),
    },
    async (args) =>
      callBrowser('navigate', {
        browserSessionId: args.browserSessionId,
        ...(args.url !== undefined ? { url: args.url } : {}),
        ...(args.action !== undefined ? { action: args.action } : {}),
      }),
  );

  registry.tool(
    'browser_resize',
    'Resize the page: a preset, width and height, or fit for the screen of the person who has it open. A preset or size stays when a person takes control.',
    {
      browserSessionId: sessionId,
      preset: z
        .enum(Object.keys(VIEWPORT_PRESETS) as [keyof typeof VIEWPORT_PRESETS])
        .optional(),
      width: z.number().int().min(100).max(4096).optional(),
      height: z.number().int().min(100).max(4096).optional(),
      mobile: z.boolean().optional(),
      fit: z.literal(true).optional(),
    },
    async ({ browserSessionId, preset, width, height, mobile, fit }) => {
      const sized = width !== undefined && height !== undefined;
      const partly = width !== undefined || height !== undefined;
      if (
        Number(!!preset) + Number(partly) + Number(!!fit) !== 1 ||
        (partly && !sized)
      )
        return jsonToolResult({
          ok: false,
          code: 'invalid-request',
          message: 'Give one of: preset, width with height, or fit.',
        });
      return callBrowser('resize', {
        browserSessionId,
        ...(fit
          ? { fit }
          : {
              viewport: preset
                ? VIEWPORT_PRESETS[preset]
                : {
                    width,
                    height,
                    deviceScaleFactor: 1,
                    ...(mobile ? { mobile } : {}),
                  },
            }),
      });
    },
  );

  registry.tool(
    'browser_capture_to_task',
    'Save a Screen in the bound Task, pinned to its clean workspace commit. Commit changes first; submodules are refused. Omit browserSessionId only with one live session in your Project profile. Returns captureId, commit, digest and the image.',
    {
      browserSessionId: sessionId.optional(),
      label: z.string().min(1).max(120).optional(),
    },
    async (args) =>
      callBrowser('capture-to-task', {
        ...(args.browserSessionId !== undefined
          ? { browserSessionId: args.browserSessionId }
          : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
      }),
  );

  registry.tool(
    'browser_record_to_task',
    'Record the Browser viewport into the bound Task as a Walkthrough pinned to its clean workspace commit. Commit changes first.',
    {
      browserSessionId: sessionId.optional(),
      durationMs: z.number().int().min(1).max(BROWSER_RECORD_MAX_DURATION_MS),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(BROWSER_RECORD_MAX_ENCODED_BYTES)
        .optional(),
      label: z.string().min(1).max(120).optional(),
    },
    async (args, context) =>
      callBrowser(
        'record-to-task',
        {
          durationMs: args.durationMs,
          ...(args.maxBytes !== undefined ? { maxBytes: args.maxBytes } : {}),
          ...(args.browserSessionId !== undefined
            ? { browserSessionId: args.browserSessionId }
            : {}),
          ...(args.label !== undefined ? { label: args.label } : {}),
        },
        context?.mcpReq.signal,
      ),
  );

  registry.tool(
    'browser_network',
    "Read a bounded page of redacted network metadata for a Browser session. Requires Let agents run JavaScript in this Project's pages (browserEvaluate).",
    {
      browserSessionId: sessionId,
      after: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (args) =>
      callBrowser('network', {
        browserSessionId: args.browserSessionId,
        ...(args.after !== undefined ? { after: args.after } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      }),
  );

  registry.tool(
    'browser_snapshot',
    'Read a bounded accessibility outline with element refs ([ref=e12]) for click/type/scroll and an optional screenshot. Large pages may time out.',
    {
      browserSessionId: sessionId,
      screenshot: z.boolean().optional().describe('Include a viewport JPEG.'),
    },
    async (args) =>
      callBrowser('snapshot', {
        browserSessionId: args.browserSessionId,
        screenshot: args.screenshot === true,
      }),
  );

  registry.tool(
    'browser_click',
    'Click an element (ref or locator) or a point (x, y CSS px). Refused if something covers the element; a page that moves things on a timer can still redirect a click. Stops if the user takes control.',
    {
      browserSessionId: sessionId,
      ...targetShape,
      button: z.enum(['left', 'middle', 'right']).optional(),
      clickCount: z.number().int().min(1).max(3).optional(),
    },
    async (args) =>
      callBrowser('click', {
        browserSessionId: args.browserSessionId,
        target: targetOf(args),
        ...(args.button ? { button: args.button } : {}),
        ...(args.clickCount ? { clickCount: args.clickCount } : {}),
      }),
  );

  registry.tool(
    'browser_hover',
    'Move the pointer onto an element or viewport point. Refused while a person holds control.',
    { browserSessionId: sessionId, ...targetShape },
    async (args) =>
      callBrowser('hover', {
        browserSessionId: args.browserSessionId,
        target: targetOf(args),
      }),
  );

  registry.tool(
    'browser_drag',
    'Drag with the left pointer from source to target (refs, locators or CSS-pixel points). Both ends must fit in the viewport. Does not transfer files.',
    {
      browserSessionId: sessionId,
      source: z.object(targetShape),
      target: z.object(targetShape),
    },
    async (args) =>
      callBrowser('drag', {
        browserSessionId: args.browserSessionId,
        source: targetOf(args.source),
        target: targetOf(args.target),
      }),
  );

  registry.tool(
    'browser_select',
    'Select one enabled native <select> option. Match exactly by value or label, never both. Fires input and change. No page evaluation permission needed.',
    {
      browserSessionId: sessionId,
      ref: targetShape.ref,
      locator: targetShape.locator,
      value: z.string().max(8192).optional(),
      label: z.string().max(8192).optional(),
    },
    async (args) =>
      callBrowser('select', {
        browserSessionId: args.browserSessionId,
        target: targetOf(args),
        ...(args.value !== undefined ? { value: args.value } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
      }),
  );

  registry.tool(
    'browser_color_scheme',
    'Emulate prefers-color-scheme for this page: light, dark, or system (clear the override). Cleared on human takeover or when the browser session is reopened.',
    {
      browserSessionId: sessionId,
      scheme: z.enum(['light', 'dark', 'system']),
    },
    async (args) =>
      callBrowser('color-scheme', {
        browserSessionId: args.browserSessionId,
        scheme: args.scheme,
      }),
  );

  registry.tool(
    'browser_type',
    'Type text by ref or locator (default focused field). Optional clear and Enter. Refused if the page moves focus away first.',
    {
      browserSessionId: sessionId,
      text: z.string().max(8192),
      ref: targetShape.ref,
      locator: targetShape.locator,
      clear: z.boolean().optional().describe('Replace the current contents.'),
      submit: z.boolean().optional().describe('Press Enter afterwards.'),
    },
    async (args) =>
      callBrowser('type', {
        browserSessionId: args.browserSessionId,
        text: args.text,
        ...(targetOf(args) ? { target: targetOf(args) } : {}),
        ...(args.clear !== undefined ? { clear: args.clear } : {}),
        ...(args.submit !== undefined ? { submit: args.submit } : {}),
      }),
  );

  registry.tool(
    'browser_press',
    'Press a key or chord in the page: Enter, Tab, Escape, ArrowDown, Backspace, a character, or e.g. Shift+Tab.',
    {
      browserSessionId: sessionId,
      key: z.string().min(1).max(64),
    },
    async (args) =>
      callBrowser('press', {
        browserSessionId: args.browserSessionId,
        key: args.key,
      }),
  );

  registry.tool(
    'browser_scroll',
    'Scroll the page by deltaX/deltaY CSS px (at an element, a point, or the viewport centre), or scroll an element into view.',
    {
      browserSessionId: sessionId,
      ...targetShape,
      deltaX: z.number().min(-10_000).max(10_000).optional(),
      deltaY: z.number().min(-10_000).max(10_000).optional(),
    },
    async (args) =>
      callBrowser('scroll', {
        browserSessionId: args.browserSessionId,
        ...(targetOf(args) ? { target: targetOf(args) } : {}),
        ...(args.deltaX !== undefined ? { deltaX: args.deltaX } : {}),
        ...(args.deltaY !== undefined ? { deltaY: args.deltaY } : {}),
      }),
  );

  registry.tool(
    'browser_wait_for',
    'Wait for page text, a visible locator match or a URL substring. Default timeout 5 s.',
    {
      browserSessionId: sessionId,
      text: z.string().max(2000).optional(),
      locator: z.string().max(2000).optional(),
      url: z.string().max(2000).optional(),
      timeoutMs: z.number().int().min(0).max(30_000).optional(),
    },
    async (args) =>
      callBrowser('wait-for', {
        browserSessionId: args.browserSessionId,
        ...(args.text !== undefined ? { text: args.text } : {}),
        ...(args.locator !== undefined ? { locator: args.locator } : {}),
        ...(args.url !== undefined ? { url: args.url } : {}),
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      }),
  );

  registry.tool(
    'browser_evaluate',
    "Run a JavaScript expression as the page itself (it can read the page's data, cookies and storage, and may keep running after this returns); returns its JSON result, max 64 KB. Off unless the Project allows it.",
    {
      browserSessionId: sessionId,
      expression: z.string().min(1).max(16_384),
      timeoutMs: z.number().int().min(100).max(30_000).optional(),
    },
    async (args) =>
      callBrowser('evaluate', {
        browserSessionId: args.browserSessionId,
        expression: args.expression,
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      }),
  );
}
