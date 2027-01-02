/**
 * The distinct-origin consent listener (archive#3677).
 *
 * A MINIMAL, separate Hono app bound on its own first-class port — never the
 * full runtime app, which would duplicate Station's entire attack surface on
 * a second origin. It serves exactly two things:
 *
 *   GET  /consent/:id         — the script-free review page (mints the
 *                               one-use render nonce; requires a top-level
 *                               document navigation and is render-budgeted,
 *                               because each render replaces the nonce —
 *                               review MED 3)
 *   POST /consent/:id/decide  — the decision, refused unless EVERY proof
 *                               holds (see below)
 *
 * Why a second origin: same-origin plugin code can script any consent page
 * served from the app's own origin — rewrite it after opening it, or POST
 * the approval inside its own click's user activation. Sec-Fetch headers
 * prove a navigation happened under activation, NOT that the user reviewed
 * anything. A distinct port is a real browser origin boundary (the same
 * model the MCP Apps frame proxy relies on), and the one-use nonce minted at
 * render is what proves the decision came FROM the review page.
 *
 * The decide POST requires ALL of, each independently refusing:
 *  1. a Host header whose port is the consent port (the origin comparison's
 *     integrity anchor);
 *  2. an `Origin` header EXACTLY equal to the consent origin — a cross-origin
 *     form or fetch from the app origin carries the app origin here and is
 *     refused;
 *  3. expected Fetch Metadata (`Sec-Fetch-Site: same-origin`,
 *     `Sec-Fetch-Mode: navigate`, `Sec-Fetch-User: ?1`) — a script-shaped
 *     POST carries none of these;
 *  4. an authenticated consent session: the device-session cookie proving
 *     the operator or a consent:decide-promoted device
 *     ({@link consentDecisionAuthority}), or the transaction-bound
 *     session cookie. Neither counts for this Station's own requests while
 *     somebody is signed in with an account in that browser;
 *  5. the one-use render nonce, consumed atomically;
 *  6. a still-pending transaction whose target revalidates unchanged.
 *
 * NO CORS anywhere on this app: it answers navigation GETs and same-origin
 * form POSTs only. The consent origin must never be added to the main API's
 * ALLOWED_ORIGINS — that would make consent pages trusted callers of the
 * whole API.
 */

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import { pairingApprovalCopy } from '@kontourai/station-contracts/pairing-copy';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  type ConsentListenerStore,
  outsideAgentConsentStore,
} from '../../security/outside-agent-release-guard.js';
import {
  assertConsentListenerRouteCoverage,
  type ConsentDecisionCredentialResolver,
  consentDecisionAuthority,
} from '../../security/pairing-route-scopes.js';
import {
  CONSENT_SESSION_COOKIE,
  type ConsentChannelService,
  TASK_REVIEW_COOKIE,
} from '../../services/consent/consent-channel.js';
import type {
  ConsentDecision,
  ConsentDecisionAuthority,
  ConsentTransactionView,
} from '../../services/consent/consent-transactions.js';
import type { OperatorPasskeyEnrollmentService } from '../../services/identity/operator-passkey-enrollment.js';
import {
  type OperatorSessionService,
  parseOperatorSessionCookie,
} from '../../services/identity/operator-sessions.js';
import { consentDecisionOps } from '../../telemetry/metrics.js';
import type { Logger } from '../../utils/logger.js';
import { sanitizedTransportError } from '../../utils/outward-error.js';
import { OWNER_DEVICE_SIGNED_IN_SENTENCE } from '../bootstrap/account-bound-device-gate.js';
import { parseDeviceSessionCookie } from '../bootstrap/runtime-http.js';
import {
  closeStableListener,
  listenerLink,
} from '../bootstrap/supervisor-link.js';
import { registerOperatorPasskeyEnrollmentRoutes } from './operator-passkey-enrollment-routes.js';
import { registerOperatorSignInRoutes } from './operator-sign-in-routes.js';

const CONSENT_SESSION_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  // archive#3752: NOT `no-referrer`. Chromium computes a form submission's
  // Origin under the document's referrer policy, so `no-referrer` made every
  // genuine approve click arrive as `Origin: null` — the page defeating the
  // exact-Origin check on its own decide route, which is why no plugin could
  // be granted trusted access in Chrome at all. `same-origin` keeps the
  // transaction id from leaving this origin (cross-origin requests still get
  // no Referer, and the page loads no subresources: `default-src 'none'`)
  // while letting the browser send a real Origin, so the exact-match proof
  // survives instead of collapsing onto Fetch Metadata alone.
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

const PAGE_STYLE = `:root{color-scheme:light dark;font-family:ui-sans-serif,system-ui,sans-serif;--page:light-dark(#f1f5f9,#090e14);--ink:light-dark(#152234,#e8edf4);--muted:light-dark(#475569,#aab7c7);--card:light-dark(#fff,#111923);--field:light-dark(#f5f8fa,#17212e);--line:light-dark(#9aaabd,#3f4c5f);--accent:light-dark(#0f766e,#5eead4);background:var(--page);color:var(--ink)}*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:20px}main{width:min(560px,100%);border:1px solid var(--line);border-radius:18px;background:var(--card);padding:24px;box-shadow:0 24px 70px light-dark(#0f172a18,#0008)}
.eyebrow{color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}h1{font-size:24px;margin:10px 0 8px}h2{font-size:18px;margin:0 0 6px}p{color:var(--muted);line-height:1.55;margin:0 0 18px}
ul{list-style:none;margin:0 0 22px;padding:0;display:grid;gap:10px}li{display:grid;gap:3px;min-width:0;overflow-wrap:anywhere;padding:13px 14px;border:1px solid var(--line);border-radius:12px;background:var(--field)}li span{font-size:13px;color:var(--muted)}
.warning{border-left:3px solid #fb7185;padding:10px 12px;background:#fb718512;color:light-dark(#9f1239,#fecdd3);border-radius:6px;margin-bottom:22px}.actions{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}
button{min-height:44px;border-radius:10px;padding:0 18px;font:inherit;font-weight:650;cursor:pointer}.deny{border:1px solid var(--line);background:var(--card);color:var(--ink)}.approve{border:1px solid var(--accent);background:var(--accent);color:light-dark(#fff,#09211d)}
.comparison{border:2px solid var(--accent);border-radius:12px;padding:16px;margin:18px 0}.comparison strong{display:block;font-size:32px;letter-spacing:.14em;overflow-wrap:anywhere}.comparison p{margin:8px 0 0}
.match{display:grid;gap:6px;margin:0 0 22px}.pairing-card-label{color:var(--muted);font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
.match-entry{position:relative;width:min(100%,268px)}.match-cells{display:flex;gap:4px}
.match-cell{flex:1 1 0;min-width:0;height:48px;display:grid;place-items:center;border:1px solid var(--line);border-radius:8px;background:var(--field);font:600 20px/1 ui-monospace,SFMono-Regular,monospace;font-variant-numeric:tabular-nums}
.match-cell:nth-child(4){margin-inline-start:8px}
.match-entry:focus-within .match-cell[data-current]{border-color:var(--accent);outline:2px solid var(--accent);outline-offset:1px}
.match input{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;background:transparent;color:transparent;caret-color:transparent;font-size:16px;opacity:.01;cursor:text}
.match p{margin:0;font-size:13px}#match-error{color:light-dark(#92400e,#fde68a)}#match-error:empty{display:none}
button:disabled{opacity:.45;cursor:wait}form[hidden]{display:none}
@media(max-width:480px){main{padding:20px}.actions{display:grid;grid-template-columns:1fr}.actions form,.actions button{width:100%}}`;

const STEP_UP_SCRIPT = `
const form = document.querySelector('form');
const matchField = document.getElementById('match-number');
const matchError = document.getElementById('match-error');
const cells = matchField ? document.querySelectorAll('.match-cell') : [];
if (matchField) matchField.addEventListener('input', () => {
  const digits = matchField.value.normalize('NFKC').replace(/\\D/g, '');
  matchField.value = digits.length > 6 ? '' : digits;
  if (digits.length > 6) {
    matchField.setAttribute('aria-invalid', 'true');
    matchError.textContent = ${JSON.stringify(pairingApprovalCopy.overlong)};
  } else {
    matchField.removeAttribute('aria-invalid');
    matchError.textContent = '';
  }
  cells.forEach((cell, index) => {
    cell.textContent = matchField.value[index] || '';
    cell.toggleAttribute('data-current', index === Math.min(matchField.value.length, cells.length - 1));
  });
});
function validNumber() {
  if (/^[0-9]{6}$/.test(matchField.value)) return true;
  matchField.setAttribute('aria-invalid', 'true');
  if (!matchError.textContent) matchError.textContent = ${JSON.stringify(pairingApprovalCopy.incomplete)};
  matchField.focus();
  return false;
}
// Enter in the field would otherwise submit the first button, Cancel.
matchField?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  if (validNumber()) form.querySelector('.approve').focus();
});
const status = document.createElement('div'); status.setAttribute('role','status'); form.after(status);
const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
const encode = value => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
form.addEventListener('submit', async event => {
  event.preventDefault();
  const decision = event.submitter?.value === 'deny' ? 'deny' : 'approve';
  const matchNumber = decision === 'approve' && matchField ? matchField.value : undefined;
  if (matchNumber !== undefined && !validNumber()) return;
  for (const item of form.querySelectorAll('button')) item.disabled = true;
  try {
    let response;
    if (decision === 'approve') {
      const options = JSON.parse(form.dataset.options);
      options.challenge = decode(options.challenge);
      options.allowCredentials = options.allowCredentials.map(item => ({...item, id:decode(item.id)}));
      const credential = await navigator.credentials.get({publicKey:options});
      if (!credential) throw new Error('The passkey prompt was cancelled.');
      response = {id:credential.id, rawId:encode(credential.rawId), type:credential.type, clientExtensionResults:credential.getClientExtensionResults(), response:{authenticatorData:encode(credential.response.authenticatorData), clientDataJSON:encode(credential.response.clientDataJSON), signature:encode(credential.response.signature), userHandle:credential.response.userHandle ? encode(credential.response.userHandle) : null}};
    }
    const result = await fetch(form.action, {method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({nonce:form.elements.nonce.value, decision, response, matchNumber})});
    const body = await result.json();
    form.hidden = true;
    if (!result.ok) {
      if (body.error === 'match_number_mismatch') {
        status.setAttribute('role', 'alert');
        const title = document.createElement('h2');
        title.textContent = ${JSON.stringify(pairingApprovalCopy.mismatchTitle)};
        const detail = document.createElement('p');
        detail.textContent = matchField.dataset.mismatch;
        status.append(title, detail);
        return;
      }
      status.textContent = body.error === 'match_number_invalid'
        ? ${JSON.stringify(pairingApprovalCopy.incomplete)}
        : body.error === 'target_changed'
          ? 'This changed since you asked. Nothing was applied; open a new request.'
          : body.error === 'account_signed_in'
            ? ${JSON.stringify(OWNER_DEVICE_SIGNED_IN_SENTENCE)}
          : body.error === 'session_ended'
            ? 'Your operator session ended; sign in again. Nothing was applied.'
            : body.error === 'commit_refused' && body.detail
              ? body.detail + ' Nothing was applied. Reopen this review to try again.'
              : body.error === 'not_pending'
                ? (matchField ? ${JSON.stringify(pairingApprovalCopy.decided)} : 'This request expired or was already decided. Nothing further was applied. Open a new request.')
                : 'The change was refused. Nothing was applied. Reopen this review to try again.';
      return;
    }
    status.textContent = body.status === 'denied'
      ? (matchField ? 'Cancelled. Nothing changed. The request is still waiting in Station.' : 'Cancelled. Nothing changed. You can close this page.')
      : form.dataset.success;
    if (body.secret) { const secret = document.createElement('code'); secret.textContent = body.secret; status.after(secret); status.textContent += ' Copy this token now; it will never be shown again.'; }
  } catch (error) { form.hidden = true; status.textContent = error.message + ' Nothing further will be submitted from this page. Reopen the review to check its status.'; }
});`;

function transactionStatusText(
  status: ConsentTransactionView['status'] | undefined,
  targetKind?: string,
): string {
  if (!status) return 'This request is closed.';
  if (status === 'approved' && targetKind === 'outside-agent-approval')
    return 'Approval recorded. Access activates only when the requesting client completes sign-in.';
  const messages: Record<ConsentTransactionView['status'], string> = {
    pending: 'This request is awaiting a decision.',
    approved: 'Applied. Return to Station.',
    denied: 'Cancelled. Nothing was applied.',
    expired: 'The review expired. Nothing was applied; open a new request.',
    target_changed:
      'This changed since you asked. Nothing was applied; open a new request.',
    session_ended:
      'Your operator session ended; sign in again. Nothing was applied.',
  };
  return messages[status];
}

function statusPage(title: string, detail: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body><main><div class="eyebrow">Station consent</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p><p>You can close this page and return to Station.</p></main></body></html>`;
}

/**
 * The review page. Rendered STRICTLY from the transaction's canonical
 * description — text derived from the transaction, nothing else — with the
 * one-use nonce embedded as a hidden form field. Passkey reviews alone add a
 * nonce-authorized script for WebAuthn; other reviews remain script-free.
 */
function reviewPage(
  transaction: ConsentTransactionView,
  nonce: string,
  passkey?: { options: unknown; scriptNonce: string },
  partition?: string,
): string {
  const description = transaction.description;
  const items = description.items
    .map(
      (item) =>
        `<li><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.detail)}</span></li>`,
    )
    .join('');
  const warning = description.warning
    ? `<div class="warning">${escapeHtml(description.warning)}</div>`
    : '';
  const details = description.details?.length
    ? `<details><summary>Account details</summary><ul>${description.details.map((item) => `<li><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.detail)}</span></li>`).join('')}</ul></details>`
    : '';
  const warnings = (description.warnings ?? [])
    .map((text) => `<div class="warning">${escapeHtml(text)}</div>`)
    .join('');
  const comparison = description.comparisonCode
    ? `<section class="comparison" aria-label="Comparison code"><span>Comparison code</span><strong>${escapeHtml(description.comparisonCode)}</strong><p>Check this matches the code shown where you started sign-in.</p></section>`
    : '';
  const matchDevice = description.matchNumberDeviceName ?? 'the device';
  const numberField =
    transaction.entry === 'match-number'
      ? `<div class="match">
<label class="pairing-card-label" for="match-number">${pairingApprovalCopy.numberLabel}</label>
<div class="match-entry">
<div class="match-cells" aria-hidden="true"><span class="match-cell" data-current></span>${'<span class="match-cell"></span>'.repeat(5)}</div>
<input id="match-number" name="matchNumber" inputmode="numeric" pattern="[0-9]{6}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" autofocus aria-describedby="match-help match-error" data-mismatch="${escapeHtml(pairingApprovalCopy.mismatchMessage(matchDevice))}">
</div>
<p id="match-help">${escapeHtml(pairingApprovalCopy.numberHelp(matchDevice))}</p>
<p id="match-error" role="alert"></p>
</div>`
      : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(description.title)}</title>
<style>${PAGE_STYLE}</style></head><body><main><div class="eyebrow">Station consent</div>
<h1>${escapeHtml(description.title)}</h1>
${comparison}${warnings}
${description.title !== description.summary ? `<p>${escapeHtml(description.summary)}</p>` : ''}
${items ? `<ul>${items}</ul>` : ''}
<form method="post" action="./${encodeURIComponent(transaction.id)}/decide${partition ? `?scope=${encodeURIComponent(partition)}` : ''}" ${passkey ? `novalidate data-success="${escapeHtml(transaction.target.kind === 'outside-agent-approval' ? 'Approval recorded. Access activates only when the requesting client completes sign-in.' : 'Applied. Return to Station.')}" data-options="${escapeHtml(JSON.stringify(passkey.options))}"` : ''}>
<input type="hidden" name="nonce" value="${escapeHtml(nonce)}">
${numberField}${details}${warning}
<div class="actions"><button class="deny" type="submit" name="decision" value="deny">${escapeHtml(description.denyLabel)}</button>
<button class="approve" type="submit" name="decision" value="approve">${escapeHtml(description.approveLabel)}</button></div>
</form>
</main>${passkey ? `<script type="module" nonce="${passkey.scriptNonce}">${STEP_UP_SCRIPT}</script>` : ''}</body></html>`;
}

interface ConsentListenerDeps {
  channel: ConsentChannelService;
  credentials: ConsentDecisionCredentialResolver;
  logger?: Logger;
  /**
   * Operator passkey enrollment (#3257, S2b). Absent, the enrollment routes
   * are not registered at all.
   */
  passkeys?: OperatorPasskeyEnrollmentService;
  sessions?: OperatorSessionService;
  /**
   * Whether somebody is signed in with an account in the browser that asks,
   * by the rule Station's own addresses use. This Station's requests are then
   * not decided there, whatever the device or its review cookie may do.
   */
  accountSignedIn?: (request: Request) => boolean;
}

function parseConsentSessionCookie(
  value: string | undefined,
  expectedName: string,
): string | undefined {
  if (!value || value.length > 4_096) return undefined;
  const matches: string[] = [];
  for (const segment of value.split(';')) {
    const separator = segment.indexOf('=');
    if (separator <= 0) continue;
    const name = segment.slice(0, separator).trim();
    if (name !== expectedName) continue;
    const candidate = segment.slice(separator + 1).trim();
    if (!CONSENT_SESSION_PATTERN.test(candidate)) return undefined;
    matches.push(candidate);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

type ListenerAuthority = ConsentDecisionAuthority;

/**
 * A person's own requests live in a partition of their own, are bound to them
 * and stay theirs to decide; only this Station's are its owner's.
 */
const signedInElsewhere = (
  deps: ConsentListenerDeps,
  request: Request,
  partition: string,
): boolean =>
  partition === deps.channel.tenantId &&
  deps.accountSignedIn?.(request) === true;

/**
 * Resolves the caller's decision authority for one transaction, or null.
 * Device-session credential first (operator identity or a consent:decide
 * promotion); the transaction-bound consent session second.
 */
function resolveListenerAuthority(
  deps: ConsentListenerDeps,
  request: Request,
  transactionId: string,
  partition: string,
  store: ConsentListenerStore,
): ListenerAuthority | null {
  if (signedInElsewhere(deps, request, partition)) return null;
  const cookieHeader = request.headers.get('cookie') ?? undefined;
  const deviceCredential = parseDeviceSessionCookie(
    cookieHeader,
    (candidate) =>
      deps.credentials.verifyOperatorCredential(candidate) ||
      deps.credentials.identifyDevice(candidate) !== null,
  );
  if (deviceCredential !== undefined && partition === deps.channel.tenantId) {
    const authority = consentDecisionAuthority(
      deps.credentials,
      deviceCredential,
    );
    if (
      authority !== null &&
      store.allowsDecisionAuthority(partition, transactionId, authority)
    )
      return authority;
  }
  const sessionSecret = parseConsentSessionCookie(
    cookieHeader,
    store.get(partition, transactionId)?.target.kind === 'task-connection-add'
      ? TASK_REVIEW_COOKIE
      : CONSENT_SESSION_COOKIE,
  );
  if (
    sessionSecret !== undefined &&
    store.verifyDecisionSession(partition, transactionId, sessionSecret)
  ) {
    return 'consent-session';
  }
  return null;
}

/**
 * The consent origin as proven by this request's own Host header, or null
 * when the Host is unusable or names a different port than the one this
 * listener was configured with. The hostname is deliberately the
 * request-visible one (decision 4) — only the PORT is pinned. The one
 * exception is the configured `STATION_TRUSTED_CONSENT_ORIGIN`, whose exact
 * host is accepted and yields that origin.
 */
function requestConsentOrigin(
  hostHeader: string | undefined,
  consentPort: number,
  trustedOrigin: string | null,
): string | null {
  if (!hostHeader) return null;
  // Behind an HTTPS mapping the Host is the mapped name, not the consent
  // port. Only the exact configured host qualifies; the Origin header must
  // then equal the configured origin, so any other https origin still fails.
  if (
    trustedOrigin !== null &&
    hostHeader.toLowerCase() === new URL(trustedOrigin).host
  ) {
    return trustedOrigin;
  }
  let url: URL;
  try {
    url = new URL(`http://${hostHeader}`);
  } catch {
    return null;
  }
  const port = url.port === '' ? '80' : url.port;
  if (port !== String(consentPort)) return null;
  return url.origin;
}

function consentNotFound(c: Context): Response {
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    c.header(name, value);
  return c.html(statusPage('Not found', 'Nothing here.'), 404);
}

export function createConsentApp(deps: ConsentListenerDeps): Hono {
  const app = new Hono();
  app.use('*', async (_context, next) => deps.channel.withPublication(next));
  app.notFound(consentNotFound);
  registerConsentRoutes(
    app,
    deps,
    outsideAgentConsentStore(deps.channel.store),
  );
  return app;
}

/** Also used by the isolated, non-distributable outside-agent composition until R6 (#4115). */
export function registerConsentRoutes(
  app: Hono,
  deps: ConsentListenerDeps,
  store: ConsentListenerStore = deps.channel.store,
): void {
  app.use('*', async (context, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!context.res.headers.has(name)) context.res.headers.set(name, value);
    }
  });
  app.use('*', async (context, next) => {
    const publication = deps.channel.publication;
    if (
      publication &&
      context.req.path.startsWith('/consent/') &&
      (!publication.consentOrigin ||
        context.req.header('host') !== new URL(publication.consentOrigin).host)
    )
      return context.html(
        statusPage(
          'Review unavailable',
          'The private HTTPS approval route is unavailable. Check Routes in Station settings.',
        ),
        403,
      );
    return next();
  });

  const stepUpSession = (cookie: string | undefined) => {
    const secret = parseOperatorSessionCookie(cookie);
    const credential = parseDeviceSessionCookie(
      cookie,
      (candidate) => deps.credentials.identifyDevice(candidate) !== null,
    );
    const session =
      secret && credential ? deps.sessions?.resolve(secret, credential) : null;
    return session && secret && credential
      ? { session, secret, credential }
      : null;
  };
  app.post(
    '/consent/:id/decide',
    bodyLimit({ maxSize: 32 * 1024 }),
    async (c, next) => {
      const transaction = store.get(deps.channel.tenantId, c.req.param('id'));
      if (transaction?.ceremony !== 'webauthn') return next();
      c.header('Cache-Control', 'no-store');
      if (signedInElsewhere(deps, c.req.raw, deps.channel.tenantId))
        return c.json({ error: 'account_signed_in' }, 403);
      const origin = deps.channel.trustedOrigin;
      if (
        !origin ||
        !deps.channel.acceptsReviewOrigin(
          transaction.id,
          deps.channel.tenantId,
          origin,
        ) ||
        c.req.header('host') !== new URL(origin).host ||
        c.req.header('origin') !== origin ||
        c.req.header('sec-fetch-site') !== 'same-origin'
      )
        return c.json({ error: 'origin_mismatch' }, 403);
      if (
        c.req.header('content-type')?.split(';')[0].trim() !==
        'application/json'
      )
        return c.json({ error: 'invalid_request' }, 400);
      const body = await c.req
        .json<{
          decision?: unknown;
          nonce?: unknown;
          matchNumber?: unknown;
          response?: AuthenticationResponseJSON;
        } | null>()
        .catch(() => null);
      const actor = stepUpSession(c.req.header('cookie'));
      if (!actor || transaction.operatorSessionId !== actor.session.sessionId)
        return c.json({ error: 'not_found' }, 404);
      const denied = body?.decision === 'deny';
      const assertion = denied ? undefined : body?.response;
      if (
        typeof body?.nonce !== 'string' ||
        (!denied && (typeof assertion?.id !== 'string' || !assertion.response))
      )
        return c.json({ error: 'assertion_required' }, 403);
      const result = await store.decide(
        deps.channel.tenantId,
        transaction.id,
        denied ? 'denied' : 'approved',
        body.nonce,
        denied ? 'operator-session' : 'operator-passkey',
        {
          sessionId: actor.session.sessionId,
          ...(!denied && Object.hasOwn(body, 'matchNumber')
            ? { matchNumber: body.matchNumber }
            : {}),
          verify: assertion
            ? (challenge) =>
                deps.sessions!.verifyStepUp(
                  actor.secret,
                  actor.credential,
                  assertion,
                  challenge,
                )
            : undefined,
        },
      );
      deps.logger?.info('Operator step-up decision', {
        ...(transaction.entry === 'match-number' ? {} : { id: transaction.id }),
        result: result.ok ? result.status : result.reason,
      });
      return result.ok
        ? c.json({
            status: result.status,
            ...(result.secret ? { secret: result.secret } : {}),
          })
        : c.json(
            {
              error: result.reason,
              ...(result.reason === 'commit_refused' && result.detail
                ? { detail: result.detail }
                : {}),
            },
            409,
          );
    },
  );

  app.get('/consent/:id', (c) => {
    const id = c.req.param('id');
    const partition = c.req.query('scope') ?? deps.channel.tenantId;
    if (
      !/^[A-Za-z0-9:_-]{1,128}$/.test(partition) ||
      new URL(c.req.url).searchParams.getAll('scope').length > 1
    )
      return c.html(
        statusPage('Decision refused', 'Invalid consent scope.'),
        403,
      );
    // Review MED 3: rendering is a WRITE — it replaces the one-use nonce and
    // appends audit — and the transaction cookie's site (not origin) scoping
    // means same-site plugin code can fire credentialed cross-origin GETs
    // whose responses it cannot read but whose side effects still run. Only
    // a top-level document navigation may render: a fetch/XHR/iframe-shaped
    // GET is refused BEFORE any store access, so it can neither invalidate
    // the nonce on the user's open review page nor grow the audit trail.
    if (
      c.req.header('sec-fetch-mode') !== 'navigate' ||
      c.req.header('sec-fetch-dest') !== 'document'
    ) {
      consentDecisionOps.add(1, {
        result: 'refused',
        reason: 'review_fetch_metadata',
      });
      return c.html(
        statusPage(
          'Open this page directly',
          'The consent review only renders as a normal browser page navigation.',
        ),
        403,
      );
    }
    const transaction = store.get(deps.channel.tenantId, id);
    if (transaction?.ceremony === 'webauthn') {
      if (signedInElsewhere(deps, c.req.raw, deps.channel.tenantId))
        return c.html(
          statusPage('Only for the owner', OWNER_DEVICE_SIGNED_IN_SENTENCE),
          403,
        );
      const origin = deps.channel.trustedOrigin;
      const actor = stepUpSession(c.req.header('cookie'));
      if (
        !origin ||
        !deps.channel.acceptsReviewOrigin(id, partition, origin) ||
        c.req.header('host') !== new URL(origin).host ||
        !actor ||
        actor.session.sessionId !== transaction.operatorSessionId
      )
        return c.html(
          statusPage(
            'Review unavailable',
            'Sign in with the browser that requested this change.',
          ),
          403,
        );
      const rendered = store.renderReview(deps.channel.tenantId, id);
      if (!rendered.ok)
        return c.html(
          statusPage(
            'Review unavailable',
            transactionStatusText(rendered.status, transaction?.target.kind),
          ),
          409,
        );
      const challenge = store.passkeyChallenge(
        deps.channel.tenantId,
        id,
        rendered.nonce,
        actor.session.sessionId,
      )!;
      const scriptNonce = randomUUID();
      return c.html(
        reviewPage(rendered.transaction, rendered.nonce, {
          scriptNonce,
          options: deps.sessions!.stepUpOptions(challenge),
        }),
        200,
        {
          'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${scriptNonce}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
        },
      );
    }
    const authority = resolveListenerAuthority(
      deps,
      c.req.raw,
      id,
      partition,
      store,
    );
    if (authority === null) {
      if (signedInElsewhere(deps, c.req.raw, partition))
        return c.html(
          statusPage('Only for the owner', OWNER_DEVICE_SIGNED_IN_SENTENCE),
          403,
        );
      // No transaction detail leaks to an unauthenticated caller — not even
      // whether the id exists.
      return c.html(
        statusPage(
          'Sign in to Station first',
          'This review page can only be opened by the Station operator, a device promoted to decide consent, or the Station page that requested it.',
        ),
        403,
      );
    }
    const origin = deps.channel.trustedOrigin;
    if (origin && !deps.channel.acceptsReviewOrigin(id, partition, origin)) {
      return c.html(
        statusPage(
          'Review unavailable',
          'The approval address changed. Open a new request from Station.',
        ),
        403,
      );
    }
    const rendered = store.renderReview(partition, id, authority);
    if (!rendered.ok) {
      if (rendered.reason === 'not_found') {
        return consentNotFound(c);
      }
      if (rendered.reason === 'render_limited') {
        // Review MED 3: the per-transaction render budget is exhausted. The
        // most recently minted nonce is still valid, so an already-open
        // review page can still decide; otherwise the request must be
        // re-opened.
        return c.html(
          statusPage(
            'Too many review opens',
            'This request was opened too many times and will not render again. Decide on the already-open review page, or open a new request.',
          ),
          429,
        );
      }
      return c.html(
        statusPage(
          'Request already decided',
          transactionStatusText(rendered.status, transaction?.target.kind),
        ),
      );
    }
    return c.html(
      reviewPage(
        rendered.transaction,
        rendered.nonce,
        undefined,
        partition === deps.channel.tenantId ? undefined : partition,
      ),
    );
  });

  app.post('/consent/:id/decide', async (c) => {
    const id = c.req.param('id');
    const partition = c.req.query('scope') ?? deps.channel.tenantId;
    if (
      !/^[A-Za-z0-9:_-]{1,128}$/.test(partition) ||
      new URL(c.req.url).searchParams.getAll('scope').length > 1
    )
      return c.html(
        statusPage('Decision refused', 'Invalid consent scope.'),
        403,
      );
    const state = deps.channel.state();
    const consentPort = state.status === 'listening' ? state.port : null;
    const refuse = (reason: string, title: string, detail: string) => {
      consentDecisionOps.add(1, { result: 'refused', reason });
      deps.logger?.warn('Consent decision refused', { id, reason });
      return c.html(statusPage(title, detail), 403);
    };

    // 1+2: exact Origin === the consent origin derived from this request's
    // Host (port-pinned). Both header absences refuse.
    const expectedOrigin =
      consentPort === null
        ? null
        : requestConsentOrigin(
            c.req.header('host'),
            consentPort,
            deps.channel.trustedOrigin,
          );
    if (
      expectedOrigin === null ||
      !deps.channel.acceptsReviewOrigin(id, partition, expectedOrigin)
    ) {
      return refuse(
        'origin_unresolvable',
        'Decision refused',
        'This request did not arrive at the consent listener the way a review page submission does.',
      );
    }
    // Review LOW 6: the Origin header is matched EXACTLY, never parsed and
    // re-serialized. A real browser sends the canonical serialization; any
    // value that would only match after canonicalization (trailing slash,
    // uppercase scheme, default port spelled out) did not come from a
    // browser's Origin header and is refused.
    //
    // archive#3752: `null` stays REFUSED here, and the page's own
    // `Referrer-Policy` was fixed instead (see SECURITY_HEADERS). Admitting
    // `null` was this fix's first shape; independent review was right that
    // it deletes a proof rather than restoring one — it makes Fetch Metadata
    // alone load-bearing, and while script cannot set those headers, script
    // CAN induce a browser to generate a user-activated navigation. Keeping
    // both means an attacker must defeat two independent browser guarantees.
    const origin = c.req.header('origin');
    if (origin === undefined || origin !== expectedOrigin) {
      return refuse(
        'origin_mismatch',
        'Decision refused',
        'Decisions are only accepted from the consent review page itself.',
      );
    }

    // 3: expected Fetch Metadata for a same-origin, user-activated, TOP-LEVEL
    // form navigation. A script-shaped POST (fetch/XHR) carries none of
    // these. `sec-fetch-dest: document` is required so the comment's
    // "top-level" is derived rather than assumed (review LOW): a nested
    // navigation reports `iframe`/`frame`, and a real approve click reports
    // `document` — confirmed against a live browser trace of this exact
    // submission.
    if (
      c.req.header('sec-fetch-site') !== 'same-origin' ||
      c.req.header('sec-fetch-mode') !== 'navigate' ||
      c.req.header('sec-fetch-dest') !== 'document' ||
      c.req.header('sec-fetch-user') !== '?1'
    ) {
      return refuse(
        'fetch_metadata',
        'Decision refused',
        'Decisions can only be submitted from the consent review page.',
      );
    }

    // 4: an authenticated consent session.
    const authority = resolveListenerAuthority(
      deps,
      c.req.raw,
      id,
      partition,
      store,
    );
    if (authority === null) {
      if (signedInElsewhere(deps, c.req.raw, partition))
        return refuse(
          'account_signed_in',
          'Only for the owner',
          OWNER_DEVICE_SIGNED_IN_SENTENCE,
        );
      return refuse(
        'unauthenticated',
        'Sign in to Station first',
        'No consent-decision session accompanied this submission.',
      );
    }

    const body = await c.req
      .parseBody()
      .catch(() => ({}) as Record<string, unknown>);
    const decisionField = body.decision;
    const decision: ConsentDecision | null =
      decisionField === 'approve'
        ? 'approved'
        : decisionField === 'deny'
          ? 'denied'
          : null;
    if (decision === null) {
      return refuse(
        'decision_invalid',
        'Decision refused',
        'The submission did not carry a valid decision.',
      );
    }
    const nonce = typeof body.nonce === 'string' ? body.nonce : undefined;

    // 5+6: one-use nonce, pending status, and target revalidation — all
    // inside the store's atomic decide.
    const result = await store.decide(
      partition,
      id,
      decision,
      nonce,
      authority,
    );
    if (!result.ok) {
      switch (result.reason) {
        case 'not_found':
          consentDecisionOps.add(1, { result: 'refused', reason: 'not_found' });
          return c.html(
            statusPage(
              'Request not found',
              'This consent link is no longer valid.',
            ),
            404,
          );
        case 'not_pending':
          consentDecisionOps.add(1, {
            result: 'refused',
            reason: 'not_pending',
          });
          return c.html(
            statusPage(
              'Request already decided',
              transactionStatusText(
                result.status,
                store.get(deps.channel.tenantId, id)?.target.kind,
              ),
            ),
            409,
          );
        case 'target_changed':
          consentDecisionOps.add(1, {
            result: 'refused',
            reason: 'target_changed',
          });
          deps.logger?.warn('Consent decision refused: target changed', {
            id,
          });
          return c.html(
            statusPage(
              'Nothing was granted',
              result.detail ??
                'The requested target changed after this review was opened.',
            ),
            409,
          );
        case 'commit_refused':
          consentDecisionOps.add(1, {
            result: 'refused',
            reason: 'commit_refused',
          });
          deps.logger?.warn('Consent approval commit refused', { id });
          return c.html(
            statusPage(
              'Nothing was granted',
              result.detail ?? 'The approval could not be committed.',
            ),
            503,
          );
        default:
          // nonce_missing / nonce_invalid / decision_in_flight.
          return refuse(
            result.reason,
            'Decision refused',
            'This submission did not come from the current review page. Nothing was granted — re-open the review page to decide.',
          );
      }
    }
    consentDecisionOps.add(1, { result: result.status });
    deps.logger?.info('Consent decision recorded', {
      id,
      decision: result.status,
      via: authority,
    });
    const view = store.get(deps.channel.tenantId, id);
    return c.html(
      result.status === 'approved'
        ? statusPage(
            'Approved',
            view
              ? view.effect?.status === 'winding-down'
                ? `${view.description.title} — approved. Runtime cleanup is still winding down under operation ${view.effect.operationId}.`
                : view.effect?.status === 'incomplete'
                  ? `${view.description.title} — approved, but runtime cleanup is incomplete under operation ${view.effect.operationId}. Retry from Apps › Library.`
                  : view.effect?.status === 'superseded'
                    ? `${view.description.title} — approved, but the plugin changed again while runtime state was reconciling. Check Apps › Library for the current state.`
                    : `${view.description.title} — approved. The requester is ready to continue.`
              : 'The request was approved.',
          )
        : statusPage(
            'Denied',
            'Nothing was granted. The requester stays without this access.',
          ),
    );
  });

  if (deps.passkeys) {
    registerOperatorPasskeyEnrollmentRoutes(app, {
      service: deps.passkeys,
      channel: deps.channel,
      credentials: deps.credentials,
      logger: deps.logger,
      refusalBesideAccount: (request) =>
        signedInElsewhere(deps, request, deps.channel.tenantId)
          ? OWNER_DEVICE_SIGNED_IN_SENTENCE
          : undefined,
    });
  }

  if (deps.sessions)
    registerOperatorSignInRoutes(app, {
      service: deps.sessions,
      channel: deps.channel,
      credentials: deps.credentials,
      logger: deps.logger,
      refusalBesideAccount: (request) =>
        signedInElsewhere(deps, request, deps.channel.tenantId)
          ? statusPage('Only for the owner', OWNER_DEVICE_SIGNED_IN_SENTENCE)
          : undefined,
    });

  app.all('*', consentNotFound);

  assertConsentListenerRouteCoverage(app.routes);
}

export interface ConsentListener {
  port: number;
  close: () => Promise<void>;
}

type ConsentListenerStart =
  | { status: 'listening'; listener: ConsentListener }
  | { status: 'unavailable'; reason: string };

/**
 * Binds the consent listener. UNLIKE the MCP frame proxy this never degrades
 * silently: a bind failure is reported as a structured unavailable state that
 * the caller records on the ConsentChannelService, which makes every
 * authority-bearing approval refuse truthfully (owner decision 3) while
 * Station's main surface stays usable.
 */
export async function startConsentListener(opts: {
  app: Hono;
  port: number;
  host?: string;
  logger?: Logger;
}): Promise<ConsentListenerStart> {
  let server: Server;
  try {
    server = createAdaptorServer({
      fetch: opts.app.fetch,
      ...(opts.host ? { hostname: opts.host } : {}),
    }) as Server;
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `The consent listener failed to start: ${sanitizedTransportError(error).message}`,
    };
  }
  try {
    const { port } = await listenerLink().listen('consent', server, {
      port: opts.port,
      ...(opts.host ? { host: opts.host } : {}),
    });
    return {
      status: 'listening',
      listener: { port, close: () => closeStableListener(server) },
    };
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `The consent listener failed to bind port ${opts.port}: ${sanitizedTransportError(error).message}`,
    };
  }
}
