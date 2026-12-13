import { createHash } from 'node:crypto';
import type { HonoServerConfig } from '@voltagent/server-hono';
import { API_DOCS_PATH } from '../runtime/routes/api-docs-launch.js';
import { requiredExternalSurfaceCapability } from '../security/pairing-route-scopes.js';
import { buildOpenApiSpec, httpMethods } from './spec.js';

type App = Parameters<NonNullable<HonoServerConfig['configureApp']>>[0];
function access(method: string, path: string) {
  const rule = requiredExternalSurfaceCapability('http', method, path);
  if (rule?.scope)
    return `**Pairing scope** — \`${rule.scope}\`. Additional policy and ownership checks may apply.`;
  return rule?.reason
    ? `**Access** — ${rule.reason}.`
    : 'Check the route’s authentication and deployment requirements before use.';
}

// Registering a route never publishes it. A caller needs both an explicit
// reference entry and a handler for that exact method and path on this server.
function runtimeDocument(app: App) {
  const spec = buildOpenApiSpec(
    'Explore selected operations available on this Station. **Try it out** sends real requests. Changes can affect other people.',
  );
  const mounted = new Set(
    app.routes.map(({ method, path }) => `${method} ${path}`),
  );
  const topics = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) {
    const route = path.replace(/\{([\w-]+)\}/g, ':$1');
    for (const method of httpMethods) {
      const operation = item[method];
      if (!operation) continue;
      const verb = method.toUpperCase();
      if (!mounted.has(`${verb} ${route}`)) {
        delete item[method];
        continue;
      }
      topics.add(operation.tags[0]);
      operation.description = [operation.description, access(verb, route)]
        .filter(Boolean)
        .join('\n\n');
    }
    if (!httpMethods.some((method) => item[method])) delete spec.paths[path];
  }
  spec.tags = spec.tags.filter(({ name }) => topics.has(name));
  return spec;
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
