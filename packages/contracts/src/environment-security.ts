import { isObjectRecord } from './record-guard.js';

export const ENVIRONMENT_SECURITY_SCHEMA_VERSION = 1 as const;
export const PUBLIC_HANDSHAKE_SCHEMA_VERSION = 1 as const;
export const REMOTE_AUTH_PROTOCOL_VERSION = 1 as const;
export const PUBLIC_STATION_HANDSHAKE_PATH = '/.well-known/station/v1' as const;
export const PUBLIC_STATION_PROOF_PATH =
  '/.well-known/station/v1/proof' as const;
export const STATION_PROOF_PROTOCOL_VERSION = 1 as const;
export const STATION_PROOF_DOMAIN = 'station-environment-proof' as const;
export const DEVICE_PAIRING_PROTOCOL_VERSION = 1 as const;
/**
 * Pre-scoped pairing marker (archive#1098). Every device paired before
 * this feature shipped persisted exactly this literal in its `scope` field.
 * It is never issued to a new grant — {@link DEFAULT_GRANT_PAIRING_SCOPE} is
 * issued instead — but it is still recognized on read so an existing
 * paired-device registry migrates to the default grant in place rather than
 * forcing a re-pair (R4/AC3). See `DevicePairingService`'s registry loader.
 */
export const DEVICE_PAIRING_SCOPE = 'station:interactive' as const;
export const DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY = 'browser-cookie' as const;
/**
 * A Station sends this with each call it makes on another one, naming what
 * it is. The other Station may use it only to allow less, never more: a
 * caller can leave it out.
 */
export const STATION_CALLER_HEADER = 'X-Station-Caller';
export const STATION_CALLER_HEADER_VALUE = 'station';

/** A Station refused a call that it lets no other Station make (403). */
export const STATION_CONNECTION_REFUSED_CODE = 'station_connection_refused';

export const PUBLIC_DEVICE_PAIRING_REQUEST_PATH =
  '/.well-known/station/v1/pairing/request' as const;
export const PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH =
  '/.well-known/station/v1/pairing/access-request' as const;
export const PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH =
  '/.well-known/station/v1/pairing/exchange' as const;
/**
 * How long a pairing offer, and so the code shown with it, works. The Station
 * enforces it and a device that asks a person to type the code says it, from
 * this one value.
 */
export const DEVICE_PAIRING_OFFER_TTL_MS = 5 * 60_000;
/**
 * Whether this Station takes a pairing code from the page asking. A page on
 * another address cannot read a refusal from the gates (a browser hides a
 * cross-origin 403), so this is the one route that answers any origin: a bare
 * `GET` with no credentials, readable cross-origin, saying only
 * `{ accepts: boolean }`: no name, no list. It spends no code and starts
 * nothing.
 */
export const PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH =
  '/.well-known/station/v1/pairing/address-status' as const;
/**
 * Same-user local self-authorization (archive#1715). Exchanges a per-boot,
 * owner-only-file grant secret (`<home>/runtime/local-grant.secret`, minted
 * fresh on every server boot) for a normal paired-device credential, by
 * running the ordinary offer/request/confirm/exchange ceremony server-side in
 * one request. It is reachable ONLY as a direct loopback call — never through
 * Station's own UI proxy, a Tailscale Serve tunnel, or any other forwarded
 * path — because possession of the secret file (readable only by the OS user
 * that owns the Station home) is the entire proof of authority. See
 * `configureDevicePairingPublicRoutes` in `runtime-routes.ts` for the
 * boundary and the threat-model note next to the route.
 */
export const PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH =
  '/.well-known/station/v1/pairing/local-grant' as const;
/**
 * Bounded same-user startup proof for a desktop-owned local sidecar. Like the
 * local-grant exchange, it requires the fresh owner-only grant secret on a
 * direct loopback connection. Unlike that exchange, it never mints, replaces,
 * or returns a device credential: it only confirms that this server process
 * owns the exact instance and boot identity the desktop supervisor started.
 */
export const PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH =
  '/.well-known/station/v1/pairing/local-grant-startup-proof' as const;
/**
 * Decisive local-grant eligibility answer for a desktop-owned local sidecar
 * (#2228). Like the startup proof, it requires the fresh owner-only grant
 * secret on a direct loopback connection and never mints, replaces, or
 * returns a credential. Unlike the bearer-authenticated
 * `GET /api/auth/local-grant-eligibility`, it answers even when the presented
 * bearer is DEAD — the exact state a desktop must classify to recover — so
 * the answer is decisive instead of an authentication rejection the desktop
 * must fail closed on.
 */
export const PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH =
  '/.well-known/station/v1/pairing/local-grant-eligibility' as const;
/**
 * Host enrollment (#6019): how the Station app or CLI on this computer is
 * issued a credential. `POST` here reserves a request the client placed in
 * the owner-only Station home; `POST <path>/<id>/complete` finishes it.
 * Served only on the pinned TLS listener, to a caller with no credential.
 * See `docs/design/local-host-trust.md`.
 */
export const PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH =
  '/.well-known/station/v1/host-enrollment/requests' as const;
/**
 * A launcher-issued, single-use capability carried in a local Station UI URL
 * fragment. The browser exchanges it for the ordinary HttpOnly device-session
 * cookie; the capability itself is never sent as an Authorization header and
 * is not a transport-position exception.
 */
export const PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH =
  '/.well-known/station/v1/pairing/ui-bootstrap' as const;

/**
 * Refreshes the single current launcher UI-bootstrap capability (archive#1991).
 * It is reachable only by a direct-loopback caller that proves possession of
 * the per-boot local-grant secret. A later mint replaces an unspent token, so
 * only the most recently minted browser fragment can be exchanged.
 */
export const PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH =
  '/.well-known/station/v1/pairing/mint-ui-bootstrap' as const;

/**
 * Launcher for Station's authenticated API docs (#934).
 *
 * The tray opens a system browser that may have no Station session. A top-level
 * navigation cannot supply an Authorization header. This public page redeems
 * a single-use capability from its URL fragment for the ordinary HttpOnly
 * device-session cookie before navigating to the protected docs.
 *
 * It carries no credential itself and its redirect target is fixed, never
 * taken from the request.
 */
export const PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH =
  '/.well-known/station/v1/pairing/api-docs' as const;

/**
 * Scoped pairing (archive#1098): OAuth-style space-delimited scope strings on
 * pairing grants and the device sessions/credentials exchanged from them. A
 * leaked read-only credential can read and stream state but must 403 on
 * every mutation and every terminal route — enforced by the single
 * route-scope table in `src-server/security/pairing-route-scopes.ts`.
 *
 * This started as a deliberately small four-scope set, not a general
 * permission system — see the issue's non-goals (no DPoP, no OAuth server,
 * no relay scopes). {@link PAIRING_SCOPE_INFERENCE_INVOKE} was added as a
 * fifth under the same restraint: it exists
 * because "let my laptop use my workstation's GPU" must not be expressible
 * only as "let my laptop run agents on my workstation".
 */
export const PAIRING_SCOPE_ORCHESTRATION_READ = 'orchestration:read' as const;
export const PAIRING_SCOPE_ORCHESTRATION_OPERATE =
  'orchestration:operate' as const;
export const PAIRING_SCOPE_TERMINAL_OPERATE = 'terminal:operate' as const;
/** Watch terminal output; never grants input or lifecycle operations. */
export const PAIRING_SCOPE_TERMINAL_OBSERVE = 'terminal:observe' as const;
/** Pairing/device management (creating offers, confirming/denying requests, revoking devices). */
export const PAIRING_SCOPE_ACCESS_MANAGE = 'access:manage' as const;
/**
 * Administer already-paired devices: list, change scopes, revoke, and remove
 * revoked records. Only the operator may grant or remove this permission;
 * its holder cannot delegate it. No preset or historical default grants it.
 * This permits granting other device permissions, including full access,
 * without granting operator identity, account administration, or peer access.
 */
export const PAIRING_SCOPE_ACCESS_DEVICES = 'access:devices' as const;
/**
 * Fleet inference (archive#1398, `docs/design/inference-fleet.md` §3.3):
 * invoke a *model completion* on this Station's contributed connections, and
 * read which models it contributes. Deliberately NOT `orchestration:operate`:
 * that scope authorizes starting arbitrary agent sessions and driving turns
 * here, and borrowing a GPU must not imply running agents.
 *
 * This scope covers the `/api/inference/**` family, the
 * `GET /api/connections/model-inventory` leaf (§10 OQ-2), and the three
 * direct-loopback model gateway endpoints when their preview is enabled.
 * It conveys model discovery and completion authority only. It is
 * granted **only** through {@link PAIRING_SCOPE_PRESETS}'s
 * `inference` preset or an explicit scope string; it is NOT in
 * {@link DEFAULT_GRANT_PAIRING_SCOPE}, so no existing credential gains it by
 * upgrading this build.
 */
export const PAIRING_SCOPE_INFERENCE_INVOKE = 'inference:invoke' as const;

/**
 * Approve or deny a PENDING pairing request, and read the pending list
 * (archive#1887). Exactly `GET /api/pairing/requests`,
 * `POST /api/pairing/requests/:id/confirm`, `DELETE /api/pairing/requests/:id`
 * — and nothing else in the `/api/pairing` family.
 *
 * It is deliberately NOT {@link PAIRING_SCOPE_ACCESS_MANAGE}, for two
 * independent reasons:
 *
 *  1. `access:manage` is *dead* for pairing. `authorizeCredential` refuses
 *     every paired-device credential on `/api/pairing/**` before the scope
 *     table is consulted, so a grant carrying it would still 403 — adding it
 *     to a preset fixes nothing.
 *  2. Its holder population is permanently ambiguous: it is inherited through
 *     {@link DEFAULT_GRANT_PAIRING_SCOPE} by migrated, scope-omitting, and
 *     continuity-flow credentials, never chosen. Honouring it here would
 *     elevate all of them at once. A new token is the only way "every holder
 *     chose this" can be true.
 *
 * It is granted ONLY by an operator promoting an already-paired device — see
 * {@link PAIRING_SCOPE_GRANT_PATHS}. It is in no preset and never in the
 * default grant: pairing time is when a device is least known, and offering
 * approval authority there grants the most to the least-known party.
 */
export const PAIRING_SCOPE_ACCESS_APPROVE = 'access:approve' as const;

/** Manage this Station's relay invitations and pending native enrollment.
 * Granted explicitly by the operator to an already-paired device; never a
 * preset, default grant, Project role, or permission to share Project work. */
export const PAIRING_SCOPE_RELAY_MANAGE = 'relay:manage' as const;

/**
 * Decide (approve or deny) a pending {@link ConsentTransaction} on the
 * distinct-origin consent surface (archive#3677). The decision endpoint lives
 * on the dedicated consent listener — a separate port whose origin same-origin
 * plugin code cannot script — never on the main runtime app.
 *
 * Like {@link PAIRING_SCOPE_ACCESS_APPROVE}, it is deliberately NOT
 * {@link PAIRING_SCOPE_ACCESS_MANAGE} and NOT in the default grant:
 * `access:manage`'s holder population is permanently ambiguous (inherited by
 * migrated, scope-omitting, and continuity-flow credentials), and consent
 * authority must revoke independently of device management. It is in no
 * preset — pairing time is when a device is least known — and it is granted
 * ONLY by an operator promoting an already-paired device.
 *
 * The operator/local principal does not obtain this token through a scope
 * string at all: the operator bootstrap credential resolves to the frozen
 * {@link DEFAULT_GRANT_PAIRING_SCOPE} (which must never grow), so the consent
 * listener authorizes the operator by credential identity
 * (`verifyOperatorCredential`) — a derivation, not a scope-label — exactly the
 * `access:approve` enforcement precedent.
 */
export const PAIRING_SCOPE_CONSENT_DECIDE = 'consent:decide' as const;

/**
 * Participate in a planned transfer of this Station home's authority through
 * the dedicated `/api/home-authority/**` family.
 *
 * This token authorizes only bounded participation in a planned home transfer.
 * It does not authorize transfer execution, reading or operating ordinary
 * orchestration routes, opening a terminal, invoking inference, or managing
 * pairing/device access. It is deliberately absent from
 * {@link DEFAULT_GRANT_PAIRING_SCOPE}; it must be granted explicitly. The dedicated
 * `home-transfer` preset supplies exactly this permission. The current runtime
 * exposes identity and checkpoint observations and transfer decisions.
 * Room replication additionally requires explicit operator authorization.
 * This scope alone cannot activate a target, move a home or start execution.
 */
export const PAIRING_SCOPE_HOME_TRANSFER = 'home:transfer' as const;
/**
 * Participate in a private home control session. This is a continuity fence,
 * never room-write or execution authority. It can only be added by an
 * operator to an already-paired device and is absent from every preset and
 * the frozen default grant.
 */
export const PAIRING_SCOPE_HOME_CONTROL = 'home:control' as const;

/** Companion management is separate from home continuity, export consent and personal analytics grants. */
export const PAIRING_SCOPE_TELEMETRY_MANAGE = 'telemetry:manage' as const;

/**
 * Start, read and cancel a device-code login for an engine credential profile
 * (station#device-code). Deliberately its own token rather than a reuse of
 * `access:manage`.
 *
 * WHY OPERATOR PROMOTION, AND NOT A PRESET. `access:manage` was the obvious
 * reuse and is wrong in both directions: the `standard` preset withholds it,
 * so gating here would close the flow to exactly the paired phone device code
 * exists for, while {@link DEFAULT_GRANT_PAIRING_SCOPE} carries it, so the
 * population that could start a login would be the migrated and
 * scope-omitting one that never chose it.
 *
 * Adding this token to `standard` instead looks right and breaks older peers.
 * `parsePairingScope` returns null for a whole scope string on a single
 * unknown token, so every newly issued standard grant would be unparseable to
 * any peer built before this token existed — the mixed-version failure
 * `inference` and `home-transfer` avoid by taking their own presets. This
 * token cannot take that route either: a device needs it IN ADDITION to
 * orchestration, not instead of it, and a preset is all-or-nothing.
 *
 * So it is granted after pairing, deliberately, per device — the
 * `access:approve` posture. What that authority amounts to is bounded: a
 * verification URL and a short code that sign in whoever approves them.
 * Station holds no token before or after, and the login process is
 * single-flight, capped, and killed on a deadline.
 */
export const PAIRING_SCOPE_ENGINE_LOGIN = 'engine:login' as const;

/**
 * Run a shell command on this Station's host through
 * `POST /api/coding/exec` (#2412, owner decision 2026-09-23). That route
 * stays at the `orchestration:operate` tier and ALSO requires this token of
 * a paired device; the operator in person (the operator credential, or a
 * credential minted by proving possession of this home: the desktop app,
 * the host browser, Station's own processes) never needs it.
 *
 * WHY A TOKEN, AND WHY OPERATOR PROMOTION. The command runs as the operator,
 * with the operator's keys, so "may operate this Station" is not the same
 * decision as "may run anything on this computer". Operate is carried by
 * every `standard`, `delegation` and collaborator-management grant, and by
 * the frozen default grant, so gating on it granted command execution to
 * every one of them without anyone choosing it. This token is in no preset
 * and never in the default grant, for the same two reasons as
 * {@link PAIRING_SCOPE_ENGINE_LOGIN}: pairing time is when a device is least
 * known, and adding it to `standard` would make every newly issued standard
 * grant unparseable to peers built before it. The operator grants it once,
 * per device, from that device's access editor, and revokes it there.
 *
 * What it does NOT cover: `terminal:operate` (in `standard`) already opens
 * an interactive terminal on this host. This token narrows the one-shot
 * command route; it does not take the terminal away from a device that has
 * it.
 */
export const PAIRING_SCOPE_CODING_EXEC = 'coding:exec' as const;

/**
 * Put a session, or an Agent's default, at full access: approval posture
 * `never` (#2436, owner decision 2026-09-23). The approval-posture routes
 * stay at `orchestration:operate`, so any operate device may still tighten a
 * session to Ask or Auto, or pick Default; recording `never`, carrying it on
 * a send, or saving it as an Agent's default ALSO requires this token of a
 * paired device. The operator in person (the operator credential, or a
 * credential minted by proving possession of this home) never needs it.
 *
 * Operator promotion only, in no preset and never in the default grant, for
 * the same two reasons as {@link PAIRING_SCOPE_ENGINE_LOGIN} and
 * {@link PAIRING_SCOPE_CODING_EXEC}: pairing time is when a device is least
 * known, and adding it to a preset would make newly issued grants
 * unparseable to older peers. Full access runs the agent with no sandbox and
 * no approval prompt, as the operator; "may operate this Station" is not
 * that decision.
 */
export const PAIRING_SCOPE_APPROVAL_FULL_ACCESS =
  'approval:full-access' as const;

export const PAIRING_SCOPES = [
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  PAIRING_SCOPE_TERMINAL_OBSERVE,
  PAIRING_SCOPE_ACCESS_MANAGE,
  PAIRING_SCOPE_ACCESS_DEVICES,
  PAIRING_SCOPE_INFERENCE_INVOKE,
  PAIRING_SCOPE_ACCESS_APPROVE,
  PAIRING_SCOPE_RELAY_MANAGE,
  PAIRING_SCOPE_CONSENT_DECIDE,
  PAIRING_SCOPE_HOME_TRANSFER,
  PAIRING_SCOPE_HOME_CONTROL,
  PAIRING_SCOPE_TELEMETRY_MANAGE,
  PAIRING_SCOPE_ENGINE_LOGIN,
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
] as const;

export type PairingScope = (typeof PAIRING_SCOPES)[number];

/**
 * The scope string issued to a grant that omits an explicit scope
 * (back-compat default), to every credential migrated from a pre-scoping
 * registry (see {@link DEVICE_PAIRING_SCOPE}), and — treated as carrying it
 * rather than stored — to the Station operator bootstrap credential, which
 * predates scoping and has always had full authority.
 *
 * **This is a curated constant, not `PAIRING_SCOPES.join(' ')`, and the
 * difference is the whole point**
 * (`docs/design/inference-fleet.md` §11). While the two happened to be equal,
 * every vocabulary addition silently did two harmful things at once:
 *
 *  1. it granted the new scope to all three populations above, none of whom
 *     asked for it — an implicit widening of live credentials on upgrade; and
 *  2. it changed the *bytes* every one of those grants carries, and
 *     {@link parsePairingScope} rejects an unknown token by returning `null`
 *     for the WHOLE string, so every peer predating the addition would refuse
 *     the grant outright rather than degrade.
 *
 * Decoupling removes both. These four tokens are frozen as the historical
 * default grant; the string is byte-identical to what shipped before
 * `inference:invoke` existed, and it is pinned literally in
 * `__tests__/environment-security.test.ts`. A new scope joins
 * {@link PAIRING_SCOPES} and a preset — never this constant — unless someone
 * deliberately decides every unscoped, migrated, and bootstrap credential
 * should gain it.
 *
 * It is deliberately no longer called `FULL_PAIRING_SCOPE`: "full" stopped
 * being true the moment the vocabulary grew past it, and a name that lies is
 * how the widening above would have gone unnoticed.
 */
export const DEFAULT_GRANT_PAIRING_SCOPE: string = [
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  PAIRING_SCOPE_ACCESS_MANAGE,
].join(' ');

/**
 * The pairing-UI presets: "Read-only" pairs a device that can only
 * read/stream state, "Standard" additionally grants control (mutate + open a
 * terminal) but withholds `access:manage` — a paired device, however
 * broadly scoped, needs a separate access:devices grant to manage existing
 * devices. Pairing offers remain operator-only.
 *
 * `delegation` (archive#1123, `docs/design/station-peer-pairing.md`
 * §2) is a THIRD preset, not a reuse of `standard`: every call
 * `delegate_task` makes against a remote target resolves to either
 * `orchestration:read` or `orchestration:operate`
 * (`src-server/security/pairing-route-scopes.ts`) and never touches a
 * terminal route or the terminal WebSocket, but `standard` already includes
 * `terminal:operate` and there is no way to express "standard minus
 * terminal" by combining existing presets — `terminal:operate` is enforced
 * independently by the terminal socket's ticket admission, so a session
 * carrying `standard` scope could still open a terminal. A dedicated preset is required to grant
 * exactly the delegation surface and nothing else.
 *
 * IMPORTANT nuance (design doc §2, "what it also grants" / correction 2):
 * omitting `terminal:operate` bounds the surface the *calling peer* uses to
 * submit and monitor a delegated task on this Station — it says nothing
 * about what tools the *remote's own agent* has inside that delegated
 * session (e.g. shell access). A delegated task can still run shell
 * commands; what a `delegation`-scoped credential cannot do is open a side-
 * channel PTY on the grantor outside the orchestration session. Never
 * describe this preset as "no shell for the delegated agent" — that
 * conflates the peer's own API reach with the remote agent's local tool
 * authority.
 *
 * `inference` (archive#1398, `docs/design/inference-fleet.md` §3.3)
 * is a FOURTH preset and is a single scope on purpose: it is not "delegation
 * plus inference", it is *only* the fleet-inference surface. A peer holding
 * it may read which models this Station contributes and ask for a completion
 * on one of them; it may not read orchestration state, start a session, or
 * open a terminal. Invoking is operator-opt-in on the granting side, exactly
 * as contributing is operator-opt-in on the serving side — which is why
 * `inference:invoke` is in no other preset and not in
 * {@link DEFAULT_GRANT_PAIRING_SCOPE}.
 *
 * `home-transfer` is likewise a single-purpose preset. It authorizes only
 * participation in the `/api/home-authority/**` transfer protocol. It carries
 * no orchestration, terminal, inference, consent, or pairing-management
 * authority, and is not included in any broader existing preset.
 */
export const PAIRING_SCOPE_PRESETS = {
  'read-only': [PAIRING_SCOPE_ORCHESTRATION_READ],
  standard: [
    PAIRING_SCOPE_ORCHESTRATION_READ,
    PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    PAIRING_SCOPE_TERMINAL_OPERATE,
  ],
  delegation: [
    PAIRING_SCOPE_ORCHESTRATION_READ,
    PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  ],
  inference: [PAIRING_SCOPE_INFERENCE_INVOKE],
  'home-transfer': [PAIRING_SCOPE_HOME_TRANSFER],
} as const satisfies Record<string, readonly PairingScope[]>;

export type PairingScopePreset = keyof typeof PAIRING_SCOPE_PRESETS;

/**
 * How a token can legitimately reach a real credential (archive#1883).
 *
 * - `preset` — offered at pairing time, via {@link PAIRING_SCOPE_PRESETS}.
 * - `default-grant` — inherited by {@link DEFAULT_GRANT_PAIRING_SCOPE} holders:
 *   migrated pre-scoping credentials, scope-omitting `createOffer` callers, and
 *   the same-origin continuity flow. Nobody *chooses* this path; they land in it.
 * - `operator-promotion` — granted deliberately by the operator to an
 *   already-paired device, never at pairing time.
 */
export type PairingScopeGrantPath =
  | 'preset'
  | 'default-grant'
  | 'operator-promotion';

/**
 * Every scope token, mapped to how a human can actually obtain it
 * (archive#1883).
 *
 * **The defect this exists to make unrepresentable.** `access:manage` was in
 * {@link DEFAULT_GRANT_PAIRING_SCOPE} and in *no* preset. So it had a large
 * holder population — every migrated, scope-omitting, and continuity-cookie
 * credential — and simultaneously no deliberate way to grant it. Four route
 * families were then tiered at `access:manage` on the stated assumption that no
 * preset grants it to a paired device, which was true and beside the point: the
 * default grant did. Nothing in the type system or the tests could see that,
 * because no artifact anywhere related a token to its grant paths.
 *
 * This declaration is that artifact. Because it is a `Record` keyed by
 * {@link PairingScope}, a new token **cannot compile** without stating how a
 * human obtains it. The companion test in
 * `__tests__/environment-security.test.ts` then checks the declaration against
 * reality — `preset` iff the token is in some preset, `default-grant` iff it is
 * in the default grant — so the declaration cannot lie, and every token must
 * have at least one path.
 *
 * Declaring a path here does NOT create it. Adding `'preset'` to a token still
 * requires putting it in a preset, or the test fails.
 */
export const PAIRING_SCOPE_GRANT_PATHS: Record<
  PairingScope,
  readonly PairingScopeGrantPath[]
> = {
  [PAIRING_SCOPE_ORCHESTRATION_READ]: ['preset', 'default-grant'],
  [PAIRING_SCOPE_ORCHESTRATION_OPERATE]: ['preset', 'default-grant'],
  [PAIRING_SCOPE_TERMINAL_OPERATE]: ['preset', 'default-grant'],
  [PAIRING_SCOPE_TERMINAL_OBSERVE]: ['operator-promotion'],
  // The recorded historical exception: in the frozen default grant, in no
  // preset, and deliberately never added to one — elevation at pairing time
  // grants the most to the least-known device. See archive#1883.
  [PAIRING_SCOPE_ACCESS_MANAGE]: ['default-grant'],
  [PAIRING_SCOPE_ACCESS_DEVICES]: ['operator-promotion'],
  [PAIRING_SCOPE_INFERENCE_INVOKE]: ['preset'],
  // archive#1887: the only token whose sole path is an operator promoting an
  // already-paired device. In no preset (elevation at pairing time grants the
  // most to the least-known device) and never in the default grant.
  [PAIRING_SCOPE_ACCESS_APPROVE]: ['operator-promotion'],
  [PAIRING_SCOPE_RELAY_MANAGE]: ['operator-promotion'],
  // archive#3677: same posture as access:approve — operator promotion only.
  // The operator itself decides consent by credential identity, not via this
  // token (see the PAIRING_SCOPE_CONSENT_DECIDE doc block).
  [PAIRING_SCOPE_CONSENT_DECIDE]: ['operator-promotion'],
  [PAIRING_SCOPE_HOME_TRANSFER]: ['preset'],
  [PAIRING_SCOPE_HOME_CONTROL]: ['operator-promotion'],
  [PAIRING_SCOPE_TELEMETRY_MANAGE]: ['operator-promotion'],
  // Operator promotion only, for the same reason as the two tokens above --
  // and for one more that is specific to adding a token to a preset at all:
  // `parsePairingScope` refuses a WHOLE scope string containing one unknown
  // token, so putting this in `standard` would make every newly issued
  // standard grant unparseable to any peer built before this token existed.
  // That is the mixed-version break `inference` and `home-transfer` avoid by
  // taking their own presets. This token cannot take that route either,
  // because a device needs it IN ADDITION to orchestration rather than
  // instead of it, so promotion after pairing is the only shape that is both
  // additive and backward-compatible.
  [PAIRING_SCOPE_ENGINE_LOGIN]: ['operator-promotion'],
  // #2412 / #2436: still the operator's grant, for the reasons on their
  // docblocks. A device may ASK for either at pairing
  // (DEVICE_REQUESTABLE_EXTRA_SCOPES; the Station app asks for everything),
  // but asking grants nothing: only the operator credential or the desktop's
  // own local grant may keep one when approving. That approval is the
  // operator promoting the device at pairing time, never a pairing preset.
  [PAIRING_SCOPE_CODING_EXEC]: ['operator-promotion'],
  [PAIRING_SCOPE_APPROVAL_FULL_ACCESS]: ['operator-promotion'],
};

/**
 * #1796: what each scope token means, in one place. A `Record` keyed by
 * {@link PairingScope}, so a new token cannot compile without saying what
 * it allows. The device access editor (`packages/connect`) and the operator
 * CLI (`station environment access scopes`) both read it; neither keeps its
 * own copy.
 */
export const PAIRING_SCOPE_DESCRIPTIONS: Record<
  PairingScope,
  { readonly label: string; readonly summary: string }
> = {
  [PAIRING_SCOPE_ORCHESTRATION_READ]: {
    label: 'Read',
    summary: 'Can view and stream chats, sessions and Station state.',
  },
  [PAIRING_SCOPE_ORCHESTRATION_OPERATE]: {
    label: 'Operate',
    summary: 'Can start, continue and steer chats and Agent work.',
  },
  [PAIRING_SCOPE_TERMINAL_OBSERVE]: {
    label: 'Watch terminals',
    summary: 'View terminal output without typing or changing sessions.',
  },
  [PAIRING_SCOPE_TERMINAL_OPERATE]: {
    label: 'Terminal',
    summary: "Can open an interactive terminal on this Station's computer.",
  },
  [PAIRING_SCOPE_ACCESS_MANAGE]: {
    label: 'Manage access',
    summary:
      'Can manage pairing offers and devices. Held only by older default grants; never granted to a device here.',
  },
  [PAIRING_SCOPE_ACCESS_DEVICES]: {
    label: 'Manage device access',
    summary:
      'Can list devices, change their permissions (including full access), revoke access and remove revoked records. Only the Station operator can grant or remove this administrative permission.',
  },
  [PAIRING_SCOPE_INFERENCE_INVOKE]: {
    label: 'Fleet inference',
    summary: 'Can request model completions from this Station.',
  },
  [PAIRING_SCOPE_RELAY_MANAGE]: {
    label: 'Manage remote access',
    summary:
      'Can invite and approve relay devices, and manage Project access where their IAM role allows.',
  },
  [PAIRING_SCOPE_ACCESS_APPROVE]: {
    label: 'Approve pairing requests',
    summary: 'Can approve or deny other devices asking to pair.',
  },
  [PAIRING_SCOPE_CONSENT_DECIDE]: {
    label: 'Decide consent requests',
    summary: 'Can approve or deny consent requests on the consent page.',
  },
  [PAIRING_SCOPE_HOME_TRANSFER]: {
    label: 'Home transfer',
    summary:
      'Identifies this device for transfer setup. Moving homes and resuming agents are not available yet.',
  },
  [PAIRING_SCOPE_HOME_CONTROL]: {
    label: 'Home control',
    summary:
      'Allows home-control sessions. Room access and Agent execution still require their own permissions.',
  },
  [PAIRING_SCOPE_TELEMETRY_MANAGE]: {
    label: 'Manage telemetry companion',
    summary:
      'Can install and manage the optional telemetry companion when signed in as an operator. Does not enable telemetry sending or grant personal source access.',
  },
  [PAIRING_SCOPE_ENGINE_LOGIN]: {
    label: 'Start engine sign-in',
    summary:
      "Can sign a saved credential profile in through the engine's own login. You approve on the provider page; Claude may ask you to return a code. The engine stores the account so agents using that profile run as it. This does not allow quota reads, account creation or replacement of the host's default account.",
  },
  [PAIRING_SCOPE_CODING_EXEC]: {
    label: 'Run commands',
    summary:
      "Can run one-off shell commands on this Station's computer (the Coding terminal's command box), as you and with your keys. Without it the device still reads and edits the Project's files.",
  },
  [PAIRING_SCOPE_APPROVAL_FULL_ACCESS]: {
    label: 'Skip approval prompts',
    summary:
      "Can put a chat, or an Agent's default, in full access mode: the agent runs with no sandbox and no approval prompts, as you. It grants no other permission. Without it the device can still tighten a chat to Ask or Auto, or pick Default.",
  },
};

/**
 * Whether the operator may grant `token` to an already-paired device (the
 * device scope route's rule): every token except one whose ONLY path is the
 * frozen default grant (`access:manage`).
 */
export function isPairingScopeGrantable(token: PairingScope): boolean {
  const paths = PAIRING_SCOPE_GRANT_PATHS[token];
  return !(paths.length === 1 && paths[0] === 'default-grant');
}

export const DEFAULT_PAIRING_SCOPE_PRESET: PairingScopePreset = 'standard';

/** The space-delimited scope string a UI preset resolves to. */
export function pairingScopePresetString(preset: PairingScopePreset): string {
  return PAIRING_SCOPE_PRESETS[preset].join(' ');
}

/**
 * What a device may ask for in its own access request
 * (`PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH`, body `scope`): one base,
 * Read-only or Standard, plus any of {@link DEVICE_REQUESTABLE_EXTRA_SCOPES}.
 * The Station app and browser ask for everything (Standard and both extras);
 * the operator sees the request and may limit it before approving. A request that names no scope still receives
 * {@link DEFAULT_GRANT_PAIRING_SCOPE}, which Station peers and older clients
 * rely on; nothing a device asks for includes `access:manage`.
 */
export const DEVICE_REQUESTABLE_BASE_PRESETS = [
  'read-only',
  'standard',
] as const satisfies readonly PairingScopePreset[];

/**
 * The elevated grants a device may ask for at pairing time. Asking grants
 * nothing by itself: keeping one when approving needs the operator, never an
 * `access:approve` device or an unauthenticated approval.
 * The same rule covers an operator-created offer that carries one. Every
 * other elevated grant stays operator-added after pairing.
 */
export const DEVICE_REQUESTABLE_EXTRA_SCOPES = [
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
] as const satisfies readonly PairingScope[];

/**
 * Whether `scope` is something a device may ask for: exactly one requestable
 * base preset, plus only requestable extras.
 */
export function isDeviceRequestableScope(scope: string): boolean {
  const tokens = parsePairingScope(scope);
  if (!tokens) return false;
  const extras: readonly PairingScope[] = DEVICE_REQUESTABLE_EXTRA_SCOPES;
  const base = tokens.filter((token) => !extras.includes(token));
  return DEVICE_REQUESTABLE_BASE_PRESETS.some((preset) => {
    const presetTokens: readonly PairingScope[] = PAIRING_SCOPE_PRESETS[preset];
    return (
      base.length === presetTokens.length &&
      presetTokens.every((token) => base.includes(token))
    );
  });
}

/** The requestable extras `scope` carries: what only the operator may keep. */
export function deviceRequestedExtraScopes(scope: string): PairingScope[] {
  const tokens = parsePairingScope(scope) ?? [];
  const extras: readonly PairingScope[] = DEVICE_REQUESTABLE_EXTRA_SCOPES;
  return tokens.filter((token) => extras.includes(token));
}

/**
 * What approving a request grants when the approver chose nothing: what it asks
 * for without the elevated extras, which stay off until somebody ticks them.
 * An operator who put one in a pairing code already did, so a coded request
 * keeps its scope, and a delegation is always granted as asked. Empty when only
 * extras were asked for: then an approval has to name what it grants. It
 * decides only the grant, never who may approve the request.
 */
export function unchosenApprovalScope(request: {
  kind?: 'device' | 'delegation';
  scope: string;
  source?: 'same-origin' | 'pairing-code' | 'tailnet';
}): string {
  if (request.kind === 'delegation' || request.source === 'pairing-code')
    return request.scope;
  const tokens = parsePairingScope(request.scope);
  if (!tokens) return request.scope;
  const extras: readonly PairingScope[] = DEVICE_REQUESTABLE_EXTRA_SCOPES;
  return tokens.filter((token) => !extras.includes(token)).join(' ');
}

/**
 * Parses an OAuth-style space-delimited scope string into its known,
 * deduplicated tokens. `null` for anything empty, oversized, containing an
 * unknown token, or containing a duplicate — every caller treats `null` as
 * "reject", never as "grant nothing", which keeps this fail-closed.
 */
export function parsePairingScope(value: string): PairingScope[] | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    return null;
  }
  const known = new Set<string>(PAIRING_SCOPES);
  const seen = new Set<PairingScope>();
  for (const token of value.split(' ')) {
    if (!token || !known.has(token) || seen.has(token as PairingScope)) {
      return null;
    }
    seen.add(token as PairingScope);
  }
  return [...seen];
}

/** Whether a (possibly multi-scope) grant/session scope string includes one required scope. */
export function pairingScopeIncludes(
  scope: string,
  required: PairingScope,
): boolean {
  const parsed = parsePairingScope(scope);
  return !!parsed?.includes(required);
}

/**
 * A session's granted scope is valid only when every one of its scopes is
 * also present on the grant it was exchanged from — a session can never
 * carry more authority than its grant (R1). Both sides must parse; an
 * unparseable scope on either side is never treated as a subset.
 */
export function isPairingScopeSubset(
  sessionScope: string,
  grantScope: string,
): boolean {
  const session = parsePairingScope(sessionScope);
  const grant = parsePairingScope(grantScope);
  if (session === null || grant === null) return false;
  const grantSet = new Set(grant);
  return session.every((scope) => grantSet.has(scope));
}

/**
 * Monotonic integer for the *client/server contract* — deliberately NOT the
 * marketing/package version. `serverVersion` (e.g. `0.4.1`) moves on every
 * release and says nothing about whether a phone build can talk to a host;
 * this number moves only when the contract itself changes.
 *
 * Bump it when, and only when, a change would make an existing client
 * misbehave against a new host or a new client misbehave against an existing
 * host. Concretely, a bump is obligatory for:
 *   - removing or renaming a field a client reads, or changing its meaning;
 *   - changing an existing endpoint's status codes, auth requirements, or
 *     error taxonomy in a way a deployed client branches on;
 *   - changing the wire encoding of an existing request or response;
 *   - retiring a capability listed in {@link StationCompatibility.capabilities}.
 * Purely additive changes (a new optional field, a new endpoint, a new
 * capability entry) do NOT justify a bump — that is what keeps old clients
 * working and is why this number is not the package version.
 *
 * When it is bumped, decide separately whether the host still serves the
 * previous generation of clients. If it does, leave
 * {@link STATION_COMPAT_MIN_CLIENT_PROTOCOL} alone; if it cannot, raise that
 * too — that is the switch that turns a silent misbehavior into a
 * "update your app" verdict.
 */
// Protocol 3 admits exact-turn inventory lineage. Older readers keep the
// contribution-only shape; protocol-1 callers remain admitted.
// Protocol 4 admits Session inventory tool-result rows whose outcome was never
// observed (`terminalStatus: 'unresolved'`, #4178). Older readers validate
// that vocabulary exactly, so they keep the omission.
export const STATION_COMPAT_PROTOCOL_VERSION = 4;

/**
 * Oldest client protocol this host still serves. A client advertising less
 * than this is told to update itself, because the host can no longer honor
 * the contract that client was built against.
 */
export const STATION_COMPAT_MIN_CLIENT_PROTOCOL = 1;

/**
 * Oldest host protocol this client still accepts. A host advertising less
 * than this is a host the user must update; the client cannot downgrade
 * itself to speak the older contract.
 */
export const STATION_COMPAT_MIN_SERVER_PROTOCOL = 1;

/**
 * Request header in which a client states the client API protocol
 * ({@link STATION_COMPAT_PROTOCOL_VERSION}) it was built against, as one
 * decimal integer.
 *
 * A compatibility signal, never authority: it decides only whether a host
 * still serves the contract the caller speaks. It grants nothing, and a caller
 * that lies about it only chooses which refusal it receives.
 */
export const CLIENT_PROTOCOL_HEADER = 'X-Station-Client-Protocol';

/**
 * Key in {@link StationCompatibility.capabilities} (value: the version of this
 * header contract, 1) by which a host says it allow-lists
 * {@link CLIENT_PROTOCOL_HEADER} in its CORS preflight. A browser client sends
 * the header cross-origin only to a host it has seen advertise this, because a
 * host released before the header would refuse the preflight and strand a
 * client that is otherwise compatible with it.
 */
export const CLIENT_PROTOCOL_HEADER_CAPABILITY = 'clientProtocolHeader';

/**
 * RD-10: a request from another Station lists the principal kinds it reads
 * beyond the ones every release knows (`station`). A Station released before
 * the `station` kind sends none, and receives its own principal in the older
 * `human:device:` form it parses. It grants nothing: the decision was already
 * made with the `station:` principal; only the answer's spelling changes.
 */
export const STATION_PRINCIPAL_KINDS_HEADER = 'X-Station-Principal-Kinds';

/**
 * The protocol a request WITHOUT {@link CLIENT_PROTOCOL_HEADER} is read as:
 * every client built before the header existed spoke protocol 1. Absence is
 * therefore admitted while a host's minimum is 1 and refused once it rises.
 */
export const LEGACY_CLIENT_PROTOCOL = 1;

/**
 * Largest value {@link CLIENT_PROTOCOL_HEADER} may carry. A larger value is
 * malformed and refused, never clamped: the protocol moves only on
 * contract-breaking changes, so four digits is far beyond any real client.
 */
export const MAX_CLIENT_PROTOCOL = 9999;

/** A host refuses a client protocol below its minimum with this code (HTTP 426). */
export const CLIENT_PROTOCOL_UNSUPPORTED_ERROR_CODE =
  'client_protocol_unsupported';
/** A host refuses an unparseable {@link CLIENT_PROTOCOL_HEADER} with this code (HTTP 400). */
export const CLIENT_PROTOCOL_INVALID_ERROR_CODE = 'client_protocol_invalid';

export type ClientProtocolHeaderReading =
  | { kind: 'absent' }
  | { kind: 'declared'; protocol: number }
  | { kind: 'malformed' };

/**
 * Parse a {@link CLIENT_PROTOCOL_HEADER} value exactly. Only one decimal
 * integer from 1 to {@link MAX_CLIENT_PROTOCOL}, without sign, leading zero,
 * or surrounding text, is declared. Repeated headers arrive joined
 * (`"2, 3"`) and are malformed, as is an empty value: a present header is
 * never quietly read as absent.
 */
export function readClientProtocolHeader(
  value: string | null | undefined,
): ClientProtocolHeaderReading {
  if (value === null || value === undefined) return { kind: 'absent' };
  // Length first, so an oversized value is refused before it is converted.
  if (
    value.length > String(MAX_CLIENT_PROTOCOL).length ||
    !/^[1-9][0-9]*$/.test(value)
  ) {
    return { kind: 'malformed' };
  }
  const protocol = Number(value);
  return protocol <= MAX_CLIENT_PROTOCOL
    ? { kind: 'declared', protocol }
    : { kind: 'malformed' };
}

/**
 * The compatibility block a host advertises on the public handshake.
 *
 * Optional in the wire type because public input must be parsed before it can
 * be rejected. A client treats absence as an unverifiable, blocking response
 * and tells the operator to update or repair the Station endpoint.
 */
export interface StationCompatibility {
  /** Real package version of the running host, for display and support. */
  serverVersion: string;
  /** See {@link STATION_COMPAT_PROTOCOL_VERSION}. */
  protocolVersion: number;
  /** See {@link STATION_COMPAT_MIN_CLIENT_PROTOCOL}. */
  minClientProtocol: number;
  /**
   * Per-capability protocol versions, so a client can reason about one
   * sub-protocol without waiting for a whole-contract bump. Keys are stable
   * capability names; values are the existing per-capability version
   * constants (`REMOTE_AUTH_PROTOCOL_VERSION`, and friends).
   */
  capabilities?: Record<string, number>;
}

/**
 * What the client concluded about a host it just handshook with.
 *
 * `unknown` means the host response could not be verified. It is blocking
 * until the Station advertises a valid compatibility declaration.
 */
export type StationCompatibilityVerdict =
  | 'compatible'
  | 'client-too-old'
  | 'server-too-old'
  | 'unknown';

export interface StationCompatibilityResult {
  verdict: StationCompatibilityVerdict;
  /**
   * Human-readable, and always names which side to update and how. Rendered
   * verbatim; never a bare code.
   */
  reason: string;
  /** True only when the client should refuse to proceed with this host. */
  blocking: boolean;
  /** Present when the host advertised it. */
  serverVersion?: string;
  /** Present when the host advertised it. */
  serverProtocol?: number;
}

/** What this client is, for {@link StationCompatibility} comparison. */
export interface StationClientCompatibilityPolicy {
  clientProtocol: number;
  minServerProtocol: number;
}

export interface DevicePairingOffer {
  /** Absent on older hosts; those offers are interactive Device grants. */
  kind?: PairedDeviceKind;
  protocolVersion: typeof DEVICE_PAIRING_PROTOCOL_VERSION;
  environmentId: string;
  offerId: string;
  challenge: string;
  manualCode: string;
  endpoint: string;
  /** Space-delimited {@link PairingScope} string — see {@link parsePairingScope}. */
  scope: string;
  expiresAt: number;
}

export const MATCH_NUMBER_PATTERN = /^[0-9]{6}$/;

/**
 * RD-2: whose device approving this request makes it, as the Station lets
 * the viewer answer. Every device belongs to a principal.
 *
 * - `operator`: no verified login, or one recorded as the owner's.
 * - `ask`: choose whose login this is for all devices using it.
 * - `person`: approval must bind the verified requester.
 * - `operator-required`: this viewer cannot give the required answer.
 *
 * Absent from a Station that predates it, and for delegation and account
 * requests, which choose their own binding.
 */
export type DevicePairingOwnerChoice =
  | 'operator'
  | 'ask'
  | 'person'
  | 'operator-required';

interface DevicePairingRequestBase {
  /** Where a viewer authorized to approve this request enters the number. */
  numberEntry?: 'here' | 'passkey-page';
  /** Whose device approving makes it ({@link DevicePairingOwnerChoice}). */
  deviceOwner?: DevicePairingOwnerChoice;
  /**
   * The Station's own answer: approved as the owner's own device with the work
   * and terminal access it asks for, it acts as the owner, so the elevated
   * extras change nothing there. Absent on a hosted Station, which has no such
   * standing, and on an older one; a client then offers the extras as usual.
   */
  ownDeviceActsAsOwner?: true;
  /** The verified requester is signed in as this computer's own login. */
  ownerHostLogin?: true;
  /** The approver may send `shareMachineLoad` with this delegation's approval. */
  offersLoadSharing?: true;
  /** Receiver-owned grant category, visible before approval. */
  kind?: PairedDeviceKind;
  requestId: string;
  offerId: string;
  deviceName: string;
  /** Space-delimited {@link PairingScope} string, copied from the offer. */
  scope: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'confirmed' | 'denied';
  /** Provider-verified account offered for explicit operator binding. */
  accountCandidate?: DeviceAccountBindingCandidate;
  /** Immutable requester intent: this ceremony may mint only an account-bound Device. */
  requireAccountBinding?: true;
}

export interface DeviceAccountBindingCandidate {
  issuer: string;
  subject: string;
  displayName: string;
}

export interface TailscaleServeRequester {
  provider: 'tailscale-serve';
  login: string;
  displayName?: string;
}

export type DevicePairingRequest = DevicePairingRequestBase &
  (
    | {
        source: 'tailnet';
        requester: TailscaleServeRequester;
      }
    | {
        source: 'same-origin' | 'pairing-code';
        requester?: never;
      }
  );

export type DevicePairingConfirmation = DevicePairingRequest & {
  readonly principalBinding?: DevicePrincipalBinding;
};

/** The receipt for a claim proved with an offer's pairing code or challenge. */
export type DevicePairingCodeRequestResponse = DevicePairingRequest &
  (
    | { status: 'pending'; matchNumber: string }
    | { status: 'confirmed'; matchNumber?: never }
  );

/** A public access request is pending until explicit authority confirms it. */
export interface DevicePairingAccessRequestResponse {
  matchNumber: string;
  kind?: PairedDeviceKind;
  environmentId: string;
  offerId: string;
  proof: string;
  requestId: string;
  expiresAt: number;
  /**
   * The name the Station accepted the request under, which differs from the
   * requested one when that was taken (`Browser (2)`). Absent from a Station
   * that predates it; a client then shows the name it asked for.
   */
  deviceName?: string;
  accountCandidate?: DeviceAccountBindingCandidate;
  requireAccountBinding?: true;
  /**
   * The operator CLI command on the Station's host, for the approve command
   * the requester shows (`npx @kontourai/station-cli@nightly` on a nightly).
   * Absent from a Station that predates it; a client then shows `station`.
   */
  operatorCli?: string;
}

/**
 * What a paired-device grant is FOR:
 *  - `'device'` — an ordinary interactive device (phone, browser, CLI) that
 *    may control this Station through the paired-device UI/API surface.
 *  - `'delegation'` — a credential minted so a PEER Station may call
 *    `delegate_task`-equivalent orchestration routes on this Station. Same
 *    registry, same revoke affordance, distinctly labeled so an operator can
 *    tell "a phone is paired with me" apart from "a peer Station may
 *    delegate work to me" in the same list. See
 *    `docs/design/station-peer-pairing.md` §5.
 */
export type PairedDeviceKind = 'device' | 'delegation';
export type PairedDeviceActivityTracking =
  | 'tracked-since-issued'
  | 'unobserved-before-activity-tracking';
export type PairedDeviceRevocation =
  | { state: 'not-revoked' }
  | { state: 'unobserved-before-revocation-provenance' }
  | {
      state: 'recorded';
      actor: 'operator-credential' | 'operator-passkey' | 'device-access';
      reason: 'owner-request';
    }
  | {
      state: 'recorded';
      actor: 'same-client-replacement';
      reason: 'same-client-replacement';
    };

/** Bounded server-owned projection of currently open primary event streams. */
export interface ConnectedClientProjection {
  deviceId: string;
  sessionCount: number;
  connectedAt: number;
  lastSeenAt: number;
  transports: readonly ['events-sse'];
}

/** Explicit operator approval to recognize this device as a verified person.
 * Separate from wire scopes and Project membership; valid only while its device
 * grant is active. Historical requester provenance alone never creates it. */
export type DevicePrincipalBinding =
  | {
      readonly provider: 'tailscale-serve';
      readonly subject: string;
      readonly approvedAt: number;
      readonly approvalId: string;
      readonly approvedBy: string;
    }
  | {
      readonly kind: 'account';
      readonly issuer: string;
      readonly subject: string;
      readonly displayName: string;
      readonly approvedAt: number;
      readonly approvalId: string;
      readonly approvedBy: string;
    };

export interface PairedDevice {
  readonly principalBinding?: DevicePrincipalBinding;
  id: string;
  name: string;
  /**
   * Space-delimited {@link PairingScope} string granted to this device
   * (archive#1098). A device paired before scoped pairing shipped reads as
   * {@link DEFAULT_GRANT_PAIRING_SCOPE} — see {@link DEVICE_PAIRING_SCOPE}'s
   * doc. That set is no longer the whole vocabulary, so a renderer must
   * describe the tokens held rather than call it "full" (see
   * `packages/connect`'s `describeDeviceScope`).
   */
  scope: string;
  /**
   * Additive: a device paired before this field
   * existed has no such key in its persisted record and reads back as
   * `'device'` — see `DevicePairingService`'s registry loader, which
   * migrates it in place the same way `scope` itself was migrated
   * (archive#1098 R4). Never absent on a value read out of the service.
   */
  /**
   * #3557: present only on a personal access token resolved as a headless
   * device of its owner; never persisted in the device registry.
   */
  readonly credentialKind?: 'personal-token';
  kind: PairedDeviceKind;
  createdAt: number;
  /**
   * When this grant was issued. Older registry records predate this explicit
   * label and intentionally leave it absent rather than inferring a date.
   */
  issuedAt?: number;
  /**
   * Last successful use of this grant. Absent means never used, including
   * records that predate use tracking (historically spelled on disk as either
   * an explicit `null` or a missing key — both normalize to absent on load);
   * it is never fabricated on read.
   */
  lastUsedAt?: number;
  /**
   * Explicit migration state for the durable request-activity fields below.
   * Registries written before the v2 activity schema are upgraded to
   * `'unobserved-before-activity-tracking'`; their historical count and peer
   * are unknown, not zero or a guessed location. New credentials always use
   * `'tracked-since-issued'`.
   */
  activityTracking: PairedDeviceActivityTracking;
  /**
   * Coarse server-derived location of the latest authenticated request. This
   * is never a raw socket address; `null` means the latest peer could not be
   * classified honestly, or historical state predates activity tracking.
   */
  lastSeenFrom: 'loopback' | 'lan' | 'tailnet' | null;
  /** Durable HTTP request count, or null when pre-tracking history is unknown. */
  usageCount: number | null;
  /** UTC calendar day of the latest request, or null when never/unobserved. */
  lastActiveDay: string | null;
  revokedAt: number | null;
  /**
   * Bounded revocation provenance. V1 records upgrade to an explicit
   * unobserved state instead of inventing an actor/reason for past actions.
   */
  revocation: PairedDeviceRevocation;
  /**
   * Additive (archive#1878): how this device's pairing *request*
   * reached the host — carried onto the record at exchange, from the same
   * {@link DevicePairingRequest.source} the approval decision already
   * weighed and then used to discard. A device paired before this field
   * existed has no such key at all and reads back as `undefined`; that is
   * never guessed forward, unlike {@link PairedDevice.kind}, because there is
   * no honest default for "how did this already-approved device get here".
   */
  source?: DevicePairingRequest['source'];
  /**
   * Additive (archive#1878): who asked, when the pairing request
   * arrived over the tailnet with a server-verified identity (archive#1490)
   * — the same {@link DevicePairingRequest.requester} the approval decision
   * already saw. Present only when `source === 'tailnet'`; `same-origin` and
   * `pairing-code` requests carry no requester identity to record, and a
   * device paired before this field existed has no such key at all.
   */
  requester?: TailscaleServeRequester;
  /**
   * #3557: device lists only. What a live device may use now: `scope`
   * capped by its person's Station group (equal to `scope` when untied).
   */
  effectiveScope?: string;
  /**
   * Ephemeral connection state, added only by the access-management listing.
   * It is not persisted with a paired device and never includes session ids.
   */
  connectedClients?: ConnectedClientProjection | null;
  /**
   * Device lists only: whether THE CALLER OF THIS READ could rename this
   * device, derived with the rename route's own rules (the operator, its
   * passkey or a device allowed to manage device access; never a delegated
   * caller's own record or one the operator's credentials are stamped on).
   * Optional because an older Station does not send it: read it as `false`.
   */
  viewerCanRename?: boolean;
  /**
   * Device lists only: who approved this device. A paired device's approval
   * names it (`deviceName` while it is still listed); `unknown` is a device
   * paired before Station kept this. Absent on an older Station.
   */
  approvedBy?:
    | { readonly kind: 'operator' }
    | {
        readonly kind: 'device';
        readonly deviceId: string;
        readonly deviceName?: string;
      }
    | { readonly kind: 'unknown' };
  /** Device lists only: paired devices that widened its access since. */
  widenedBy?: readonly {
    readonly deviceId: string;
    readonly deviceName?: string;
  }[];
  /**
   * Removal answers only: what this device prepared that stays after it is
   * removed, so the owner can remove those too. Devices it approved or
   * widened, and Autopilot and delegation grants it made.
   */
  preparedAccess?: {
    readonly devices: readonly { readonly id: string; readonly name: string }[];
    readonly grants: readonly {
      readonly kind: 'autopilot' | 'delegation';
      readonly id: string;
    }[];
  };
  /** Incoming delegation grants only. Listing hint, never authorization to revoke. */
  viewerCanRevoke?: boolean;
  /**
   * Incoming delegation grants only: whether the owner lets that Station see
   * how busy this machine is. Absent on an older Station.
   */
  sharesMachineLoad?: boolean;
  /** Whether this reader may change that. A listing hint, never authorization. */
  viewerCanShareLoad?: boolean;
  /**
   * #4519: device lists only. Present while a managed policy that allows no
   * remote clients keeps this unrevoked device from authenticating. It is
   * not revocation and is never persisted: `revocation` is unchanged, and
   * the device works again once the policy allows remote clients.
   */
  suspended?: PairedDeviceSuspension;
  /**
   * RD-2 migration, personal Stations only. Present while a device paired
   * before every device was bound to a principal still needs the operator's
   * answer; never persisted in the device registry.
   *
   * - `unconfirmed`: an unbound device on a Station with another person. It
   *   acts as itself (a non-operator with no Project access) until the
   *   operator confirms "This is my device".
   * - `self-binding-review`: a device bound to the Tailscale login the
   *   operator approved for themselves. It keeps acting as that login until
   *   the operator answers "This is mine" or "Keep as this person".
   */
  ownerConfirmation?: 'unconfirmed' | 'self-binding-review';
  /** Device lists only. Offer the question only on an explicit yes. The answer route checks again. */
  viewerCanAnswerOwner?: boolean;
  /**
   * With `self-binding-review` only: the binding names this host's own
   * Tailscale login, as the startup migration read it from local tailscaled.
   * Without it the login may be someone else's, so "Keep" is the default
   * answer and "This is mine" needs an explicit confirmation.
   */
  ownerHostLogin?: true;
}

export interface LoginOwnerAnswer {
  login: string;
  decision: 'mine' | 'keep' | 'open';
  ownLogin: boolean;
  /** Active devices approved or widened by a device under this login. */
  preparedDeviceIds: string[];
  /**
   * What still stands under an answered login; empty: its name can be removed.
   * Absent: not answered, this computer's own, or not known now.
   */
  usedBy?: LoginUse;
}

export interface LoginUse {
  devices?: number;
  chats?: number;
  automations?: number;
  tokens?: number;
  /** It has a group, or a part in a shared Project. */
  people?: number;
}

/** #4519: why a paired device cannot authenticate now, though not revoked. */
export interface PairedDeviceSuspension {
  readonly by: 'managed-policy';
  /** The policy's organization, for "Suspended by <organization>'s policy". */
  readonly organization: string;
}

/**
 * A browser Web Push subscription (the JSON shape of the browser's
 * `PushSubscription`). Persisted only on the private `StoredDevice` record —
 * never surfaced through `publicDevice()` / `PairedDevice`. Structurally
 * compatible with the `web-push` package's own `PushSubscription` type so it
 * can be passed straight to `sendNotification` without casting.
 */
export interface WebPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Canonical input to the SHA-256 registration check, never a wire payload. */
export function webPushRegistrationFingerprintInput(
  subscription: WebPushSubscription,
): string {
  return JSON.stringify([
    subscription.endpoint,
    subscription.keys.p256dh,
    subscription.keys.auth,
  ]);
}

export interface DevicePairingExchangeRequest {
  offerId: string;
  proof: string;
  requestId: string;
  /**
   * Opaque, client-local correlation identifier scoped to the Station origin.
   * It lets the host replace an older active grant from this same app
   * instance after a new approved pairing. It is deliberately not an
   * authentication factor and is never returned in a paired-device response.
   *
   * Optional for additive wire compatibility with deployed clients. New
   * clients send it on every exchange.
   */
  clientInstanceId?: string;
  delivery?: typeof DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY;
}

/**
 * What the Station resolved for the credential an exchange just issued, as the
 * device's own receipt. `device.scope` is what was granted; this is what the
 * device may use now (the grant capped by its person's Station group) and
 * whether it holds owner-device standing on a personal Station. Absent from an
 * older Station: a client reads that as unknown and claims nothing beyond the
 * grant.
 */
export interface DevicePairingExchangeAccess {
  effectiveScope: string;
  ownerStanding: boolean;
  /**
   * The name this Station goes by (the one its operator saved, else its
   * computer's name), so the device can say whose Station it joined without
   * a second read.
   */
  stationName?: string;
}

export interface DevicePairingBearerExchangeResponse {
  environmentId: string;
  device: PairedDevice;
  credential: string;
  access?: DevicePairingExchangeAccess;
}

export interface DevicePairingBrowserExchangeResponse {
  environmentId: string;
  device: PairedDevice;
  delivery: typeof DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY;
  access?: DevicePairingExchangeAccess;
}

export type DevicePairingExchangeResponse =
  | DevicePairingBearerExchangeResponse
  | DevicePairingBrowserExchangeResponse;

export interface PublicStationProofRequest {
  protocolVersion: typeof STATION_PROOF_PROTOCOL_VERSION;
  nonce: string;
}

export interface PublicStationProofResponse {
  protocolVersion: typeof STATION_PROOF_PROTOCOL_VERSION;
  environmentId: string;
  nonce: string;
  signature: string;
}

export function buildStationProofMessage(
  environmentId: string,
  nonce: string,
): string {
  return `${STATION_PROOF_DOMAIN}\n${STATION_PROOF_PROTOCOL_VERSION}\n${environmentId}\n${nonce}`;
}

export interface EnvironmentSecurityRecord {
  schemaVersion: typeof ENVIRONMENT_SECURITY_SCHEMA_VERSION;
  environmentId: string;
  credential: string;
}

/**
 * Feature-detection flags on the public handshake (archive#1095) — the
 * rolling-upgrade story for phone/CLI vs server skew. Every key is an
 * optional boolean, and BOTH the whole object and any individual key may be
 * absent; either absence means "unsupported" (the host predates the
 * feature, or never shipped it). That is deliberate, not an oversight: it is
 * what lets an old-shaped consumer decode a payload with new flags it has
 * never heard of (it just ignores them), and a new-shaped consumer decode a
 * payload from a host that predates this field entirely (every flag reads
 * as `false`/absent) — both directions are pinned by the fixture tests next
 * to {@link PublicStationHandshake}.
 *
 * Distinct from two other same-named-in-spirit but unrelated concepts in
 * this codebase, kept apart on purpose:
 *  - {@link StationCompatibility.capabilities} is a map of *sub-protocol
 *    version numbers* (remote auth, device pairing, environment proof), not
 *    boolean feature flags.
 *  - `packages/connect`'s `EnvironmentCapabilities` (`SavedConnection.
 *    capabilities`) is a client-local summary *derived* from the
 *    `transports` block, not read off the wire from this field.
 *
 * The single source of truth for which flags this host advertises is
 * `src-server/capabilities/station-capability-flags.ts` — add a new flag
 * there (and mirror its key here for type safety), not in the route handler
 * or the service.
 */
export interface StationCapabilityFlags {
  /** Waiting public access requests require a six-digit matching number. */
  accessRequestMatchNumberV1?: boolean;
  /**
   * #5067: the Project Library (`/api/projects/:slug/library…`): uploads and
   * kept Task outputs in one list. Absent on hosted deployments.
   */
  projectLibrary?: boolean;
  projectAgentInstructions?: boolean;
  projectViewPreferences?: boolean;
  /**
   * #5401: `POST /config/new-chat-default` records the Station's default
   * for new chats (`AppConfig.newChatDefault`).
   */
  newChatDefault?: boolean;
  /**
   * #5995: `POST /api/plugins/install` accepts `agentEngines`, the engine
   * each contributed Agent runs on, offered by the preview's `engine` field.
   */
  pluginAgentEngines?: boolean;
  /**
   * #6085: `POST /api/registry/plugins/install` accepts the same
   * `agentEngines`, so a registry install (Apps › Discover) applies the pick.
   */
  pluginRegistryAgentEngines?: boolean;
  /**
   * #6000: `POST /api/me/layouts/from-plugin-pane` adds an installed
   * plugin's pane that needs no project as the caller's own app.
   */
  pluginPaneApps?: boolean;
  /**
   * #6086: `GET /api/me/layouts/from-plugin-pane/boards` names the caller's
   * apps made from a plugin's panes, and
   * `POST /api/me/layouts/from-plugin-pane/remove` removes the unchanged ones
   * once the plugin is removed.
   */
  pluginPaneAppRemoval?: boolean;
  /**
   * #5462: `POST /api/me/layouts/from-plugin-layout` adds an installed
   * plugin's layout that needs no project as the caller's own app.
   */
  pluginLayoutApps?: boolean;
  /**
   * #5463: `POST /api/me/layouts/reorder` stores the order of the caller's
   * apps, which `GET /api/me/layouts` then lists in.
   */
  personalAppOrder?: boolean;
  peerChatTunnelV1?: boolean;
  delegationLocalConversationV1?: boolean;
  /**
   * Continue a conversation on a paired Station: this Station serves
   * `POST /api/environments/peers/:id/conversation-handoffs` (the source side)
   * and `POST /agents/:slug/conversation-imports` (the receiver side). Both
   * Stations must advertise it.
   */
  conversationStationHandoff?: boolean;
  /** Paired Station chats can carry an explicitly reviewed turn patch as context. */
  conversationStationCheckpoint?: boolean;
  /** Child steering and its separately paged instruction history. */
  childWorkSteering?: boolean;
  /** The personal Station supports the Session groups preview API. The operator controls whether it is enabled. */
  cliSessionGroups?: boolean;
  /** Consented private terminal outcome reads. */
  privateOperationalOutcomes?: boolean;
  /**
   * `POST /api/scheduler/jobs` accepts a `target` (`SchedulerAutomationTarget`):
   * each run lands in a conversation through its inbox, so it runs on any
   * engine. A host without it rejects the field, and its runs are
   * Station-engine only, so a client offers other engines only with this
   * flag. Absent on hosted deployments, whose scheduler routes answer 404.
   */
  scheduledConversationTarget?: boolean;
  /** #5070: the scheduler accepts a job `projectId` (runs as a Task). */
  projectSchedules?: boolean;
  /**
   * The scheduler stores and renames a job's `displayName`, and derives a
   * slug when a create names none. An older host drops the field without
   * saying so, so a client offers renaming only with this flag.
   */
  schedulerJobDisplayName?: boolean;
  /** SSH environment management (`src-server/services/ssh/`, `/api/ssh-environments`). */
  sshEnvironments?: boolean;
  /**
   * `GET /api/environments/ssh/sessions/:environmentId/:threadId/history`
   * relays one bounded, read-only history page of a session that lives on a
   * connected SSH environment's Station. A host without it answers 404 for
   * that path, which a client cannot tell from a missing session, so clients
   * gate opening a remote session on this flag.
   */
  remoteSessionHistory?: boolean;
  /**
   * Review, recall and briefing for private memory
   * (`/api/knowledge/memory/queue|recall|brief|measurement`). The routes also
   * need the `private-memory` preview; absent on hosted deployments, which
   * never serve private memory.
   */
  privateMemoryReview?: boolean;
  /**
   * `GET /api/system/routes` (`station-routes.ts`): the addresses this Station
   * reports it can be reached on, for a paired device to learn as routes.
   */
  connectionRoutes?: boolean;
  /**
   * Web Push subscribe/unsubscribe (`src-server/routes/operations/push-routes.ts`).
   * Absent on hosted deployments, whose push routes all answer 404 (#4177).
   */
  webPushNotifications?: boolean;
  /**
   * The `/api/orchestration/events` (+ per-session) SSE stream honors a
   * `Last-Event-ID` resume cursor with bounded replay-or-snapshot semantics
   * (archive#1092). Server-side resume handling itself is unconditional and
   * harmless to old clients; this flag only gates whether a *client* trusts
   * the new dedup/skip-refetch behavior.
   */
  eventStreamResume?: boolean;
  /** The versioned bounded per-session event-window protocol is available. */
  sessionEventWindow?: boolean;
  /**
   * `GET /api/orchestration/sessions/:threadId/inputs/:eventId` serves the
   * exact authored input behind a Session inventory row. A host without it
   * answers that path 404 like a denied read, so a client gates the read on
   * this flag instead of reporting a failed read. Absent on hosted
   * deployments, whose route refuses every read (#4177).
   */
  sessionInventoryInputRead?: boolean;
  /**
   * #3075: `POST /api/read-markers/summary` and `POST /api/read-markers/mark`
   * read and advance the caller's server-kept read state for agent
   * conversations, Project rooms and Task rooms. A host without them
   * answers 404, so a client gates on this flag.
   */
  readMarkers?: boolean;
  /**
   * #4796, #4797, #4812: Project room messages take reactions, edits,
   * deletes and attachments (`/messages/:messageId/{reactions,edit,delete}`
   * and `/attachments` under a room or channel). A host without them answers
   * 404, so a client offers those actions only with this flag.
   */
  projectRoomMessageActions?: boolean;
  /**
   * #4798, #4799: one live stream carries all of a Project's rooms
   * (`GET /api/projects/:slug/rooms/live`), rooms take typing signals
   * (`POST …/typing`) and list who can be mentioned (`GET …/members`). A host
   * without them answers 404; a client keeps the per-room stream instead.
   */
  projectRoomLive?: boolean;
  /**
   * #5063: the `#general` coordinator's routes: its cards
   * (`GET /api/projects/:slug/room/coordinator`), Start
   * (`POST …/coordinator/proposals/:proposalId/start`), the status sweep
   * (`POST …/coordinator/sweep`) and the Project's limits
   * (`PUT /api/projects/:slug/room-coordinator`). A host without them answers
   * 404; a client shows no card or sweep. The preview still decides whether
   * they answer.
   */
  projectRoomCoordinator?: boolean;
  /**
   * #6397: named Agent maintainers, suspension and saved teams
   * (`/api/tool-library/projects/:slug/agents/:agent/stewardship` and
   * `…/teams`). A host without them answers 404; a client then shows the
   * maintainer as unknown and keeps a team in the browser tab.
   */
  agentStewardship?: boolean;
  /**
   * Scoped pairing (archive#1098): pairing grants and device sessions carry
   * an OAuth-style scope string, enforced by a single route -> required-scope
   * table (`src-server/security/pairing-route-scopes.ts`).
   */
  scopedPairing?: boolean;
  /**
   * Fleet inference (archive#1398): this build understands the
   * `inference:invoke` pairing scope token, so a peer may mint a grant
   * containing it.
   *
   * This is a **static protocol fact, not a participation signal.**
   * {@link parsePairingScope} rejects an unknown token by returning `null`
   * for the WHOLE scope string, so handing a host
   * `"orchestration:read inference:invoke"` that it cannot parse refuses
   * the grant entirely rather than degrading — the mint side must therefore
   * be gated on this flag (`docs/design/inference-fleet.md` §3.3 point 2).
   *
   * **A host advertises it only once {@link PAIRING_SCOPES} actually
   * contains the token.** Slice 1 declared this key and left it
   * unadvertised: a build that claimed it while still rejecting the token
   * would invite exactly the mixed-version refusal the flag exists to
   * prevent. Slice 2 flips both halves together — the token joined
   * {@link PAIRING_SCOPES} and the `inference` preset, and
   * {@link DEFAULT_GRANT_PAIRING_SCOPE} was decoupled from the vocabulary in
   * the same change so no unscoped, migrated, or bootstrap grant silently
   * gained it and no older peer was handed a scope string it cannot parse.
   * The if-and-only-if coupling stays pinned by
   * `src-server/capabilities/__tests__/station-capability-flags.test.ts`, so
   * neither half can be reverted alone.
   *
   * It must NEVER become "this Station is currently contributing models".
   * The handshake is public and unauthenticated
   * (`pairing-route-scopes.ts`), and advertising participation would let any
   * LAN or tailnet scanner enumerate which of the owner's machines have GPUs
   * (§5.2 rule 1). Participation is readable only after authentication, from
   * the contributed-subset manifest (`fleet-contribution.ts`).
   */
  fleetInference?: boolean;
  /**
   * A device whose scope carries {@link PAIRING_SCOPE_ACCESS_APPROVE} may
   * approve or deny pending pairing requests (archive#1887).
   *
   * Coupled if-and-only-if to the token parsing, and pinned by
   * `packages/contracts/src/__tests__/environment-security.test.ts`:
   * advertising the flag while the vocabulary cannot parse the token would be
   * a false claim, and parsing it without advertising leaves clients unable to
   * discover the capability. Neither half can be reverted alone.
   */
  devicePairingApproval?: boolean;
  /**
   * #484 phase A: this build understands the `project-portable` execution
   * workspace intent on `POST /api/orchestration/delegations` — the receiver
   * will admit such work ONLY through its operator's execution offer
   * (`AppConfig.contribution`) plus a currently-bound resource, and will
   * refuse the intent outright rather than fall back to a local slug/path.
   * A STATIC protocol fact about this build's admission surface, never a
   * statement that anything is currently offered: what is offered is
   * readable only after authentication, from the contribution projection.
   * A caller MUST gate sending the `project-portable` workspace variant on
   * this flag; an older receiver strips-and-executes nothing — its schema
   * refuses the unknown union member — but the flag lets the caller refuse
   * before the wire with an actionable error.
   */
  portableExecutionOffers?: boolean;
  /**
   * #6919: this build answers `GET /api/system/machine-load` for a connected
   * Station whose owner turned sharing on, and accepts that choice when a
   * connection is approved. It never says whether anything is shared.
   */
  machineLoad?: boolean;
  /**
   * #485 receiver request-claim slice: this build understands the opt-in
   * `attemptId` field on `POST /api/orchestration/delegations` — a receiver
   * that advertises this flag durably claims an accepted portable create
   * request under `(verified delegation device, attemptId)` before any
   * execution preparation, refuses a redelivered request whose validated
   * intent digest differs, and answers an authorized exact-attempt lookup
   * (`GET /api/orchestration/delegations/attempts/:attemptId`) with a
   * bounded closed projection. A caller MUST gate sending `attemptId` on
   * this flag: an older receiver's schema strips-and-refuses nothing — the
   * unknown field is silently dropped, and the sender would believe a claim
   * exists when none does. Like every capability flag, a STATIC protocol
   * fact about this build, never a statement that any claim is held.
   */
  delegationAttemptClaims?: boolean;
  /** Supports reading the accepted turn's result using its delegation attempt ID. */
  delegationAttemptSettlement?: boolean;
  /**
   * #2875 slice 1: this build understands the `project-portable-prepared`
   * workspace variant and refuses to start it unless its admitted checkout
   * is at the requested version when checked. A STATIC protocol fact, never
   * a statement about what is offered or at which version. A sender MUST
   * gate sending the variant on this flag; an older receiver's schema
   * refuses the unknown variant anyway, and the flag lets the sender refuse
   * before the wire with a typed code.
   */
  executionPreparation?: boolean;
  /**
   * This build understands the opt-in `expectedInputRequest` field on
   * `POST /api/orchestration/delegations/:taskId/continue`: it delivers the
   * follow-up only as the answer to that exact open input request on the
   * task's current Session (same `threadId`, `requestId` and
   * `requestEventId`), re-checked when the engine is invoked, and refuses
   * with `input_request_changed` when that request is gone or replaced. Its
   * delegated-task snapshot's `pendingRequest` then also carries `eventId`,
   * the presented `body` and, for an authenticated read, `callerCanRespond`.
   *
   * A sender MUST gate sending `expectedInputRequest` on this flag: an older
   * receiver's schema silently drops the unknown field and would deliver the
   * text as an ordinary, unbound follow-up turn. A STATIC protocol fact
   * about this build, never a statement that any request is open.
   */
  delegatedInputAnswers?: boolean;
  /**
   * #3628: `/api/orchestration/coordinator` reads and sets the person's
   * coordinator Session. Withdrawn on a hosted Station, which keeps no
   * conversation inbox to wake it through.
   */
  coordinatorSession?: boolean;
  /**
   * #3427: this build serves the person-facing Session reads under
   * `/api/orchestration/session-reads` (a Session wait that reports a turn a
   * restart cut off, a Session digest, and the Project activity list) for a
   * person's own credential. A STATIC protocol fact: whether they answer is
   * the `session-cli-reads` Feature Preview's, refused with
   * `feature_preview_disabled`. A client gates the reads on this flag so an
   * older host is told apart from a Session that is not found.
   */
  sessionPersonReads?: boolean;
  /**
   * #4470: `POST /api/diagnostics/troubleshoot/prepare` prepares an in-app
   * troubleshooting conversation on the Station Assistant, and the
   * station-control tools `get_troubleshoot_playbook` and
   * `draft_troubleshoot_report` exist. Clients offer "Troubleshoot with an
   * agent" only on this flag.
   */
  troubleshootPrepare?: boolean;
  /**
   * #4554: `GET` and `POST /api/tasks/:taskId/resume` exist, so the Station
   * operator in person can resume an ended Task. A static fact about this
   * build: whether the route answers is the `task-resume` Feature Preview's,
   * which refuses with `task_resume_unavailable`. Withdrawn in hosted mode.
   */
  taskResume?: boolean;
  /**
   * #4710: `GET /api/analytics/usage-rollup` honours local `connectionId`
   * and `modelConnectionId` filters and groupings, and accepts every provider
   * kind with declared usage semantics as `provider`. An older host silently
   * ignores the connection filters (answering unfiltered totals) and refuses
   * engines other than `claude` and `codex`, so a client sends those filters
   * only on this flag.
   */
  usageConnectionFilters?: boolean;
  /**
   * A `/chat` send with files to a busy conversation (`whenBusy: 'queue'`)
   * is held in its inbox with them: the bytes wait in the attachment blob
   * store and are sent when the entry is placed. Inbox entries list the
   * files as `attachments` descriptors. A host without it refuses a busy
   * send with files, so a client keeps such a draft until the turn ends.
   * Absent on hosted deployments, which have no conversation inbox.
   */
  followUpAttachments?: boolean;
  /** Pull request agent feedback (`/api/pull-request-feedback`). */
  pullRequestFeedback?: boolean;
}

export interface PublicStationHandshake {
  schemaVersion: typeof PUBLIC_HANDSHAKE_SCHEMA_VERSION;
  environmentId: string;
  authentication: {
    scheme: 'bearer';
    protocolVersion: typeof REMOTE_AUTH_PROTOCOL_VERSION;
  };
  transports: {
    http: typeof REMOTE_AUTH_PROTOCOL_VERSION;
    sse: typeof REMOTE_AUTH_PROTOCOL_VERSION;
    websocket: typeof REMOTE_AUTH_PROTOCOL_VERSION;
  };
  /**
   * Required for every conforming Station handshake. Raw public input must be
   * parsed as unknown before it is accepted as this producer-valid contract.
   */
  compatibility: StationCompatibility;
  /**
   * Additive, see {@link StationCapabilityFlags}. Hosts from before
   * archive#1095 omit it entirely; every consumer must keep working when it
   * is absent.
   */
  capabilities?: StationCapabilityFlags;
}

/**
 * Validates the compatibility declaration shared by every public-handshake
 * consumer. This is deliberately separate from the enclosing handshake so
 * connection setup and capability negotiation cannot drift on what a valid
 * host compatibility claim means.
 */
export function parseStationCompatibility(
  value: unknown,
): StationCompatibility | undefined {
  if (!isObjectRecord(value)) return undefined;
  if (
    typeof value.serverVersion !== 'string' ||
    value.serverVersion.length === 0 ||
    !Number.isSafeInteger(value.protocolVersion) ||
    !Number.isSafeInteger(value.minClientProtocol)
  ) {
    return undefined;
  }
  if (
    value.capabilities !== undefined &&
    (!isObjectRecord(value.capabilities) ||
      Object.values(value.capabilities).some(
        (version) => !Number.isSafeInteger(version),
      ))
  ) {
    return undefined;
  }
  return value as unknown as StationCompatibility;
}

/**
 * Validates an untrusted public-handshake response before consumers use its
 * feature flags. A missing capability is compatible with an older host; a
 * missing required handshake field is not a handshake at all.
 */
export function parsePublicStationHandshake(
  value: unknown,
): PublicStationHandshake | undefined {
  if (!isObjectRecord(value)) return undefined;
  if (
    value.schemaVersion !== PUBLIC_HANDSHAKE_SCHEMA_VERSION ||
    typeof value.environmentId !== 'string' ||
    !isObjectRecord(value.authentication) ||
    value.authentication.scheme !== 'bearer' ||
    value.authentication.protocolVersion !== REMOTE_AUTH_PROTOCOL_VERSION ||
    !isObjectRecord(value.transports) ||
    value.transports.http !== REMOTE_AUTH_PROTOCOL_VERSION ||
    value.transports.sse !== REMOTE_AUTH_PROTOCOL_VERSION ||
    value.transports.websocket !== REMOTE_AUTH_PROTOCOL_VERSION ||
    !parseStationCompatibility(value.compatibility)
  ) {
    return undefined;
  }
  if (
    value.capabilities !== undefined &&
    (!isObjectRecord(value.capabilities) ||
      Object.values(value.capabilities).some(
        (enabled) => typeof enabled !== 'boolean',
      ))
  ) {
    return undefined;
  }
  return value as unknown as PublicStationHandshake;
}

/**
 * How a Station's unauthenticated public handshake
 * ({@link PUBLIC_STATION_HANDSHAKE_PATH}) answered, in the vocabulary the
 * Station switcher and the Runs-on picker share:
 *
 * - `online`: 200 with schemaVersion 1 and an environmentId.
 * - `recovering`: the Station UI proxy's `503/504
 *   {"ready":false,"status":"unavailable"}` envelope (server down or
 *   restarting behind a live proxy).
 * - `unconfirmed`: something answered, but not a readable Station handshake.
 * - `unreachable`: no answer (network error or deadline).
 */
export const STATION_READINESS_STATUSES = [
  'online',
  'recovering',
  'unconfirmed',
  'unreachable',
] as const;
export type StationReadinessStatus =
  (typeof STATION_READINESS_STATUSES)[number];

/** A paired peer Station's readiness as this Station last probed it. */
export interface PeerStationReadiness {
  /** Only from the complete, identity-matched public handshake. No grant or offer is implied. */
  software?: {
    version: string;
    portableExecutionOffers?: boolean;
    delegationAttemptClaims?: boolean;
    machineLoad?: boolean;
  };
  status: StationReadinessStatus;
  /**
   * `identity-mismatch`: the handshake answered `online` for a different
   * environmentId than the one stored for this peer, so the Station at that
   * address is not this peer. Reported as `unconfirmed`.
   */
  reason?: 'identity-mismatch';
  /** Epoch milliseconds of the probe this answer came from. */
  checkedAt: number;
}

/**
 * Classifies a handshake answer. `body` is the parsed JSON body, or
 * `undefined` when the bytes were not JSON. A caller with a stored identity
 * passes `expectedEnvironmentId`; a different one is `unconfirmed` with
 * reason `identity-mismatch`. Network failures never reach here: the caller
 * reports them as `unreachable`.
 */
export function classifyStationHandshakeAnswer(input: {
  httpStatus: number;
  body: unknown;
  expectedEnvironmentId?: string;
}): Pick<PeerStationReadiness, 'status' | 'reason'> {
  const body = isObjectRecord(input.body) ? input.body : undefined;
  if (
    input.httpStatus === 200 &&
    body?.schemaVersion === PUBLIC_HANDSHAKE_SCHEMA_VERSION &&
    typeof body.environmentId === 'string' &&
    body.environmentId.length > 0
  ) {
    if (
      input.expectedEnvironmentId !== undefined &&
      body.environmentId !== input.expectedEnvironmentId
    )
      return { status: 'unconfirmed', reason: 'identity-mismatch' };
    return { status: 'online' };
  }
  if (
    (input.httpStatus === 503 || input.httpStatus === 504) &&
    body?.ready === false &&
    body.status === 'unavailable'
  )
    return { status: 'recovering' };
  return { status: 'unconfirmed' };
}

/** Whether this readiness means the Station can take work now. */
export function stationReadinessIsReady(
  readiness: Pick<PeerStationReadiness, 'status'>,
): boolean {
  return readiness.status === 'online';
}

/** A short, user-facing reason a not-ready Station cannot take work. */
export function stationReadinessReason(
  readiness: Pick<PeerStationReadiness, 'status' | 'reason'>,
): string | undefined {
  if (readiness.reason === 'identity-mismatch')
    return 'Identity mismatch · a different Station answers at this address';
  switch (readiness.status) {
    case 'online':
      return undefined;
    case 'recovering':
      return 'Recovering · server down or restarting';
    case 'unconfirmed':
      return 'Unconfirmed · not answering as a Station';
    case 'unreachable':
      return 'Unreachable';
  }
}

/** Same-user native access decisions; requires direct loopback and this boot's local proof. */
export const PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH =
  '/.well-known/station/v1/pairing/local-access';

/**
 * #1796: what revoking a device's full access did to the conversations it
 * had put there (`approval:full-access` removed from its scope, or the
 * device revoked). Each reset is a new Ask decision attributed to the
 * operator's revocation; nothing is deleted and no running turn is
 * interrupted. `stillFullAccess` lists conversations that remain at full
 * access for a reason this device's revocation does not undo.
 */
export interface FullAccessRevocationReport {
  readonly cause: 'scope-removed' | 'device-revoked';
  readonly reset: readonly {
    readonly conversationId: string;
    /** Its title, when it has one (shown as plain text). */
    readonly title?: string;
    /** A session of it, to open it by (the Activity deep link). */
    readonly sessionId?: string;
    /**
     * What the device had granted: its own recorded `never`, its Default
     * pick that resolved to full access, or a session it started unconfined
     * with no decision recorded since.
     */
    readonly was:
      | 'never'
      | 'default-reaching-full-access'
      | 'host-start'
      /** Its Auto decision on a session its grant unconfined. */
      | 'auto-on-host';
  }[];
  readonly stillFullAccess: readonly {
    readonly conversationId: string;
    /** Its title, when it has one (shown as plain text). */
    readonly title?: string;
    /** A session of it, to open it by (the Activity deep link). */
    readonly sessionId?: string;
    readonly reason:
      | 'operator-decision'
      | 'another-device-decision'
      | 'unattributed-decision'
      | 'agent-default'
      | 'station-default';
  }[];
  /**
   * Conversations with a session this device's grant had unconfined and no
   * engine of it still unconfined: none is running, or each running one has
   * already taken a turn under `workspace`. Each runs confined from its next
   * turn or start.
   *
   * Version skew (#2898): before #2898 this also held conversations whose
   * engine was running with a decision standing; those are now in
   * `stillUnconfined`, which a connect build from before #2898 drops (it
   * does not know `next-turn`). Such a client under-lists them.
   */
  readonly reconfined: readonly {
    readonly conversationId: string;
    readonly title?: string;
    readonly sessionId?: string;
  }[];
  /**
   * The same kind of session, still unconfined:
   * - `next-turn` (#2898): its engine is running and its last turn ran
   *   under the confinement the grant no longer gives. A turn already
   *   running finishes at the posture it started with, and cannot be
   *   steered (`confinement-changed`); the session's next turn runs
   *   confined, whether or not a decision stands. One entry per such
   *   session, whose `sessionId` is that session, so a client can stop it
   *   at once (`stopSession`). Clients from before #2898 drop these
   *   entries.
   * - `grant-not-checked`: this Station does not check the grant at each
   *   turn.
   * - `engine-restart`: sent only by Stations from before #2898, where a
   *   running engine with no decision standing kept its start posture until
   *   it restarted. Clients still read it from those Stations.
   */
  readonly stillUnconfined: readonly {
    readonly conversationId: string;
    /** Its title, when it has one (shown as plain text). */
    readonly title?: string;
    /** A session of it, to open it by (the Activity deep link). */
    readonly sessionId?: string;
    readonly until: 'next-turn' | 'grant-not-checked' | 'engine-restart';
  }[];
  /**
   * Live sessions running unconfined (`host`) whose start recorded no
   * grantor (started before grantors were recorded): they may be this
   * device's, so they are listed, never reset. At most 50 are listed;
   * `total` counts them all.
   */
  readonly unattributedHostStarts: {
    readonly sessions: readonly {
      readonly conversationId: string;
      /** Its title, when it has one (shown as plain text). */
      readonly title?: string;
      /** A session of it, to open it by (the Activity deep link). */
      readonly sessionId?: string;
      readonly startedAt: string;
    }[];
    readonly total: number;
  };
}

/** Exchange proofs, approval cookies and credentials stay out of the response body. */
export interface PeerEnrollment {
  id: string;
  apiBase: string;
  environmentId: string;
  label: string | null;
  matchNumber?: string;
  /** Null URL means review in the sending desktop app’s native dialog. */
  ownerReview?: { id: string; reviewUrl: string | null };
  status:
    | 'awaiting-owner'
    | 'pending'
    | 'connected'
    | 'denied'
    | 'mismatch'
    | 'expired'
    | 'unavailable'
    | 'identity-changed'
    | 'failed'
    | 'outcome-unknown'
    | 'persistence-failed'
    | 'cancelled';
  expiresAt: number;
  error?: string;
}

export interface PeerEnrollmentInput {
  id: string;
  apiBase: string;
  environmentId: string;
  label?: string;
}

/** A consent receipt names both identities. It never substitutes for either proof. */
export interface ConversationHistoryLinkDecision {
  environmentId: string;
  deviceId: string;
  account: string;
  revision: string | null;
  action: 'link' | 'unlink';
}

export type ConversationHistoryLink =
  | { state: 'unavailable' | 'direct' | 'conflict' }
  | {
      state: 'available' | 'linked';
      stationName: string;
      deviceName: string;
      via: 'direct' | 'tailscale';
      decision: ConversationHistoryLinkDecision;
    };

export interface LinkedConversationPage {
  conversations: { id: string; title: string; updatedAt: string }[];
  next?: string;
}

export interface LinkedConversationText {
  messages: { role: 'user' | 'assistant'; text: string }[];
  previous?: number;
  next?: number;
  truncated: boolean;
}
