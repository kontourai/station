# Outside-client passkey consent: R2b evidence

> **Status: implementation evidence, 2026-10-24.** Retained for #4115 and the
> R2b review. The compiled release refusal remains through R6. This is an
> isolated source/test/render receipt, not outside-client feature qualification.

## Boundary reviewed

**REASONED:** [The adapter](../../src-server/services/outside-agent/consent-service.ts)
creates S4 WebAuthn transactions for approval, denial, grant change/revocation,
and redirect/CORS origin add/remove. Its [typed targets](../../src-server/services/outside-agent/consent-targets.ts)
serialize the same canonical target that the
[management service](../../src-server/services/outside-agent/management-service.ts)
uses for host decisions. Commit calls that service under its synchronous SQLite
decision span; it checks the live initiating session again at that mutation seam.
The deciding passkey, rather than an assumed session key, becomes the approval
actor. There is no step-up window or OAuth secret in an effect.

**REASONED:** Approval records intent. Code exchange still owns activation and
supersession. Change updates the existing grant within its original requested
scope and absolute expiry ceiling. The shared target includes sorted requested
scopes; the grant digest binds the complete current authority. Revocation uses
R2a's current-selection fields (`selectedAccessLevel`, `selectedScopes`,
`projectScope`, `expiresAt`) plus reason and expected grant version/digest.
These are the reviewed access being removed, never a replacement grant.

**REASONED:** `outside-agent-denial` is a separate request-bound passkey action.
Confirming **Deny request with passkey** denies the OAuth request through the
shared service. **Cancel review** uses S4's initiating-session cancellation:
it closes only the consent transaction and leaves the OAuth request unchanged.
Selection is frozen before assertion; changing Project, expiry or selected
supersessions requires a new review. Full cannot pass the parsed action schema.

**REASONED:** The runtime guard still refuses `/api/outside-agent/*` before
admission. The production consent listener additionally refuses an outside
transaction on its shared review/decision paths before rendering a nonce,
writing audit or deciding. No environment/configuration switch enables it.
The tests explicitly compose the route registrars without the release wrappers;
no released application mounts the management adapter. This is the intended
R1–R5 non-distributable composition boundary, not production OAuth acceptance.

## Executed boundary checks

**EXECUTED:** At source `56c1f2383139882011cc9099fbb918f574028355`, the following
command passed **372 checks across five files** (32.99 seconds):

```bash
npm run test:focused -- \
  src-server/routes/outside-agent/__tests__/consent-routes.test.ts \
  src-server/routes/outside-agent/__tests__/host-routes.test.ts \
  src-server/runtime/consent/__tests__/operator-sessions.test.ts \
  src-server/runtime/bootstrap/__tests__/outside-agent-release-guard.test.ts \
  src-server/security/__tests__/pairing-route-scopes.test.ts
```

**EXECUTED:** The new file owns **57 checks**, measured at 8.69 seconds in an
isolated run. Eight operation cases each exercise wrong-transaction assertion,
valid commit, replay, five-minute expiry, expected-state refusal, server-side
cancellation, a session ended after revalidation, and refusal of host/Device/raw
operator/generic consent authorities. Additional checks exercise stable Project
identity, comparison-code visibility, exact redirects, remote warnings,
unselected and explicit supersessions, exchange-time activation, 32 KiB caps,
duplicate JSON fields, origin/Fetch Metadata, literal route declarations and
both compiled guards. Policy ABA tests add then remove another origin: restoring
the list's bytes does not restore its reviewed revision.

**EXECUTED:** The fixture uses private temporary homes, real pairing, host-confirmed
software passkey enrollment, real sign-in and `@simplewebauthn/server` signature/UV
verification. The runtime-admission principal stamp is the fixture boundary;
this does not claim a full production HTTP-middleware or browser passkey journey.

**EXECUTED:** Required foreground commands completed: `npm run content:excluded-names`,
`npm run typecheck:server-tests`, `npm run typecheck:ui`,
`npm run typecheck:connect`, `npm run lint:check`, and `npm run test:repo-scans`
(**690 checks / 65 files**, 131.04 seconds). The clean checkout first needed
`npm run build:connect` for its exported declaration files. No e2e spec was added.

**EXECUTED:** The branch code-health gate against R2a reported no introduced dead
code or duplication and six advisory complexity findings. **REASONED:** The
new route checks deliberately keep independent authority, origin, bounded-input,
path/operation and service-refusal branches at the owning route; the description
covers six distinct target kinds, and the shared fixture owns their private
stores and real authentication setup. These findings remain advisory; estimated
coverage is not executed coverage.

## Fault injection from a clean commit

**EXECUTED:** Before injection, HEAD was
`56c1f2383139882011cc9099fbb918f574028355`, `git status --porcelain` was empty,
and the new file passed 57/57. Every variant ran that exact file through
`npm run test:focused`; it failed at the named assertion, rather than import,
selection, compilation or timeout. Each restoration compared current bytes with
the injected bytes before writing the saved original, compared the result with
`git show HEAD:<path>`, reran 57/57 green and confirmed a clean tree. The preceding
restoration was the next fault's identical-source baseline. No fault was committed.

| EXECUTED fault | Boundary assertion that failed | Injected outcome | Restored outcome |
| --- | --- | --- | --- |
| Replace approval's Project fingerprint binding with `null` | `Project slug reuse after review refuses at the actual passkey commit` | Unreviewed replacement Project committed: expected 409, received 200. Two assertions failed, exit 1. | Byte-exact, 57/57 green, exit 0 |
| Ignore reviewed policy revision and fingerprint the supplied old revision | Both `policy revision alone invalidates an otherwise identical review` cases | Stale redirect/CORS action committed after ABA: expected 409, received 200. Two assertions failed, exit 1. | Byte-exact, 57/57 green, exit 0 |
| Bypass outside-target refusal on the production consent listener | `compiled guard refuses new consent review/decision routes with no nonce, audit or domain writes` | A blocked review rendered: expected 404, received 200. One assertion failed, exit 1. | Byte-exact, 57/57 green, exit 0 |

**EXECUTED:** Restored SHA-256:

- `src-server/services/outside-agent/management-service.ts`:
  `f6813307917160691badcae605b8c314dc65a18d40a0b622a4db4f31e2f1a16d`
- `src-server/security/outside-agent-release-guard.ts`:
  `a5061dc85cbe43963da737b6279d9aeb2d94b1709dd84211465a3f5e3c5e1aeb`

## Rendered review pages

**EXECUTED:** These unedited Chromium captures render actual review HTML returned
by the consent registrar, with real private stores and synthetic clients, from
`56c1f2383139882011cc9099fbb918f574028355`. A temporary loopback snapshot server
served those HTML bytes on non-default port 43490; it did not expose an OAuth
service or authorize a client. All eight 390px pages and the 1280px approval
page were opened and visually inspected. Layout measurements found no horizontal
overflow after long identifiers were wrapped. The screenshots establish rendered
review content, not browser assertions or a real OAuth login.

**EXECUTED:** The collaborative preview returned
`Preview automation snapshot timed out after 15000ms.` twice on the same open
tab. Playwright captured the retained images after that fallback. The fixture
uses no real provider, operator data, everyday home or default application port.

| EXECUTED review | Inspected capture |
| --- | --- |
| Approval, remote redirect, code and unselected supersession | [390px](../learn/media/outside-agent-r2b-approve.png), [desktop](../learn/media/outside-agent-r2b-approve-desktop.png) |
| Pending-request denial | [390px](../learn/media/outside-agent-r2b-deny.png) |
| Grant revocation | [390px](../learn/media/outside-agent-r2b-revoke.png) |
| In-place Project/expiry change | [390px](../learn/media/outside-agent-r2b-change.png) |
| Redirect origin add | [390px](../learn/media/outside-agent-r2b-redirect-add.png) |
| Redirect origin remove | [390px](../learn/media/outside-agent-r2b-redirect-remove.png) |
| CORS origin add | [390px](../learn/media/outside-agent-r2b-cors-add.png) |
| CORS origin remove | [390px](../learn/media/outside-agent-r2b-cors-remove.png) |

### Current review images

The linked images were refreshed from the same isolated consent fixture after
Device matching-number entry was added. The fixture renders the registrar’s
HTML in Chromium with synthetic clients and private stores. The approval
images show the remote redirect warning and distinguish the displayed Project
name from its slug. The dated execution records above and below retain their
original source revisions.

## Remaining qualification

**REASONED — not executed here:** R3–R6 still own the exposed OAuth server,
Connections entry/selection flow, real Claude/Codex login and timed completion,
transport cancellation, physical/synced/hybrid passkeys, real DNS/TLS, hosted,
native, release and production qualification. The compiled refusal remains.
There is no unresolved R2b decision: denial versus cancellation follows S4,
and all access-change semantics remain those of the shared R2a service.

## Round 1 review fixes (2026-10-24)

**EXECUTED:** Source `cc7823687711769bc4c2efbd7f77409d6ac090ef` passed
401 checks across the five focused files listed above plus
`src-server/runtime/consent/__tests__/consent-listener.test.ts`. The outside
consent route suite now owns 65 checks. It exercises current Project display
names, rename without changing the bound Project ID, global scope, before/after
Project changes, separate capitalized remote/intent warnings, the prominent
comparison code and instruction, and reload of a decided approval. The compiled
consent guard's response body and security headers match an authenticated unknown
ID; neither route renders a nonce or changes the audit/domain state.

**REASONED:** The removed `expectedRedirectPolicyRevision` target field was
redundant. `#requestFingerprint` hashes the full request, registration digest and
current redirect-policy revision; `#prepare` validates the action's expected
request fingerprint before deriving a review or committing. **EXECUTED:** Both
approval and denial refuse after a redirect-policy ABA even when the origin list
returns to identical bytes. The canonical consent fingerprint continues to bind
the stable Project ID; display names are resolved from live authority when the
review description is created.

**REASONED:** The design route table now says the two per-ID GET routes require
an operator session, and transaction status requires its initiating session.
The inventory omits comparison codes for sessions, while passkey review
intentionally displays the code for the same human to compare across devices.
No host read route was added.

### Crafted-name fault proof

**EXECUTED:** At the clean source commit above, the outside consent route suite
passed 65/65. Restoring the old `safeLabel` implementation (only removing Cc/Cf)
made exactly five crafted-name cases fail, with 60 checks still passing and exit
1. These cover whitespace, Hangul fillers including U+3164, zero-width/default
ignorable and Braille blank characters, U+2028/U+2029-only names, and separators
inside a spoofed name. Failures reported the unsafe rendered client label at the
owning consent route. There was no import, timeout or prerequisite failure.

**EXECUTED:** Before restoration, the source still matched the injected bytes.
Restoration reproduced both the saved original and `git show HEAD:<path>` bytes;
the checkout was clean before recapture. The restored suite passed 65/65, exit 0.
The restored management-service SHA-256 is
`f397074c715a89444ee28bde3ddbe0663d0db691715f6f198886a11c3088bd92`.
No injected fault was committed.

### Recaptured review pages

**EXECUTED:** All nine prior outside review captures were recaptured from the
committed source above, plus a [loopback approval](../learn/media/outside-agent-r2b-approve-loopback.png)
whose invisible-only name renders as `(unnamed)`. Each of the ten images was
opened and visually inspected, including remote approval at 390px and 1280px,
loopback approval, denial, change, revocation and all four allowlist actions.
All 390px pages measured `scrollWidth = innerWidth = 390`. The four allowlist
images retained identical bytes. Comparison instructions, warning separation,
Project names, escaping, readable wrapping and 44px action controls were checked.

**EXECUTED:** A private snapshot server on loopback port 43491 served the actual
registrar's HTML without editing it. The collaborative preview first returned
`Preview automation navigate timed out after 15000ms.`; retrying the same step
failed with a transport send error to the local MCP endpoint. Playwright then
captured the retained images. These are rendering receipts using private stores
and synthetic clients, not a browser assertion or real OAuth sign-in. The
compiled release refusal and all remaining qualification limits above remain.

**EXECUTED:** Foreground `content:excluded-names`, `typecheck:server-tests`,
`typecheck:ui` and `typecheck:connect` passed. The reported main-branch
`runtime-http` file-preview defect was outside this fix and was not changed.

## Round 2 review fixes (2026-10-24)

**EXECUTED:** Source `7c31a9fda8b3b5b9ad4687ee28444c0e417ca540` passed
464 checks across the prior six focused suites plus `oauth-store.test.ts` and
`oauth-concurrency.test.ts`. The consent route suite owns 72 checks. Approval
and change reviews show `Project` and `Project slug` as separate labelled items;
the change review also separates `Before Project` and `Before Project slug`.
The exact name `Alpha workspace (alpha)` with slug `beta` is covered at the
consent registrar, including the prior scope on change pages.

**EXECUTED:** Client and Project names use the same sanitizer and fall back to
`(unnamed)` unless the sanitized result contains a Unicode letter or number.
Route cases cover combining marks U+0300/U+0301, U+1D159, private-use
U+E000/U+F8FF, unassigned U+0378 and U+FFFF, alongside the earlier invisible-name
cases and a non-ASCII letter/number positive control. Recovery tombstone labels
use this same name sanitizer, with store-level retirement/recovery checks.
The approval warning now says effects occur when the client completes sign-in,
consistent with reload and success. Foreground excluded-name scanning and the
server-tests, UI and Connect typecheck lanes passed.

### Project-lookalike fault proof

**EXECUTED:** At the clean source commit above, the eight-suite baseline passed
464/464. Restoring name-then-slug rendering in the production management service
made the route suite fail 14 checks with 58 still passing, exit 1. The named
`approval keeps a Project lookalike separate from its real slug` assertion
expected separate `Project` and `Project slug` items but received
`Project: Alpha workspace (alpha) (beta)`. The change review and crafted-name
Project assertions also failed. These were assertion failures, with no import,
selection, prerequisite or timeout failure.

**EXECUTED:** Restoration first verified that the source still matched the
injected bytes, then reproduced the saved original and `git show HEAD:<path>`
byte-for-byte. The checkout was clean before the restored route suite passed
72/72, exit 0. Restored management-service SHA-256:
`eea0af5251baa17cd11237d1257111aa9f938ff020113e6201fc2e1088a4e752`.
No injected fault was committed.

### Recaptured identity reviews

**EXECUTED:** The collaborative browser rendered actual registrar HTML served
unchanged by a private loopback snapshot server on port 43492. The
[390px approval](../learn/media/outside-agent-r2b-approve.png),
[1280px approval](../learn/media/outside-agent-r2b-approve-desktop.png) and
[390px change](../learn/media/outside-agent-r2b-change.png) were recaptured from
the source commit above and each saved image was opened and visually inspected.
Both Project names in the change fixture are `Alpha workspace (alpha)`;
the independently labelled slugs are `alpha` before and `beta` after.
The approval fixture also selects `beta`, replacing the prior supersession
example with the exact lookalike. Narrow pages measured
`scrollWidth = innerWidth = 390`, with readable wrapping and 44px action controls.
Snapshots preserve the complete page at the named CSS widths; these are render
receipts, not browser passkey assertions or a real OAuth sign-in.
The other seven images retain their round 1 bytes and captured revisions as
historical examples, including their older combined Project labels where shown.

**EXECUTED:** The single
`HTTP data-change effects: POST /api/projects/fixture/file-preview/visual (200)`
case failed on fetched `origin/main` at
`993a6f0a7c004ab9eba2d6277b3248eafd86e8ce`: it emitted `data:changed` with the
`projects` key. Main was not merged and the #4118 defect was not changed.

**REASONED:** These are presentation and shared label changes only. Canonical
Project IDs, reviewed fingerprints and authority remain unchanged. The guarded
404 distinction tracked in #4125 is outside this round. The compiled release
refusal and all R3–R6 qualification limits above remain.
