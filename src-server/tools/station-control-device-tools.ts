import { DEVICE_SETUP_SETTINGS_PATH } from '@kontourai/station-contracts/device-toolchain';
import { TASK_REVIEW_LIMITS } from '@kontourai/station-contracts/task-review';
import { z } from 'zod';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

async function callDevice(operation: string, body: Record<string, unknown>) {
  try {
    const result = await api(`/api/device-agent/${operation}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (typeof result?.ok !== 'boolean')
      return jsonToolResult(
        {
          ok: false,
          code: 'unavailable',
          settingsPath: DEVICE_SETUP_SETTINGS_PATH,
        },
        { failed: true },
      );
    if (result.ok && result.screenshot) {
      const { screenshot, ...metadata } = result;
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(metadata) },
          {
            type: 'image' as const,
            data: screenshot.data as string,
            mimeType: screenshot.mimeType as string,
          },
        ],
      };
    }
    if (result.ok && result.capture) {
      const { pngBase64, ...capture } = result.capture;
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ ...result, capture }),
          },
          {
            type: 'image' as const,
            data: pngBase64 as string,
            mimeType: 'image/png',
          },
        ],
      };
    }
    return jsonToolResult(result, { failed: result.ok === false });
  } catch {
    return jsonToolResult({ ok: false, code: 'unavailable' }, { failed: true });
  }
}

export function registerDeviceTools(registry: StationControlToolRegistry) {
  registry.tool(
    'request_device_agent_access',
    'Ask the Station operator in chat to allow agent device control. Pass proposalId to check the decision. Returns immediately if access is already on.',
    { proposalId: z.string().uuid().optional() },
    async (args) => callDevice('request-access', args),
    { replay: 'unsafe' },
  );
  const deviceSessionId = z
    .string()
    .min(1)
    .max(80)
    .describe('session.sessionId from device_open or device_list.');
  registry.tool(
    'device_list',
    'List accessible local and SSH-hosted simulators/emulators and sessions opened in this conversation. inUseByAnotherChat marks a device another chat is using: choose one without it. Needs a bound verified session.',
    {},
    async () => callDevice('list', {}),
  );
  registry.tool(
    'device_open',
    'Start a local or SSH-hosted device if needed, or open its shared live session without acquiring control. The device then stays with this chat while its reply runs (30 minutes after the last use at most) and for 5 minutes after, or until device_close. device-in-use means another chat has it: use one of freeDevices, or wait freeWithinMinutes; do not retry sooner. A shared device keeps what was left open, so check the screen first. Returns starting while booting; retry with the running device ID from device_list. Requests Device pane reveal in the active conversation by default; reveal:false opens in the background. revealRequested is not confirmation that a user viewed it.',
    {
      platform: z.enum(['ios', 'android']),
      reveal: z.boolean().optional(),
      deviceId: z.string().min(1).max(256),
      hostId: z
        .string()
        .regex(/^(?:local|ssh-[0-9a-f]{12})$/)
        .optional()
        .describe('hostId from device_list; defaults to local.'),
    },
    async (args) => callDevice('open', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_screenshot',
    'Capture a bounded PNG from the shared device on its own host. Refused while a human controls it or if control changes during capture.',
    { deviceSessionId },
    async (args) => callDevice('screenshot', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_capture_to_task',
    'Save a device Screen to this Session’s Task, pinned to a clean commit. Commit changes first; workspace changes during capture are refused. Returns captureId, commit, digest and the image.',
    {
      deviceSessionId,
      label: z.string().min(1).max(TASK_REVIEW_LIMITS.labelChars).optional(),
    },
    async (args) => callDevice('capture-to-task', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_record_to_task',
    'Record a bounded device clip to this Session’s Task, pinned to a clean workspace.',
    {
      deviceSessionId,
      durationMs: z.number().int().min(1).max(30000),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(16 * 1024 * 1024)
        .optional(),
      label: z.string().min(1).max(TASK_REVIEW_LIMITS.labelChars).optional(),
    },
    async (args) => callDevice('record-to-task', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_logs',
    'Read a bounded log sample for one running app on the device host. The process identity is checked again before publication.',
    { deviceSessionId, appId: z.string().min(3).max(255) },
    async (args) => callDevice('logs', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_install_app',
    'Install a Project workspace-relative app path or a staged upload handle on this device host. Exactly one source is required. The receipt states when the outcome is unknown.',
    {
      deviceSessionId,
      workspacePath: z.string().min(1).max(512).optional(),
      artifactHandle: z.string().uuid().optional(),
    },
    async (args) => callDevice('install-app', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_launch_app',
    'Launch an installed app and observe it in the foreground on the selected device host.',
    { deviceSessionId, appId: z.string().min(3).max(255) },
    async (args) => callDevice('launch-app', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_terminate_app',
    'Terminate an app and observe that its process is no longer running.',
    { deviceSessionId, appId: z.string().min(3).max(255) },
    async (args) => callDevice('terminate-app', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_open_url',
    'Open a URL and observe the expected app in the foreground; this does not prove the app handled the URL.',
    {
      deviceSessionId,
      appId: z.string().min(3).max(255),
      url: z.string().min(1).max(500),
    },
    async (args) => callDevice('open-url', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_snapshot',
    'Read the device accessibility tree on its own host. Coordinates describe current screen content; re-inspect after changes. Refused while a human controls it.',
    { deviceSessionId },
    async (args) => callDevice('snapshot', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_input',
    'Send up to 64 live-surface events. Complete pointer/key gestures within one batch; unmatched down/up is refused before delivery. Tap/drag uses screen pixels. Human takeover interrupts input.',
    {
      deviceSessionId,
      events: z
        .array(z.record(z.string(), z.unknown()))
        .min(1)
        .max(64)
        .describe(
          'Live-surface events: {kind:"pointer",type:"down"|"move"|"up",x,y,pointerType:"touch"}; {kind:"text",text}; {kind:"key",type:"down"|"up",key,code}.',
        ),
    },
    async (args) => callDevice('input', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'device_close',
    'End a local device session this conversation opened, for every viewer. Requires operator standing. Leaves the device running; refuses human-opened sessions and other controllers.',
    { deviceSessionId },
    async (args) => callDevice('close', args),
    { replay: 'unsafe' },
  );
}
