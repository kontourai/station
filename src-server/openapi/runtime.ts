import { createHash } from 'node:crypto';
import type { HonoServerConfig } from '@voltagent/server-hono';
import { API_DOCS_PATH } from '../runtime/routes/api-docs-launch.js';
import { requiredExternalSurfaceCapability } from '../security/pairing-route-scopes.js';
import { buildOpenApiSpec, pathParameters } from './spec.js';

type App = Parameters<NonNullable<HonoServerConfig['configureApp']>>[0];
const methods = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
] as const;

const groups = [
  [
    'server',
    'system',
    'boot',
    'monitoring',
    'doc',
    'ui',
    'updates',
    'home-authority',
  ],
  [
    'accounts and access',
    'auth',
    'account-auth',
    'users',
    'access',
    'operator',
    'secret-bindings',
    'consent',
  ],
  [
    'devices and pairing',
    '.well-known',
    'pairing',
    'mobile-devices',
    'device-agent',
    'relay-management',
  ],
  [
    'fleet and remote work',
    'environments',
    'delegation',
    'inference',
    'remote-task-engines',
  ],
  [
    'conversations',
    'attachments',
    'voice',
    'events',
    'transcription',
    'read-markers',
    'html-replies',
  ],
  [
    'projects',
    'project-contributions',
    'spatial-board',
    'board',
    'setup-imports',
    'setup-bundles',
  ],
  ['knowledge and files', 'knowledge', 'fs', 'memory', 'search'],
  [
    'reviews',
    'review-evidence',
    'diff-comments',
    'conversation-pull-requests',
    'pull-request-feedback',
    'pull-requests',
    'survey-flow-reviews',
    'proposed-changes',
  ],
  [
    'automation',
    'automations',
    'scheduler',
    'workflows',
    'runs',
    'triggers',
    'webhooks',
    'starter-work',
  ],
  ['models', 'providers', 'bedrock'],
  ['config', 'settings', 'feature-previews', 'branding', 'templates'],
  ['tools', 'tool-library', 'tool-approval', 'mcp', 'invoke', 'media-tools'],
  [
    'diagnostics',
    'telemetry',
    'observability',
    'analytics',
    'logs',
    'v1',
    'telemetry-producers',
    'usage-telemetry',
    'feedback',
    'insights',
    'setup-observability',
  ],
  [
    'notifications',
    'attention',
    'live-activity',
    'live-surfaces',
    'action-operations',
  ],
  ['plugins', 'plugin-proposals', 'plugin-sources'],
  ['coding', 'isolated-repairs', 'terminal', 'browser-agent'],
  ['people and sharing', 'me', 'presence', 'client-presence', 'shares'],
];

function topic(path: string) {
  const [family, resource, section] = path
    .replace(/^\/(api\/)?/, '')
    .split('/');
  if (family === 'orchestration') {
    if (resource === 'delegations') return 'fleet and remote work';
    if (resource === 'station-control') return 'Station Control';
    if (resource === 'sessions' || resource === 'session-groups')
      return 'sessions';
    if (resource === 'chat') return 'conversations';
  }
  if (section === 'room' || resource === 'presence')
    return 'people and sharing';
  if (
    section === 'reviews' ||
    section === 'review' ||
    section === 'diff-comments'
  )
    return 'reviews';
  if (family === 'projects') {
    if (['memory', 'knowledge', 'learning'].includes(section))
      return 'knowledge and files';
    if (
      [
        'work-items',
        'flow',
        'workflow',
        'readiness',
        'operating-state',
      ].includes(section)
    )
      return 'project work';
    if (
      [
        'agents',
        'skills',
        'plugins',
        'integrations',
        'working-configuration',
      ].includes(section)
    )
      return 'project setup';
  }
  if (path.includes('/conversations')) return 'conversations';
  return (
    groups.find((group) => group.includes(family))?.[0] ??
    (family.replaceAll('-', ' ') || 'server')
  );
}

const summaries: Record<string, string> = {
  'get /api/system/liveness':
    'Check that the process responds, even before identity is available',
  'get /api/system/status': 'Inspect setup prerequisites and server status',
  'get /api/projects': 'List projects visible to the caller',
  'get /api/tasks': 'List tasks visible to the caller',
  'get /api/environments/peers': 'List paired Stations',
  'get /api/inference/manifest':
    'See which models this Station contributes to the fleet',
  'post /api/inference/completions':
    'Request a completion from a contributed model',
  'get /api/orchestration/delegations': 'List delegated work',
  'get /api/orchestration/delegations/attempts/{attemptId}':
    'Inspect a remote delegation attempt',
  'post /api/orchestration/delegations': 'Delegate a task to an agent',
  'get /api/orchestration/sessions': 'List work sessions',
  'get /api/projects/{slug}/room': 'Read the project room',
  'get /api/tasks/{taskId}/room': 'Read the task room',
  'get /api/feature-previews': 'Check which previews this Station offers',
  'get /doc': 'Download this server’s OpenAPI document',
  'get /ui': 'Browse this server’s API in Swagger UI',
};

function routeSummary(method: string, path: string) {
  const words = path
    .split('/')
    .filter((part) => part && part !== 'api' && !part.startsWith('{'));
  return (
    summaries[`${method} ${path}`] ??
    (words.join(' / ').replaceAll('-', ' ') || 'Station')
  );
}

function access(method: string, path: string) {
  const rule = requiredExternalSurfaceCapability('http', method, path);
  if (rule?.scope)
    return `**Pairing scope** — \`${rule.scope}\`. Additional policy and ownership checks may apply.`;
  return rule?.reason
    ? `**Access** — ${rule.reason}.`
    : 'Check the route’s authentication and deployment requirements before use.';
}

// Use the registered methods as the inventory. VoltAgent's default enhancer
// also publishes middleware and assigns invented JSON responses to plain Hono routes.
function runtimeDocument(app: App) {
  const reviewed = buildOpenApiSpec(
    'Browse the HTTP routes mounted on this Station. Some require a feature preview, an additional grant or a particular deployment. **Try it out** sends real requests to this server.',
  );
  const framework = app.getOpenAPI31Document({
    openapi: reviewed.openapi,
    info: reviewed.info,
  });
  const paths: Record<string, Record<string, unknown>> = {};
  const templates = new Map<string, string>();
  const topics = new Set<string>();
  for (const route of app.routes) {
    const method = methods.find((m) => m === route.method.toLowerCase());
    // Wildcards and regular-expression matchers are not OpenAPI path templates.
    if (!method || /[?*{}()]/.test(route.path)) continue;
    const template = route.path.replace(/:([\w-]+)/g, '{$1}');
    // Hono dispatches in order. Two parameter spellings describe one URL.
    const key = template.replace(/\{[^}]+\}/g, '{}');
    const path = templates.get(key) ?? template;
    templates.set(key, path);
    paths[path] ??= {};
    const item = paths[path];
    if (item[method]) continue;
    const curated =
      method === 'patch' || method === 'head' || method === 'options'
        ? undefined
        : reviewed.paths[path]?.[method];
    const operation = curated ?? framework.paths?.[path]?.[method];
    const tag = curated?.tags[0] ?? topic(path);
    topics.add(tag);
    const parameters = pathParameters(path);
    if (parameters.length) item.parameters = parameters;
    item[method] = {
      ...operation,
      tags: [tag],
      summary: operation?.summary ?? routeSummary(method, path),
      description: [
        operation?.description,
        access(route.method, route.path),
        !operation &&
          'Route listing only. Request and response formats have not been documented here.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      responses: operation?.responses ?? {
        default: { description: 'Response depends on the route.' },
      },
    };
  }
  const tags = reviewed.tags.filter(({ name }) => topics.has(name));
  for (const { name } of tags) topics.delete(name);
  return {
    ...reviewed,
    tags: [
      ...tags,
      ...Array.from(topics)
        .sort()
        .map((name) => ({ name })),
    ],
    paths,
    components: {
      ...framework.components,
      schemas: {
        ...framework.components?.schemas,
        ...reviewed.components.schemas,
      },
    },
  };
}

const init = `SwaggerUIBundle({
  dom_id:'#swagger-ui', url:'/doc', validatorUrl:null,
  docExpansion:'none', filter:true, deepLinking:true,
  defaultModelsExpandDepth:-1, operationsSorter:'alpha'
})`;
const hash = createHash('sha256').update(init).digest('base64');
const bundle = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.32.0';
const js =
  'sha384-7xcoc6ZKDFF7Ek627QTC3Bg/K+5Y36NJ8MWAE43D2m6+3Sh9XO3tdsfHhrS8gNIQ';
const css =
  'sha384-3nuX7df3EaAoiqLBeyS1Ola0Gpg9ryJKVtarubwfnA1cOH8AWHUdbPSIvEqPZ9VH';

/** Mount after authentication and all application routes. No request or caller data is cached. */
export function registerApiDocs(app: App) {
  let document: string | undefined;
  app.get('/doc', (c) => {
    document ??= JSON.stringify(runtimeDocument(app));
    return c.body(document, 200, {
      'Content-Type': 'application/json; charset=utf-8',
    });
  });
  if (API_DOCS_PATH !== '/ui') return;
  app.get('/ui', (c) => {
    c.header('Referrer-Policy', 'no-referrer');
    c.header(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'sha256-${hash}' '${js}'; style-src 'unsafe-inline' https://cdn.jsdelivr.net; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    );
    return c.html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Station API reference</title>
<link rel="stylesheet" href="${bundle}/swagger-ui.css" integrity="${css}" crossorigin="anonymous">
</head><body>
<div id="swagger-ui"><p>Loading Station API reference… If Swagger UI cannot load, <a href="/doc">open the OpenAPI JSON</a>.</p></div>
<script src="${bundle}/swagger-ui-bundle.js" integrity="${js}" crossorigin="anonymous"></script>
<script>${init}</script></body></html>`);
  });
}
