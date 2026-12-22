// Leaf module (no imports): `vite.config.ts` reads this list for the dev proxy,
// and must not pull in lifecycle.ts's process-spawning graph to do so.

/**
 * Bare top-level backend mounts the UI-server proxy forwards to when a
 * request has no matching static asset. Mirrors the non-`/api` mounts in
 * `src-server/runtime/routes/runtime-routes.ts` (`/agents`, `/acp`, `/events`,
 * `/integrations`, `/config`, `/bedrock`, `/monitoring`, `/scheduler`,
 * `/automations`, `/notifications`). `/api` covers every `/api/*` mount as one
 * prefix. Station's API server mounts no agent-framework route group
 * (#6654), so the framework's former `/tools` and `/observability` mounts are
 * not forwarded. Re-check `runtime-routes.ts` before assuming this list is
 * exhaustive.
 */
export const UI_PROXY_BACKEND_PREFIXES: string[] = [
  '/.well-known',
  '/api',
  '/agents',
  '/acp',
  '/events',
  '/integrations',
  '/config',
  '/bedrock',
  '/monitoring',
  '/scheduler',
  // #4513: the Automation operator API. A page navigation to the UI's own
  // `/automations` route prefers text/html and still gets the SPA.
  '/automations',
  '/notifications',
];

// Identity providers return through a browser navigation. Serving the app
// here would skip the callback that verifies the code and sets the session.
export const UI_PROXY_BACKEND_NAVIGATION_PREFIXES = [
  '/api/account-auth/callback',
];

/** Outside OAuth discovery must not pass through the attested UI proxy. */
export const UI_PROXY_EXCLUDED_PREFIXES = [
  '/oauth',
  '/mcp',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
];
