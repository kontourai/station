import type { StationHttpApp } from '../bootstrap/station-http-app.js';
import { API_DOCS_PATH } from './api-docs-launch.js';

const LANDING_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Station</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#1f2328;background:#fff}@media (prefers-color-scheme:dark){body{color:#e6edf3;background:#0d1117}a{color:#7cb7ff}}</style>
</head><body>
<h1>Station is running</h1>
<p>This address serves Station's API. Open the Station app to use it.</p>
<p><a href="${API_DOCS_PATH}">API reference</a></p>
</body></html>`;

/**
 * `GET /`: Station's landing page (#6645). A static document that names the
 * service and links to the API reference; it carries no request, caller or
 * Station data. Its pairing scope is the `/:landing-read` rule in
 * `pairing-route-scopes.ts`, and navigation-reached loads are exempt from the
 * client protocol header (`client-protocol-admission.ts`).
 */
export function registerStationLanding(app: StationHttpApp): void {
  app.get('/', (c) => {
    c.header('Referrer-Policy', 'no-referrer');
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    return c.html(LANDING_PAGE);
  });
}
