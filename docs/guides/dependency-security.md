# Dependency security

Station uses one root `pnpm-lock.yaml` for its workspace. Dated remediation tables below record the versions inspected for those advisories; read the current manifest and resolved lockfile for today's exact versions. A dependency refresh does not rerun every historical advisory or provider probe. Root, SDK, and Shared
remain separate advisory views of that graph; they no longer own independent
npm lockfiles.

## Where the scan runs

Pull requests, merge-group qualification and Nightly source tests and builds do
not wait for dependency advisory scans. Nightly scans separately and checks the
result only [before publishing](#nightly-publication).
Functional, secret, CodeQL/dependency-review, signature and integrity checks
remain in place. Registry disclosure is not a source-test failure.

The central [scheduled scan](../../.github/workflows/dependency-advisory.yml)
runs all six npm full/production views and both Cargo locks every six hours
and on explicit dispatch. The native step runs even after an npm finding.
The same run asks whether the `gh` that Station fetches for people without it
(`scripts/github-tool-advisory.mjs`) is named in one of
[GitHub's published notices](https://github.com/cli/cli/security/advisories).
If it is, `VERSION`, sizes and checksums in
[`github-tool.ts`](../../src-server/services/setup/github-tool.ts) need a newer
release; Station replaces the copy it fetched after its next update.

A failure opens or updates **Main pipeline red: Repo: Dependency advisory**
through [Main: Health](../../.github/workflows/main-health.yml), assigned to
`@briananderson1222`, the dependency-policy CODEOWNER. The issue links the exact
run and source and asks the owner to separate findings from scan errors and
coordinate one compatible repair. After 20 hours without a scheduled run,
Main: Health puts a notice above the last failure on the same tracker.
It assigns the policy owner even if the schedule has never run. Check the
workflow status and the linked run before dispatching a diagnostic scan.
Main: Health closes the tracker only after one successful `audit` job in the
reported run attempt passes the npm and Cargo checks and uploads the native
decision. The workflow must also have gone a day without a failed run.
For a missed schedule, GitHub must have created the scheduled run within the
20-hour tolerance. A manual dispatch or a rerun of an older scheduled run
cannot clear that notice.

Stable RC/final publication requires a fresh blocking scan of the
exact candidate graph. [The release gate](../../scripts/release-advisory-gate.mjs)
runs from a trusted default-branch policy checkout, not a tag's evaluator or
exception file. A supplied policy snapshot must be an ancestor of the freshly
selected default branch. Tooling dependencies are installed in that separate policy
checkout; they are not the graph being audited. The gate checks all six views
with one request to the fixed public npm bulk endpoint, pinned TLS roots and
hostname verification. The collector derives all dependency classes from the
candidate lock itself; candidate npmrc registry, production/dev/optional,
ignore or lock-directory options and proxy/CA environment are not collection
authority. No receipt reuse or retry is added. Candidate
inputs must match their committed source before and after the scan. The receipt
binds source SHA, policy SHA, lockfile digest, dependency inputs and scan times.
A finding is a failed decision; malformed evidence, registry failures, missing
views and source drift never become a clean scan. Installed patch bindings are
checked against the candidate tree using the trusted remediation record.

The shared [release workflow](../../.github/workflows/release-advisory.yml)
gates tagged staging before GHCR/Play/store effects, protected native/portable
publication (including pointer repair), manual npm publication and Stable
TestFlight upload, including the internal cohort entrypoint. Operational failures retain a separate `NOT_VERIFIED` receipt with
`scanCompleted: false`; it cannot stand in for a completed clean scan.

The [admission check](../../scripts/release-advisory-window.mjs) combines the
successful native and npm decisions for one run, attempt, publication step,
source and policy revision. Both receipts must be retained. The decision
expires six hours after the earlier scan began, matching the schedule interval.
The seven-day RustSec database limit and UTC midnight on an npm approval's
expiry date can shorten that window. The first step of each distributing job
checks the decision after runner and environment waits. It reserves the
job's entire timeout so even its last write has time left. A later pointer
job checks again. See [release recovery](releasing.md#expired-release-scans).

This workflow coverage starts with tags whose `release.yml` contains the new
gate. Old tag-push definitions and reruns retain their old YAML and are not
retroactively protected at direct GHCR/Play/store staging effects. Protected
publication and provider environments must admit the reviewed workflow source;
do not rerun pre-policy staging as a substitute for current admission. Current
main-dispatched publication rechecks old source with trusted policy, but
pre-migration sources without the pnpm-11/lock-v9 workspace and `.npmrc` contract
fail closed and are not verified compatible.

These are source contracts, not a completed hosted release claim. See
[the release process](releasing.md).

### Before tagging a release

The person holding the release handoff runs both scans twice: before the full
qualification and again just before tagging. The commands are in
[publish a release candidate](release-rings.md#publish-a-release-candidate). The
tagged workflow scans again and remains the authority, because an advisory can
appear after the local scan.

The Cargo scan needs `cargo` on `PATH`. Install Rust with
[rustup](https://rustup.rs), then open a new shell and check `cargo --version`.
Without it the scan ends as `NOT_VERIFIED`, usually with `Incomplete crates.io
index`. That is not a clean result: do not tag.

When a scan reports a finding:

1. If a patched version fits the declared range, open a pull request that
   changes only the lockfile, as in
   [#6933](https://github.com/kontourai/station/pull/6933), and ask for it to go
   first in the merge queue.
2. If the fix needs a new range, an override or a patch, handle it as a normal
   dependency change with its own tests.
3. If there is no fix, only the dependency-policy owner in
   [CODEOWNERS](../../.github/CODEOWNERS) can approve a dated exception.
4. Choose the new main commit, scan it, and qualify it again.

### Nightly publication

[Nightly](../../.github/workflows/nightly.yml) scans its exact source with the
same release workflow after the source gate passes. Builds, staging and
diagnostics continue while it runs. Both scans always run, and a finding does
not fail the scan jobs in the run summary; read their logs and receipts.

Every job that distributes a Nightly checks the decision: cohort admission,
Google Play, desktop, TestFlight, the portable server and npm. The internal
TestFlight cohort runs its own scan. The checks use the same run, attempt,
source, policy and six-hour limits as a release. The repository variable
`STATION_NIGHTLY_SECURITY_GATE` decides what a failed, missing, mismatched or
expired decision does:

| Value | Effect |
| --- | --- |
| unset or `report` | Each publisher adds a warning and continues. This is the default. |
| `enforce` | Each publisher stops before it writes. |
| anything else | Each publisher stops, so a typo cannot turn enforcement off. |

Review the warnings from recent Nightlies before setting `enforce`. With
enforcement on, a finding stops every Nightly until the dependency is fixed or
a reviewer approves an exception.

A rerun that repeats a lost native build also repeats both scans and uses only
that new decision. See [the automatic retry](nightly.md#retry-after-github-never-started-a-job).

**Emergency exception.** The `nightly-security-exception` environment is set up:
it accepts only `main`, requires a reviewer and allows no administrator bypass.
To request an exception, dispatch Nightly from `main` with
`security_exception_reason` (20 characters or more). When a scan reports a
finding, the run waits for a reviewer. Read both scan receipts before approving
and leave a comment. Later Nightlies queue behind a run that is waiting.

[The exception script](../../scripts/nightly-security-exception.mjs) reads
GitHub's approval history and refuses if no person approved, so an environment
without reviewers grants nothing. The exception covers one source and one run,
expires six hours after the earlier scan started and cannot be reused by a
rerun. Both scans must have completed; an unavailable or partial scan cannot be
excepted. The `nightly-security-exception` artifact records the requester,
reviewer, reason, comment, scan digests and expiry for 90 days. The internal
TestFlight cohort has no exception route.

See [recovery after a blocked Nightly](nightly.md#blocked-by-a-security-decision).

## Native dependency review (2026-12-16)

The [native gate](../../scripts/native-advisory-gate.mjs) checks the committed
[shell lock](../../src-desktop/Cargo.lock) and
[Android keyring lock](../../patches/android-native-keyring-store/Cargo.lock)
on the central schedule and at each publication boundary above. Release
runs select the trusted policy before candidate installation. The scanner
reads Git blobs in isolated directories, without candidate Cargo configuration,
target filters or advisory exclusions. The subsequent npm job requires a
successful native decision and uses the same policy revision.

Each scan verifies the cargo-audit 0.23.0 archive by SHA-256. Both fresh
RustSec checkouts must match the upstream HEAD selected for this decision.
A future commit time or one older than seven days blocks admission. Each
lock gets an empty Cargo home. The gate verifies a fresh crates.io index
record, checksum and withdrawal flag for every registry version because a
scanner can return success even when it skipped the registry. Missing or
unsupported locks, unknown sources, registry errors and inconsistent scanner
results produce `NOT_VERIFIED`. Restore collection or review the new input
format before attempting publication again.

Inspect the `native-advisory` artifact for the candidate and policy SHAs,
lock digests, scanner and database revisions, scan times and per-lock
results. Both workflows retain it for 14 days. A vulnerability, unsoundness
warning or withdrawn version produces `FINDINGS`. Both failure states block
publication. Notices and maintenance warnings remain visible for review.
A lockfile match alone does not establish application impact.

The [native enrollment update](../design/native-relay-enrollment.md)
addresses the `crypto-bigint` timing advisory. Both locks now use
`pin-project-lite` 0.2.19 for stricter pinning checks. The shell also moves
to `async-executor` 1.14.1 for the executor shutdown fix and Serde 1.0.230
for consistent Rust version requirements. The standalone keyring lock
retains Serde 1.0.228.

The Station security maintainer owns the following maintenance review
([#6513](https://github.com/kontourai/station/issues/6513)). Recheck by
2027-01-15 or on the next native dependency refresh, whichever comes first.
These are upstream maintenance warnings. They do not grant an advisory
exception or establish an exploitable Station defect.

- [Chrono 0.4.45](https://rustsec.org/advisories/RUSTSEC-2026-0543.html)
  is a direct desktop dependency. The [process identity code](../../src-desktop/src/profile_process_identity.rs)
  formats macOS and Windows process start times for compatibility with the
  CLI. Linux reads the boot ID and process ticks. Evaluate `time` or `jiff`
  against the live-owner and timestamp tests before changing those formats.
- Linux tray integration through `ksni`, notifications through `notify-rust`
  and credential storage through `secret-service` use the zbus 5 graph.
  Tauri’s notification, opener and single-instance plugins and the Linux
  keyring adapter also depend on zbus directly. Standalone [zvariant](https://rustsec.org/advisories/RUSTSEC-2026-0370.html),
  [zbus_names](https://rustsec.org/advisories/RUSTSEC-2026-0371.html) and
  [zvariant_derive](https://rustsec.org/advisories/RUSTSEC-2026-0372.html)
  moved into zbus 6. Follow the parent crates' migrations together and
  verify tray, notification and keyring behavior on Linux. The reviewed
  Windows, macOS, iOS and Android graphs did not select these three crates.

## Sign-in, parser and HTTP updates (2026-12-22)

Eleven alerts opened on 2026-12-22. That update selected Better Auth 1.7.16,
axios 1.21 or later, es-toolkit 1.53.1 or later, domutils 4.1 or later and
Hono 4.13.28. No exception was added.

| Advisory | Station's use |
| --- | --- |
| [Better Auth phone numbers](https://github.com/advisories/GHSA-q747-mqgr-4gh7) | Station does not enable the phone number plugin. |
| [axios signal cleanup](https://github.com/advisories/GHSA-6746-99mh-37fc) | Arrives through the SAP AI provider and the VoltAgent CLI. It also needs a separate prototype pollution flaw. |
| [es-toolkit templates](https://github.com/advisories/GHSA-mc5p-3gj7-h877) | Mermaid 12 used es-toolkit. With Mermaid 13, the workspace no longer installs es-toolkit. The version override remains in place. |
| [domutils tree searches](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) and three related advisories | Arrives through the HTML parsers in Traverse and Corpus, which read page content. |
| [Hono on AWS Lambda](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) | Station does not use the Lambda adapters. |

These notes describe imports and configuration, not a reproduced exploit.

A twelfth alert, for [sanitize-html](https://github.com/advisories/GHSA-8g6g-w2rq-xcmc),
opened later that day. The lockfile now selects 2.18.2. Corpus uses it to clean
rendered Markdown and does not allow SVG or animation tags, so its settings
removed the advisory's payload in 2.18.1 as well.

Hono 4.13.28 fixes six advisories that Hono published on its own repository
before GitHub's advisory database or npm listed them. The most serious is
[streams left running after a HEAD request](https://github.com/honojs/hono/security/advisories/GHSA-mw99-gmf7-9h45).
The [scheduler route tests](../../src-server/routes/operations/__tests__/scheduler.routes.test.ts)
check that such a request releases its subscription. A clean audit therefore
means that no listed advisory matches, not that none exists.

Better Auth 1.7.16 also tightens session revocation, account linking and
trusted-origin matching. Its [local patch](../../patches/better-auth-1.7.16.patch)
moved with it and still limits startup discovery to one five-second window.

domutils 3 has no fix. It came only from the htmlparser2 10 that `linkedom`
declares, so the workspace gives `linkedom` htmlparser2 12 instead. That is
outside its declared range. The [installed-library test](../../scripts/__tests__/dependency-availability.test.ts)
covers entities, selectors, script text and nested pages. Remove the override
when `linkedom` accepts htmlparser2 12.

## Parser and HTTP stream updates (2026-10)

The workspace selects body-parser 1.20.9 and 2.4.0, undici 6.29.1 and
8.12.2, and fast-uri 3.1.9 within their existing major versions. Fieldwork
and Survey resolve Zod 4.6.7. These updates address attacker-controlled
collections, URI identity changes, response-integrity bypass, and HTTP stream
errors or retained parser state that can exhaust or terminate a process.

The [parser and integrity controls](../../scripts/__tests__/dependency-availability.test.ts)
exercise the libraries resolved by Fieldwork, Survey, Ajv and jsdom. They check
early rejection of an oversized constrained array, URI normalization and host
refusals, and case-insensitive integrity verification of matching and tampered
response bytes.

The [HTTP lifecycle controls](../../scripts/__tests__/dependency-http-availability.process.test.ts)
use disposable children and loopback servers. Express 5, the only line left
since #6668 removed the A2A server, must survive trailing bytes after a compressed frame while preserving another
raw-request consumer. Both undici lines must reject excessive content encodings
without an orphan-stream crash and enforce EventSource field-count and
unfinished-line limits after decompression. Each child must exit normally;
forced cleanup or a caught fetch rejection alone cannot pass the test.

These installed-library checks cover local behavior. They do not establish
exposure through a Station endpoint or qualify a live provider or release.

### Zod 3 removal

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
affects versions before 4.6.6. Oversized input can exhaust memory when a
validator visits every element before rejecting a constrained collection.
The workspace resolves Zod 4.6.7 and removes the expired exception from
[#4210](https://github.com/kontourai/station/issues/4210).

Review the [scoped overrides](../../pnpm-workspace.yaml) when any caller
changes. Run the [installed dependency tests](../../scripts/__tests__/dependency-availability.test.ts)
and `npm run audit:policy` before removing them.

- GitLab AI provider 3.6.1 uses a string header map for direct access.
  The [managed patch](../../patches/gitlab-ai-provider-3.6.1.patch) specifies
  both record types in CommonJS and ESM and lets Zod 4 infer the object types
  in both declaration files. Tests use synthetic responses to check valid
  headers, extra fields and rejection of invalid headers and tokens.
- VoltAgent Core 2.10.0 and 2.11.0 import two converter
  names. They select the Zod 4 path when `toJSONSchema` exists. Both names
  resolve to `zod-from-json-schema` 0.5.6. The tests require rejection of
  oversized arrays before reading any element and check valid and mistyped input.
  (Server Core 2.1.20 and A2A Server 2.0.3, and their overrides, left the graph
  with `@voltagent/server-hono` in #6654.)
- VoltAgent Scorers 2.1.0 uses five local functions from `autoevals` 0.6.2.
  The installer denies its contributor-only package manager check and verifies
  the scorers load. The unpruned container inventory includes this CLI dependency.
  Other evaluators in that package still import the `zod/v3` compatibility
  code shipped with Zod 4. The local scorer tests do not qualify those paths.

The version change does not harden the separate `zod/v3` implementation
or bound unconstrained inputs. Keep size limits at untrusted input boundaries.

## RSA signature verification (2026-10 backport, 2026-11 release)

[GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) lets an
attacker without the private key forge an RSA PKCS#1 v1.5 signature,
particularly with a low public exponent, because the verifier tolerated extra
nested DigestAlgorithm elements. From 2026-10 Station carried a managed
node-forge 1.4.0 patch backporting the element-count check from
[upstream PR #1152](https://github.com/digitalbazaar/forge/pull/1152), bound to
the installed bytes by a `remediations` record in the
[advisory ledger](../../scripts/dependency-advisory-exceptions.json).

The workspace moved to the official node-forge 1.4.3 release and removed
the patch, its `patchedDependencies` entry, its secret-scan allowlist and the
`remediations` record. The lockfile now resolves 1.5.0. Release 1.4.1 contains upstream commit
`2bce9d477a2f` ("Require canonical DigestInfo in RSA PKCS#1 v1.5 verify"),
which re-encodes the DigestInfo and requires a byte-identical canonical DER
value with or without the NULL parameter, also rejecting the nested-element
form. Upstream's own repository advisory,
[GHSA-2g46-22mc-6gwp](https://github.com/digitalbazaar/forge/security/advisories/GHSA-2g46-22mc-6gwp),
records the same CVE-2026-85393 and lists 1.4.1 as patched. The global
GHSA-86w9-cpqp-85rv record still lists no patched version (`<= 1.4.0`), so the
replacement rests on the upstream record, the commit and the controls below,
not on the global database. 1.4.3 is the smallest release that also clears the
other Forge advisories the registry reports against 1.4.0 (PEM, ASN.1 and
TLS-record denial of service, PKCS#12 MAC forgery, X.509 chain checks, and
AES-GCM tag length, among others).

The [installed-library controls](../../scripts/__tests__/node-forge-rsa-backport.test.ts)
are unchanged and exercise the package entrypoint and both browser globals. The
retained signature constructed using only an exponent-3 public key fails the
1.4.3 verifier and pristine 1.4.0 accepts it; Node crypto independently rejects
it. Valid SHA-256 signatures with exponents 3 and 65537, wrong-message
rejection, and the omitted-NULL form remain covered. These are dependency API
checks, not a reproduced Station endpoint exploit or full browser/native
qualification. The PKCS#12 path that SAP connectivity reaches through
`jks-js` still converts a keystore to PEM and refuses a wrong password.

The patch-binding verifier keeps its node-forge fixture tests but has no live
record. [Issue #3122](https://github.com/kontourai/station/issues/3122) tracked
this replacement. Optional provider packaging is tracked by
[issue #3745](https://github.com/kontourai/station/issues/3745); the upgrade
makes no universal nonreachability claim.

## Proxy, copy, and numeric formatter advisories (2026-10)

The workspace pins `proxy-addr` 2.0.8 and `fast-copy` 4.1.0. The
[proxy advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) concerns a
remote caller spoofing `X-Forwarded-For` when a consumer configures a short
IPv4-mapped IPv6 trust subnet. Both Express dependency branches use the pin;
Station's trust configuration is unchanged. Version exposure does not prove
that Station uses the vulnerable trust configuration.

The [copy advisory](https://github.com/advisories/GHSA-jggr-w7fw-pc2j) concerns
stack exhaustion from deeply nested input. `pino-pretty`, used by Station's
logging seam, creates the copier with default options. The upstream patch
limits traversal to 1,000 nested objects and throws `MaxDepthExceededError`, a
`RangeError` subclass. This bounds traversal; it does not make arbitrary deep
input succeed or establish that an unauthenticated request reaches that call.

### Legacy YAML CLI parent migration

The workspace removes `sprintf-js` and argparse 1 from the locked graph by
pinning only `js-yaml@3.15.2>argparse` to 2.0.1. The
[BIN-only patch](../../patches/js-yaml-3.15.2-argparse2-cli.patch) adapts the
legacy CLI to the modern argument API. It keeps `-v`/`--version`, help,
compact/trace errors, optional stdin/file input, and the hidden `-j`/`--to-json`
compatibility flag. That flag retains the CLI's content-based conversion; it
does not force JSON output. The parser calls use the modern names to avoid
alias deprecation messages. The YAML 3 package's library API and published
index/lib/dist bytes stay unchanged, including gray-matter's
`safeLoad`/`safeDump` callers. YAML 4's incompatible library API is not
substituted.

The installed [compatibility keeper](../../scripts/__tests__/js-yaml3-argparse2-compatibility.test.ts)
reaches the actual legacy YAML CLI and gray-matter parse/stringify boundary.
The reviewed candidate's managed install and separate verification completed
on Node 24.19.0. Its complete lock and installed inventories found no
`sprintf-js` or argparse 1; the installed Voltagent CLI and Core consumers
resolved the patched YAML 3 copy and argparse 2.0.1. All 32 published library
artifacts matched. Replacing only that owned installed BIN with its original
bytes caused 14 compatibility failures; exact restoration returned all 19
controls to PASS. These are source-bound local observations, not a hosted,
provider, native, or release receipt.

The current six-view registry audit found no formatter advisory in this
candidate. The obsolete formatter residual is removed in the same remediation;
its original expired-and-unused failure remains retained evidence. All other
records and expiry dates are preserved. No expiry is renewed, no unused record
is automatically accepted. The unregistered historical formatter patch file
was deleted afterwards (#2722); it remains in git history. Graph removal addresses dependency presence;
it does not establish that a Station endpoint was unreachable or that upstream
published a patched formatter.

### Historical formatter patch and acceptance

This section records the superseded graph. It retained `sprintf-js` version
1.0.3 with a Station-owned package patch (`patches/sprintf-js-1.0.3.patch`, now
deleted), bound through `patchedDependencies` and the lockfile hash. The
[formatter advisory](https://github.com/advisories/GHSA-hp3w-g68c-fv3c) concerns
attacker-controlled precision causing an uncaught numeric `RangeError`. The
patch covers both `src/sprintf.js` and the shipped `dist/sprintf.min.js`:
`e` and `f` precision is capped at 100; `g` precision is clamped to 1–100 on
Station's Node 24 runtime. Supported precision and omitted-precision behavior
stay unchanged. Unsupported precision now rounds at the bound; explicit
`g` precision zero uses one significant digit instead of throwing. This is a
compatibility choice for previously invalid input, not a new upstream version.
Width, padding, parser input size, and nonnumeric type errors are outside this
patch's scope. The Angular artifacts delegate to the formatter globals.

That graph's dependency path was VoltAgent → gray-matter → js-yaml 3 → argparse 1 →
sprintf-js. Gray-matter uses js-yaml's library `safeLoad`/`safeDump` exports;
that library entrypoint does not import argparse. The bundled js-yaml CLI
does import argparse. Installed dependency reachability is broader than an
executed Station request path; this inspection does not prove remote format
control. Keep the legacy YAML API rather than forcing js-yaml 4, where those
calls no longer have the same contract.

The registry advisory scan may continue to report patched `sprintf-js` 1.0.3
by version. Patch application and bounded behavior evidence do not imply a
green advisory floor. At reviewed revision `2285053942`, controlled dependency
probes on Node 24.19.0 checked source and minified formatter code through CJS,
browser globals, and AMD. All 66 supported-output comparisons matched the
unpatched baseline. Numeric boundary and 400-digit precision probes confirmed
bounded rounding, including the explicit `g0` tradeoff; Angular wrapper
delegation and legacy YAML library/CLI controls passed. These are dependency
behavior observations, not production reachability or full browser/native
qualification.

That historical scan remained red for high-severity `source-map-js` and the
version-reported production `sprintf-js` advisory. The reviewed composed graph
inherited `source-map-js` 1.2.2 from the existing Dependabot change. Managed
installation and verification observed that version and the exact patched
formatter bytes on Node 24.19.0; this does not establish hosted qualification.

Brian approved an exact root production `sprintf-js` 1.0.3 residual for
GHSA-hp3w-g68c-fv3c through **2026-10-13**, conditional on drift/restoration
proof, independent review, and installed binding verification. The
[residual record](../../scripts/dependency-advisory-exceptions.json) retained
that expiry and had no automatic renewal. It accepted the version-reported
finding for the reviewed local patch; it does not claim upstream remediation
or absence of attacker-controlled Station format strings.

The [policy evaluator](../../scripts/dependency-advisory-policy.mjs) directly
called the [patch-binding verifier](../../scripts/lib/dependency-patch-binding.mjs)
before accepting this residual, through an optional structured `patchBinding`
beside the twelve required legacy string fields. For that exact formatter
identity, deleting the binding failed; there was no identity-only fallback.
The verifier checked Node 24, parsed workspace and lock references, the patch
SHA-256, production graph presence, and the source and minified bytes of every
accounted installed formatter instance. Missing evidence, drift, unaccounted
copies, or caller-directory/file/symlink/case-equivalent module shadows failed
closed. The guard is a check of the current installed tree, not continuous
protection against a same-user writer changing files after verification.

The formatter identity has since been removed from the verifier (#2722). The
residual that used it is gone. The verifier's only admitted identity is the
node-forge remediation, and since node-forge moved to the official release
above no `remediations` record uses it: the verifier is dormant but still
tested. A residual that carries a `patchBinding` is now refused as an
unknown field, and the installed-tree controls (drift, unaccounted copies and
caller-directory, file, symlink and case-equivalent shadows) run against the
node-forge fixture in `scripts/__tests__/dependency-patch-binding.test.ts`.

At that review the guard's 109 real-file, CLI, and legacy controls passed, including named
bad cases and exact restoration. Disabling only the production verification
call caused 17 failures; restoration returned all 109 tests to PASS.
Independent review passed at `e319df1a89`. These guard controls complement the
six-entrypoint formatter proof above; neither establishes a production request
path or whole-source qualification. The actual audit owns the current floor
verdict and remains separate from these proofs.

Recheck before expiry, on dependency, patch, source/minified bytes, Node runtime,
or entrypoint changes, and when untrusted production format control is found.
Withdraw acceptance on mismatch. The YAML CLI parent migration above removed
the formatter from the graph, so the residual and the local formatter patch are
both gone. No unrelated exception, baseline, severity, or proxy trust
policy is changed.

## Shell quoting and MCP credential issuer advisories (2026-10)

The workspace pins `shell-quote` 1.11.0, `@modelcontextprotocol/client` 2.5.0
in the root and Shared importer, and `@modelcontextprotocol/sdk` 1.32.2.
Exact overrides cover transitive client/SDK consumers. The client and server
both require `@modelcontextprotocol/core` 2.5.0.
No Station code imports core directly.

The [shell-quote advisory](https://github.com/advisories/GHSA-pqg4-j6r4-53mv)
concerns attacker-controlled line terminators in a string after a comment token
in `quote()`, allowing shell execution when the resulting string is executed.
Version 1.11.0 rejects LF, CR, U+2028 and U+2029 in that position. Bounded
controls observed those rejections and preserved ordinary quoting and editor
argument parsing without executing a shell. Station's inspected transitive
caller, launch-editor, calls `parse()` and launches an argument array; direct
Station exploitation of the advisory has not been reproduced.

The [MCP advisory](https://github.com/advisories/GHSA-6qxp-vccf-f47h) concerns a
compromised remote MCP server choosing a different authorization server to
receive previously saved refresh tokens or client secrets. The patched client
and SDK retain issuer metadata and refuse credentials bound to another issuer.
An upgrade alone does not repair an application that strips issuer fields,
uses a bundled provider without its required expected issuer, or bypasses the
supported authorization path.

Station's [OAuth provider](../../src-server/services/plugins/tool-server-oauth.ts)
already stores the complete supplied credential value, binds records to their
resource and owner, and refuses reads with missing or mismatched issuer context.
The inspected HTTP client uses this provider and the vendor's context-aware
`tokens()` and `clientInformation()` calls. Station's inspected v1 SDK caller
uses stdio. The repair changes vendor inputs; it does not clear or migrate
credentials, loosen issuer checks, or change OAuth trust policy. Focused
provider, mounted OAuth-runtime, local-custody and Strands-stdio controls passed
against the new graph. These controls do not establish every transitive
consumer's remote authorization behavior or prove an attacker reached Station.
New interactive sign-in trust and direct low-level vendor calls remain
separate from this advisory's saved-credential binding claim.
A [configured OAuth client](connections.md#authorization-server-binding) has no
issuer of its own, so Station uses it only with the issuer the operator
declares. Every pre-registered client needs one, and a mismatch is refused from
configuration before a secret, code or verifier leaves Station, independent of
per-person credentials, disconnects and concurrent sign-ins. The binding
authority also releases the secret only for the issuer, endpoint and
integration instance its grant recorded, checked at every token request, so
no integration writer can redirect it and a recreated integration cannot
inherit it.
Dynamic registration without a declared issuer pins the server of its first
completed sign-in for that resource and refuses others afterwards; only that
first sign-in is trust-on-first-use, as the connections guide states.

The earlier local audit and hosted receipts retain their observation times:
these newly disclosed findings do not rewrite those results. Current audit,
new-source CI, normal hooks, hosted checks and actual landing each own their
subsequent verdict. At the time of that MCP repair, the formatter patch, machine binding and exact
2026-10-13 residual remained unchanged. The parent migration above is a separate
remediation; no new advisory exception is added.

## Lifecycle scripts are reviewed capabilities

Use `npm run dependencies:ci` for a frozen install and
`npm run dependencies:install` when intentionally updating dependencies. The
managed entry point bootstraps the exact pnpm version in `package.json`, forces
an inert install, and validates every installed lifecycle package's locked
identity and complete hook set before running approved commands. Keep npm for
script execution and publication; do not use raw npm to install this workspace.

Before a frozen install, Station checks direct root resolutions in the pnpm
lockfile against approvals for the same root package path. A version mismatch
stops the install even if a nested dependency still needs the approved version.
Review the new package and hooks before updating the approval. Intentional
dependency updates can still regenerate the lockfile. The full installed
inventory check covers nested copies, aliases and unfamiliar lockfile shapes.

On GitHub Actions, approved native hooks use headers bundled with the running
Node distribution when available, avoiding a separate header download during
compilation. An explicit `npm_config_nodedir` takes precedence. Other hosts and
Node distributions without bundled headers retain node-gyp's normal selection.

`pnpm-workspace.yaml` owns workspace membership, overrides, pinned build
permissions, and native patches. The retained npm workspace list supports
existing `npm run --workspace` commands and is checked for parity. The hoisted
layout preserves existing native consumers. Clone-or-copy imports and a local
store layout prevent approved native writes from modifying another worktree;
on filesystems without copy-on-write clones, copying trades disk savings for
that isolation.

The runner verifies native artifacts, Station's Node contract, and Git hooks.
The VoltAgent patches are applied by pnpm from `patchedDependencies`; their content
hashes are bound to the lockfile. The [Core 2.10.0](../../patches/voltagent-core-2.10.0.patch) and
[Core 2.11.0](../../patches/voltagent-core-2.11.0.patch) patches await ordinary input
persistence before starting the model, preventing a fast reply from preceding
its user's message in durable history. The real-framework regression in
`src-server/runtime/frameworks/__tests__/voltagent-memory-order.test.ts` holds
the first storage read and verifies model admission and persisted ordering.
Remove a version's patch only after that test passes against an upstream fix
for that version.
The 2.11.0 patch also awaits the configured observability flush attempt at
normal `streamText` finish. Its CJS and ESM regression in
`src-server/runtime/frameworks/__tests__/voltagent-stream-finish-flush.process.test.ts`
holds a real span processor and checks stream EOF after fulfillment or rejection;
Node `auto` and `never` strategies remain no-flush controls. This preserves the
existing export-error handling and OpenTelemetry timeout semantics. A timeout can
settle the flush attempt while its exporter remains active, so stream completion
is not proof that every exporter or other run resource has settled. This change
does not extend the 2.10.0 patch or qualify cancellation and early-return paths.

Station owns model discovery. The Core 2.11.0 patch removes the import-time
development refresh of the models.dev registry from both module formats.
Otherwise, launching without `NODE_ENV=production` can download and parse
the full catalog and schedule recurring downloads. Built-in providers,
existing cache reads and explicit registry refresh remain available. The
import test below exercises both formats with an empty cache and an offline
fetch recorder, including an explicit refresh as a control.

The 2.11.0 patch also loads VoltAgent's OTLP log and trace exporters and its
JSON serializers when they are first needed: the exporters once VoltAgent's default
observability finds a VoltOps client, the serializers on the first export of VoltAgent's
serverless observability, which Station does not use. Before, importing the
module loaded them. Station's default local-only observability never
exports to VoltOps, so it can avoid loading the transformer at startup. The CJS and ESM regression in
`src-server/runtime/frameworks/__tests__/voltagent-otlp-on-first-use.process.test.ts`
records that importing VoltAgent loads none of them. The VoltOps control cases in
`src-server/runtime/bootstrap/__tests__/voltagent-managed-telemetry.test.ts`
still send traces and logs to a local recorder through the deferred exporters;
no test runs the deferred serializers. An exporter package that cannot load now
fails inside VoltAgent's existing processor setup, which drops VoltOps export
quietly, as it already did for an exporter that could not be constructed.

The stream finish tests pin Core 2.11.0 and AI SDK 6.0.354. The installed
CommonJS and ESM entry points for `ai` and `ai/test` matched the registry
archive verified against the lockfile. Between 6.0.347 and 6.0.354, only the
version constant changed in the `ai` entry points. The `ai/test` entry points
were byte-identical.

When either version changes, review the source delta and run all eight
combinations of module format and flush strategy on the new pair. Retain the
held processor, callback order, consumer EOF and cleanup assertions. These
cases cover normal text completion only.

The lifecycle allowlist still owns the stronger
exact-hook and artifact proofs; a successful raw pnpm install is not their
receipt.

`npm run dependencies:check` fails on an unknown, nested-path, version,
integrity, lifecycle marker, platform, or stale-entry change. An entry's
`path` is the package directory relative to the checkout as the inventory
records it: `node_modules/<package>`, a nested
`node_modules/<parent>/node_modules/<package>`, or, when pnpm materializes a
copy under a workspace package, `<workspace importer>/node_modules/<package>`
where the importer is a directory listed under `importers` in
`pnpm-lock.yaml` (never `.`, never an arbitrary prefix). `npm run
dependencies:propose` emits a review starting point; it is not an approval.
Every approval names an owner, reason, artifact proof, purl, and dependency
refresh/removal/advisory trigger. The release SBOM context carries the exact
allowlist digest and purls. Windows native proof remains a platform receipt,
not something inferred from Linux or macOS.

The managed installer warns when a lifecycle approval has 14 UTC calendar
days or fewer before its expiry date. The warning names the locked path,
package, owner, and last approved date. GitHub Actions shows the warning as
an annotation, including on the scheduled dependency advisory audit. The
installer still rejects an approval on the first UTC day after its expiry.

The exact node-pty 1.2.0-beta.18 approval includes upstream Windows handle-table
locking and startup cancellation fixes (#4626). Its reviewed Windows artifacts
are the ConPTY addon, console-list addon, bundled DLL and OpenConsole executable;
this package no longer ships Winpty. Managed installation still verifies every
selected-platform artifact and performs the real PTY handshake. The empty Linux
prebuild channel continues to require a source build. For an approved Linux
source-build decision, the lifecycle forces `npm_config_build_from_source=true` for node-pty's
hooks, overriding a caller's `false`; an archive-provided prebuild cannot skip
compilation. This override is local to those hooks. A pinned Linux target or
another package keeps its existing environment and admission checks. Inspecting
an ARM64 binary or PDB does not establish ARM64 runtime behavior.

```bash
npm run audit:policy
```

The command obtains one `pnpm audit --json` registry response and derives full
and production reachability from the lock. The root view combines all managed
workspace importers; SDK and Shared each use their own importer closure.
It preserves critical/high blocking and exact production residual policy.
Run locally it covers all three scopes. The central scheduled scan and release
promotion gate cover all scopes; feature CI does not call this command.
It fails for every
critical or high advisory that is not fixed or exactly matched by a current
exception, and for every production moderate or low advisory that is not
exactly matched by a current residual record. It also fails for malformed,
expired, duplicate, severity-mismatched, or unused records. Blocking audit
records must resolve through an acyclic `via` graph to concrete advisory
identities, and the normalized blocking metadata counts must match the records. Audit
subprocess signals and operational exit statuses also fail closed.

The retained legacy npm audit runner records bounded phase diagnostics under
`.kontourai/verification-output/dependency-audit/`. Separate started and terminal
facts distinguish interrupted work from settled children; retries keep distinct
identities. Completed npm phase timings, bulk response status/duration, actual
tool versions and child elapsed/status are observations, not policy verdicts.
The child uses npm's info log level so actual version messages and HTTP timing
messages are both emitted; the narrower HTTP level suppresses version messages.
Missing phase completion is unknown, not zero. Package names, raw URLs, config,
advisory payloads and npm debug output are never copied into these artifacts.
Private npm timing files are removed after child settlement; a hard interruption
may leave them in the operating system's temporary directory, outside upload
roots. CI and scheduled scans retain the bounded diagnostics even after failure.
This instrumentation does not change scan scopes, concurrency, retries,
deadlines, or the advisory floor. Missing diagnostic storage is reported without
changing the audit outcome.

The current root manifest selects the pnpm branch in
[`collectAudits`](../../scripts/dependency-advisory-policy.mjs).
[`runPnpmAudit`](../../scripts/lib/pnpm-advisory.mjs) retains separate started
and terminal receipts per workspace attempt in the same diagnostics directory.
It records the wrapper's observed toolchain, launch, process, cleanup, output,
and decode times, plus the child status or signal when observed. The terminal
receipt lists operational failure phases, including deadline expiry.
A decoded exit-one response can carry advisories for policy evaluation.
Policy evaluation separately validates the decoded schema and advisory rules.
Registry phases inside pnpm remain unknown to the wrapper. The JSON receipts
contain bounded metadata only. Owned-process
capture, the 240-second attempt deadline and the two-attempt operational
retry cap retain their existing values.

## Local CodeQL SARIF policy

The hosted security-analysis workflow is a JavaScript/TypeScript source scan
with `security-extended` queries and no build. It skips test code only
(`**/__tests__/**`, `tests/**`, `**/*.test.*`, `**/*.spec.*`), through an
inline config the workflow gate pins, so a candidate cannot widen it. It writes the action's documented
`javascript.sarif` output into job-temporary storage, requires exactly one such
file, then uses the checker read from the exact base commit—not the candidate
checkout—to bounded-read, strict-parse, and atomically canonicalize it before
semantic enforcement. Its 30-minute job limit is deliberate headroom over a
10m55 successful security-extended analysis, not an unbounded retry window. It
runs on a disposable hosted runner and deliberately uses
`upload: never`: this repository does **not** claim that GitHub ingests or
displays the result. The heavy CodeQL analysis runs on coalesced pushes to
`main`, on a daily schedule (`11 9 * * *` UTC), and on manual dispatch, warming
the default-branch TRAP cache and enforcing stale baseline removal; a red run
on `main` opens **Main pipeline red: PR: Security analysis** through
`main-health.yml`. On pull-request and merge-group events, `CodeQL JavaScript
and TypeScript` reports skipped while `Dependency review` still runs.

When a CodeQL SARIF file is available locally, validate its evidence before
using it in a review:

```bash
npm run codeql:sarif:check -- --input=/absolute/path/to/codeql.sarif
```

The local policy rejects empty, malformed, truncated, rule-free, or failed
analysis evidence; it requires an identified CodeQL run, rule inventory,
valid rule references, result messages, and severity resolved from the result
or its referenced rule. Structural evidence failures and unbaselined error-level
results block. Exact error entries in `scripts/codeql-error-baseline.json` are
reported as baselined; warning/note results are advisory. A nonempty result list
therefore need not fail. Stale baseline entries fail on `push`, `schedule`, and `workflow_dispatch` runs
on `main` (and warn on candidate checks). The owner is
[`codeql-sarif-policy.mjs`](../../scripts/codeql-sarif-policy.mjs). A clean
completed scan may legitimately have an empty result list.

These checks validate the supplied evidence's structure and findings. A valid
local file is not proof that a trusted CodeQL execution produced it; the hosted
workflow separately owns capture and protected-base enforcement.

GitHub ingestion is **NOT_VERIFIED**. Rust analysis is also **NOT_VERIFIED**:
this foundation initializes only `javascript-typescript` and does not build or
analyze Rust. Do not infer coverage of native code, a hosted finding, or a
repository security-alert state from this workflow.

## Hosted dependency review

For pull requests and merge groups, the same base-controlled workflow also calls GitHub's
`actions/dependency-review-action` directly on a disposable hosted
Linux runner. It has read-only contents permission, checks high and critical
dependency changes (`fail-on-severity: high`), disables license checks and
warn-only behavior, and never checks out or executes candidate code. It does
not use secrets, caches, artifacts, persistent runners, or PR comments.
Merge-group review supplies its explicit base/head SHAs; a PR uses the action's
PR context. Workflow presence and local tests do not establish a hosted result.

The capability is not assumed to be available merely because the workflow is
present: if GitHub dependency review is unavailable for the repository or its
plan, the dependency-review capability is **NOT_VERIFIED**. A missing or
unavailable capability is not a green dependency review, and this workflow
does not claim hosted advisory ingestion or GitHub alert state.

## Investigate a failure

Capture both the complete development graph and production reachability:

```bash
npm run audit:policy
```

This reports each selected view's full graph and production closure from
one registry snapshot. Registry advisory data changes over time; use the
executable report rather than copying historical totals into automation.

The full graph is never suppressed: its counts remain in the report even when
development-only moderate or low findings need no production residual record.
Production reachability is an additional exact-record requirement, not a broad
severity waiver.

Prefer the smallest compatible direct update. When a vulnerable transitive
version remains, add the narrowest compatible `overrides` entry that cannot
affect an unrelated dependency path. Update overrides in `pnpm-workspace.yaml`, then regenerate the workspace lock:

```bash
npm run dependencies:lock
npm run lockfile-sync:gate
npm run dependencies:ci
npm run audit:policy
```

The SDK and Shared resolve Station Contracts from the in-repo workspace.
Keep the public semver declarations for npm publication; pnpm's checked
workspace links select local source during development. Do not create an
independent lockfile inside a root-managed workspace.
Never use `npm audit fix --force`; major dependency migrations require their own
review and compatibility evidence.

## Exceptions

Critical/high exceptions and production moderate/low residual records live in
`scripts/dependency-advisory-exceptions.json`. They are short-lived, exact
advisory dispositions, not package or severity allowlists. A residual record
must contain the exact `scope`, `package`, resolved `version`, `advisory`,
`severity`, and `reachability`, together with an `owner`, concrete
`disposition`, compensating `controls`, HTTPS upstream or tracking URL,
`expires`, and a `recheckTrigger`. The gate rejects a missing, mismatched,
expired, duplicate, or unused record.

Within 14 days of an `expires` date the policy prints a `WARN:` line naming
the record and the days remaining, and raises it as a GitHub warning
annotation on any Actions run that scans — the six-hourly scheduled run in
`.github/workflows/dependency-advisory.yml`. Release scans retain the warning
text in their decision output too. The reminder never changes the
exit code, so renew or remediate before the date rather than after the floor
starts failing.

The central schedule detects registry-side changes without attributing them to
an unrelated feature PR. Newly disclosed advisories and newly unused residuals
remain failed policy decisions. Use its single assigned tracker for remediation;
neither a feature merge nor a usable Nightly claims that the advisory floor is
clean. Preview/Stable promotion checks the selected source afresh.

Critical/high exception entries contain only:

```json
{
  "scope": "root",
  "package": "example-package",
  "advisory": "GHSA-xxxx-yyyy-zzzz",
  "severity": "high",
  "owner": "station-maintainers",
  "reason": "Why a compatible fix cannot land yet.",
  "trackingIssue": "https://github.com/kontourai/station/issues/123",
  "expires": "2026-08-01"
}
```

The scope, package, advisory identity, and severity must match exactly. The
owner reviews the tracking issue and expiry date on every dependency PR. Extend
an expiry only with fresh evidence in that issue. Remove the exception in the
same change that fixes the advisory: unused entries deliberately fail CI.

Dependency repairs retain lock inspection and compatibility evidence. No live
advisory scan is added to a Dependabot or human feature PR. The retained local
CLI can narrow scopes when explicitly invoked in an event context; its
classifier is not an automatic PR, queue or Nightly scan. The scheduled and
promotion callers always select all scopes, irrespective of a diff.

## 2026-12 gRPC and glob dependency updates

The OpenTelemetry exporter now resolves `@grpc/grpc-js@1.14.7` within the
existing workspace override. For the [minimatch advisory](https://github.com/advisories/GHSA-p9q2-3w37-w9wr),
`glob@14.0.8` now uses the same `minimatch@11.0.28` as `glob@15.0.17`.
The affected 11.x range ends before 11.0.25. Check all six views with
`npm run audit:policy`. The root production graph includes both packages,
and the SDK and Shared production graphs include minimatch.

## 2026-09 grpc-js and DOMPurify floor

The September update selected `@grpc/grpc-js@1.14.5` for the
[optional-client-certificate advisory](https://github.com/advisories/GHSA-m9gg-hp2v-232j)
and `dompurify@3.4.16` for
[detached-subtree sanitizer handlers](https://github.com/advisories/GHSA-p98j-92pf-mc4p).
The [handler-error disclosure](https://github.com/advisories/GHSA-f596-whhp-79r4)
also affects 1.14.5. Its first fix on the 1.14 line is 1.14.6.

The threats are remote callers reaching certificate-based gRPC authentication
or failing handlers, and untrusted markup reaching in-place sanitization with
node-removing after-sanitize hooks.

Station's locked gRPC path belongs to the OpenTelemetry exporter client;
source review found no first-party gRPC server or `getAuthContext` caller.
The chat HTML renderer sanitizes strings with default options. Plugins receive
the shared sanitizer API and may supply configuration, so absence of first-party
in-place hooks does not qualify every plugin. These caller bounds are source
evidence, not a reproduced Station exploit.

The live advisory floor failed before these patches and passed afterward for
root, SDK and Shared. The real chat sanitizer and shared-plugin consumer tests
passed, as did SDK typechecking and the managed frozen install. Minimum release
age, lifecycle permissions, sanitizer configuration and existing residual
expiries remain unchanged; no new exception was added.

## 2026-09 Axios floor

The Station workspace override requires Axios 1.20.0 or newer compatible 1.x,
and its lockfile selects 1.20.0. This fixes the new high-severity advisory floor
that blocked the Agent SDK merge candidate. The existing advisory policy and
its accepted residuals are unchanged.

The threat models include an untrusted server returning a crafted redirect
under Node environment-proxy/NO_PROXY handling (availability), and existing
same-process prototype pollution changing form serialization or transport
options. Fully privileged malicious code can already control its process;
this update does not isolate it or grant new request authority. See the
[redirect advisory](https://github.com/advisories/GHSA-mghh-pgcx-3jjj) and
[form-options advisory](https://github.com/advisories/GHSA-x97p-jq2g-jp4f).

A network-free public `axios.toFormData` probe with an inherited `maxDepth: 1`
failed on 1.18.1 with `ERR_FORM_DATA_DEPTH_EXCEEDED`; 1.20.0 retained the clean
nested serialization. The live full/production audit views for root, SDK, and
Shared passed after the update. These are dependency-level evidence, not a
reproduced remote exploit against Station. Runtime Axios consumers include
transitive SAP HTTP clients, localtunnel, and PostHog; their configuration and
network reachability determine which advisory conditions apply.

## 2026-10 Axios redirect credential boundary

The workspace pinned `axios>follow-redirects` to 1.16.1 (since raised to 1.16.2,
see [the 2026-11 floor](#2026-11-advisory-floor)) for
[GHSA-q3jh-wrc6-jgq8](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8) and
[GHSA-8r9p-f939-6h3c](https://github.com/advisories/GHSA-8r9p-f939-6h3c).
Both affect 1.16.0. The threat is an attacker-controlled redirect destination
receiving credential headers that the caller expected the library to strip:
array-form built-in headers could bypass removal, and custom sensitive names
containing regular-expression characters could be matched incorrectly.
The override is limited to Axios's child dependency and preserves both locked
debug peer contexts. Axios itself remains 1.20.0.

Bounded tests against the installed library observed both credential vectors
stripped across different loopback origins, with harmless and collateral-name
headers retained. A public Axios control also observed credentials on an
initial direct request and the expected cross-origin removal. On a same-origin
redirect Axios retains ordinary and configured custom headers but removes
`Proxy-Authorization` through its own existing proxy callback. The first
external harness expected that proxy header to survive and failed; the
source-backed successor corrected that expectation without changing Axios.

These are local synthetic dependency controls, not a reproduced Station exploit
or qualification of every SAP, localtunnel, PostHog, proxy, TLS, or native path.
Callbacks that add headers after stripping and caller configuration remain
separate review cases. The single recorded advisory-floor run evaluated all six
views and passed with the existing braces exception, installed-byte Forge
remediation and tracked moderate residuals retained. Its raw registry JSON was
not retained. That audit was mistakenly launched after the first harness
failure; the result does not erase that sequencing failure or upgrade the
original failed harness. No exception, deadline or release-age rule changed.

## 2026-09 gRPC floor

The workspace override allows compatible 1.x versions starting at
`@grpc/grpc-js@1.14.5`. The September lockfile selected 1.14.5. The
[certificate-authentication advisory](https://github.com/advisories/GHSA-m9gg-hp2v-232j)
identifies 1.14.5 as patched on the 1.14 line.

The threat is an unauthorized client certificate being exposed as authorized
when a gRPC server permits optional client certificates and uses `getAuthContext`
for authentication. Station's own server code does not call `getAuthContext`;
its installed dependency path is the OTLP gRPC exporter. This correction is
bounded by version and source inspection, not a reproduced remote certificate
attack against Station. It changes no Station authentication contract or
advisory-policy exception.

## 2026-09 DOMPurify floor

The root dependency and lockfile select DOMPurify 3.4.16, fixing the
[in-place hook-detachment advisory](https://github.com/advisories/GHSA-p98j-92pf-mc4p).
Its threat model is untrusted markup processed in `IN_PLACE` mode with a
node-removing after-sanitize hook. Station's first-party HTML renderer uses
string sanitization without those options or hooks; the plug-in bridge exposes
the underlying sanitizer API. No matching first-party caller was found.

An isolated jsdom probe retained a descendant `onerror` attribute after hook
detachment on 3.4.15, while 3.4.16 removed it. That proves the library-level
neutralization difference; it does not execute an attacker script or establish
an exploitable Station path. The live advisory floor passed after the gRPC and
DOMPurify corrections without new exceptions.

## 2026-07 critical/high disposition

This dated matrix records the intake snapshot. One package row can contain
multiple advisory identities because the policy evaluates each identity
independently. `Production` means the finding was present in the root
`npm audit --omit=dev` snapshot; it does not weaken the full-graph CI rule.

| Scope | Package | Advisory identities | Reachability | Disposition |
| --- | --- | --- | --- | --- |
| root | `axios` | `GHSA-pmwg-cvhr-8vh7`, `GHSA-pf86-5x62-jrwf`, `GHSA-6chq-wfr3-2hj9`, `GHSA-q8qp-cvcw-x6jj`, `GHSA-hfxv-24rg-xrqf`, `GHSA-777c-7fjr-54vf`, `GHSA-p92q-9vqr-4j8v`, `GHSA-j5f8-grm9-p9fc`, `GHSA-3g43-6gmg-66jw`, `GHSA-35jp-ww65-95wh` | Production | Override fixed at 1.18.1. |
| root | `fast-uri` | `GHSA-q3j6-qgpj-74h6`, `GHSA-v39h-62p7-jpjc` | Production | Override fixed at 3.1.3. |
| root | `form-data` | `GHSA-hmw2-7cc7-3qxx` | Production | Override fixed at 4.0.6. |
| root | `lodash` | `GHSA-r5fr-rjxr-66jc` | Development | Override fixed at 4.18.1. |
| root | `node-forge` | `GHSA-2328-f5f3-gj25`, `GHSA-q67f-28xg-22rw`, `GHSA-5m6q-g25r-mvwx`, `GHSA-ppp5-5v6c-4jwp` | Production | Override fixed at 1.4.0. |
| root | `path-to-regexp` | `GHSA-j3q9-mxjg-w52f` | Production | `router` path override fixed at 8.4.2; the unrelated Express 0.1 path remains on its compatible line. |
| root | `picomatch` | `GHSA-c2c7-rcm5-vvqj` | Production | Affected 2.x paths fixed at 2.3.2 without downgrading 4.x consumers. |
| root | `socket.io-parser` | `GHSA-677m-j7p3-52f9` | Production | Override fixed at 4.2.6. |
| root | `vite` | `GHSA-v2wj-q39q-566r`, `GHSA-p9ff-h696-f583`, `GHSA-fx2h-pf6j-xcff` | Development | Direct dependency fixed at 7.3.6. |
| root | `vitest` | `GHSA-5xrq-8626-4rwp` | Development | Root, Connect, and SDK fixed at 3.2.6; coverage aligned at 3.2.6. |
| root | `ws` | `GHSA-96hv-2xvq-fx4p` | Production | Direct dependency fixed at 8.21.0; `engine.io-client` fixed at 6.6.6 so its nested `ws` selects 8.21.0. |
| shared | `@hono/node-server` | `GHSA-wc8c-qw6v-h7f6` | Production | Regenerated shared lock selects 1.19.14. |
| shared | `express-rate-limit` | `GHSA-46wh-pxpv-q5gq` | Production | Regenerated shared lock selects 8.3.1 or newer compatible 8.x. |
| shared | `fast-uri` | `GHSA-q3j6-qgpj-74h6`, `GHSA-v39h-62p7-jpjc` | Production | Regenerated shared lock selects 3.1.3. |
| shared | `hono` | `GHSA-q5qw-h33p-qvwr`, `GHSA-88fw-hqm2-52qc` | Production | Regenerated shared lock selects 4.12.25 or newer compatible 4.x. |
| shared | `path-to-regexp` | `GHSA-j3q9-mxjg-w52f` | Production | Regenerated shared lock selects 8.4.2. |

The final 2026-07 policy run reports no unaccepted critical/high advisory in
root, SDK, or shared. No exception was required.

## VoltAgent dependency controls

The December 16 update removes the three expired production risk acceptances
tracked in [#3510](https://github.com/kontourai/station/issues/3510). The
[workspace overrides](../../pnpm-workspace.yaml) apply to VoltAgent Core
2.10.0 and 2.11.0, Logger 2.0.2 and CLI 0.1.21. Review the resolved paths
again when updating any of those callers.

- Core's trace exporter used OpenTelemetry core 2.0.1. Its log exporter,
  transformer and the log SDK used 2.1.0. Both versions lack the baggage
  propagation bounds in [GHSA-8988-4f7v-96qf](https://github.com/advisories/GHSA-8988-4f7v-96qf).
  The OTLP exporters, transformer and log packages now resolve together at
  0.219.0, whose internal pins select core 2.8.0. VoltAgent constructs log
  processors with the exporter as the first argument. Moving to 0.220.0
  or later requires adapting those calls to an options object.
- Both Core versions and the CLI call `uuid.v4()` without a buffer. They now
  resolve 11.1.1, which retains that API and fixes the buffer checks for
  other generators in [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

Run [the installed dependency tests](../../scripts/__tests__/dependency-availability.test.ts)
and the VoltOps export and telemetry policy controls above before removing
the overrides. A patched top-level package alone does not establish what
the nested callers load. Run `npm run audit:policy` for all six views.

## 2026-08 production residual inventory

This section preserves the **2026-08-08 npm intake**, including then-current
versions, controls and recheck date. It is not today's pnpm graph, advisory
inventory or active exception approval. Use the current policy output and
exception file for current disposition.

The 2026-08-08 root `npm audit --omit=dev --json` snapshot has zero critical
or high findings, 18 propagated moderate records, and six propagated low
records. They resolve to the exact five `residuals` entries enforced by
`npm run audit:policy`; the full root graph reports 26 moderate and six low
records because eight moderate records are development-only. Recheck every row
by **2026-09-08**, or immediately when the named upstream releases a
compatible version.

| Package / version | Advisory | Production reachability and current control | Recheck source |
| --- | --- | --- | --- |
| `@hono/node-server@1.19.15` | [`GHSA-frvp-7c67-39w9`](https://github.com/advisories/GHSA-frvp-7c67-39w9) | Nested under the current `@voltagent/server-hono@2.0.14`; Station's own runtime tests import the separately resolved patched `@hono/node-server@2.0.12`, and Station has no direct `serveStatic` import. A major override is not compatible with the upstream package's `^1.14.0` declaration. | `@voltagent/server-hono` release notes and `npm audit --omit=dev --json` |
| `@opentelemetry/core@2.0.1` and `2.1.0` | [`GHSA-8988-4f7v-96qf`](https://github.com/advisories/GHSA-8988-4f7v-96qf) | Nested under the current `@voltagent/core@2.9.2` and `@voltagent/logger@2.0.2`; the root's independently managed OpenTelemetry graph resolves `2.10.0`. The VoltAgent package is at its published current version, and `npm audit` offers no compatible fix. | VoltAgent release notes and `npm audit --omit=dev --json` |
| `uuid@9.0.1` | [`GHSA-w5hq-g745-h8pq`](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | Nested only under the current `@voltagent/core@2.9.2`; a root override would cross the framework's private dependency boundary, and `npm audit` offers no compatible fix. | VoltAgent release notes and `npm audit --omit=dev --json` |
| `@ai-sdk/provider-utils@3.0.30` | [`GHSA-866g-f22w-33x8`](https://github.com/advisories/GHSA-866g-f22w-33x8) | The six propagated low records resolve through VoltAgent's nested AI SDK provider graph. A root override cannot safely replace that framework-private 3.x dependency; Station keeps the affected provider path behind authenticated runtime entrypoints and existing request-size limits. | VoltAgent and AI SDK release notes plus `npm audit --omit=dev --json` |

## Title policy publication

The trusted title-status job receives `statuses:write` solely for title policy.
The isolated source-policy publisher below is a separate exception; jobs that
execute candidate code retain read-only tokens. The title job checks out the
running workflow revision for PR events and the protected base for merge groups;
candidate code never receives this token. It writes only `PR title policy` on
the exact event head, leaving source-check contexts untouched.

Pending is published before setup. Validation or publication errors attempt a
failure status; once pending is accepted, rejected terminal writes leave it
pending. If both the initial pending and fallback writes are rejected, the
client cannot revoke an earlier remote success. The diagnostic job reports the
error; it does not claim that remote admission failed closed. An operator hold
is needed during such a complete publication outage.


## Source policy publication

The isolated [source-policy workflow](../../.github/workflows/source-verification-policy.yml)
also receives `statuses:write`. It checks out trusted policy, never candidate
code, and publishes only `Source verification policy` and
[`Landing proof`](testing.md#landing-without-the-merge-queue) from existing GitHub run
and job evidence. `PR: CI` calls it after core source checks and before optional
delivery work for source-changing PR events. On merge groups the
`Merge-queue regression` job shares its runner with the publisher. It has
`statuses:write`, checks out only the queue base and runs the same source
policy script on the exact queue head after checking the job results.
The actionlint gate pins the complete job, including its permissions and
checkout. Both publishers read the same completed source evidence. As with every merge-group job, including the title publisher,
the merge-group workflow definition is the queued candidate's own; only the
script comes from the base, and the main-branch lifecycle reconcile remains
the recovery publisher. Lifecycle reconciliation publishes pending when a
first attempt is requested and when a re-run attempt starts (`in_progress`
with `run_attempt` above 1, because GitHub sends no `requested` event for a
re-run), and publishes the verdict on completion. A first attempt's
`in_progress` event is skipped at job level, since `requested` already
published pending. A merge group's `requested` event is skipped too: the queue
already waits for a missing status, and that run would share the lock its
`Merge-queue regression` job publishes under. Metadata request and start events allocate no publisher,
while metadata completion can reconcile existing proof. The per-head
concurrency group sits on the publishing job, not the workflow, so a run whose
job is skipped never enters it: GitHub keeps one pending run per group, and a
skipped run waiting there would replace and cancel a pending one that would
have published.

When `STATION_PR_HEAVY_CHECKS=when-armed` defers PR platform work,
completions of the Windows and iOS workflows can also trigger reconciliation.
The publisher re-reads the trusted workflow IDs, exact owner, base ancestry
and current attempt jobs. Windows must succeed. A skipped iOS build needs a
successful classifier step confirming no native inputs. The automation
app's release branch and fork smoke keep their existing admission paths.
A pre-rollout success remains valid until the first new admission on the head.

The policy binds the exact head, repository and every current main-target PR
sharing that head. It checks recorded base ancestry and the current run attempt;
new main commits do not by themselves invalidate ancestral source evidence.
Missing or unfinished source proof remains pending. Failed, genuinely cancelled or
divergent source proof cannot borrow an older success. A cancelled metadata-only run is
ignored only with trusted metadata labels, an ancestor-bound referenced main workflow
revision whose immutable CI run-name policy agrees, a cancelled title job, and every
source producer skipped. A parent run cancelled after all required source producers
succeeded can retain that completed proof; cancellation of a required producer remains
non-passing. Reconciliation launches no candidate tests. Keep the legacy required
`fast-checks` context until real publisher statuses are verified, then follow
[the activation procedure](releasing.md#qualification-cadence-and-evidence-reuse).
This source status is not full release qualification.


## IPv6 zone parsing denial of service (2026-10)

The lock resolves `ip-address` 10.7.4 for both `express-rate-limit` and optional
`socks`, replacing 10.7.2 with the minimal patch from the reviewed dependency
candidate. [GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5)
affects versions through 10.7.3: `Address6` scans the zone regex `/%.*$/` before
its length check. Repeated `%` followed by a line terminator causes quadratic
synchronous rejection. The threat is an attacker controlling a string passed to
that parser and blocking its caller's event loop. The official fix finds the
zone delimiter by index; it preserves accepted address/zone behavior without
adding network permissions or changing trust decisions.

A bounded Node 24.22.1 library probe reproduced rejection of 40,000 `%`
characters plus newline in about 958 ms on 10.7.2. Installed 10.7.4 rejected four
one-million-character variants (LF, CR, U+2028, U+2029) in about 7 ms total under
a two-second child-process deadline. IPv4, IPv6, scoped IPv6, mapped IPv4 and
malformed-address controls passed. The installed `express-rate-limit` consumer
resolved 10.7.4 and retained its IPv4/mapped/IPv6-subnet behavior; its `net.isIPv6`
prefilter does not pass this malformed payload to `Address6`. These are bounded
library/consumer observations, not a reproduced unauthenticated Station endpoint
exploit or a performance promise for all hosts.

The frozen managed install, dependency identity/lock checks and advisory policy
passed with the Ciao lifecycle patch unchanged. No advisory exception or baseline
was added. The exported deprecated `RE_ZONE_STRING` constant remains upstream;
this upgrade does not protect code that imports and invokes that regex directly.

## Withdrawn braces advisory (2026-10-23)

GitHub withdrew [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
on 2026-10-23. The registry audit no longer reports it, so the exact temporary
exception was removed; keeping it made the policy reject an unused exception.
This is advisory metadata maintenance, not a claim that Station proved every
brace-expansion input safe. The prior threat model was untrusted deeply nested
patterns exhausting the Node stack; the dependency graph and runtime controls
are unchanged. Historical acceptance and investigation remain in
[#3150](https://github.com/kontourai/station/issues/3150).

## 2026-11 advisory floor

The scheduled scan had failed since 2026-10-23. These upgrades clear its
findings that have a compatible release; none adds or renews an exception.

| Package | Advisory | From → to | How | Path |
| --- | --- | --- | --- | --- |
| `node-forge` | Seven high Forge advisories plus moderate/low production findings | 1.4.0 → 1.4.3 | Override floor, managed patch removed | SAP connectivity → `jks-js` |
| `follow-redirects` | [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p) (high) | 1.16.1 → 1.16.2 | `axios>follow-redirects` pin | SAP Cloud SDK → Axios |
| `qs` | [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) | 6.16.0 → 6.16.1 | Override floor `^6.16.1` | Both body-parser lines |
| `@hono/node-server` | [GHSA-rmxm-3fg6-px4f](https://github.com/advisories/GHSA-rmxm-3fg6-px4f), [GHSA-jpvv-r467-5p4w](https://github.com/advisories/GHSA-jpvv-r467-5p4w) | 1.19.15 → 2.1.11 | `@voltagent/server-hono` child override | VoltAgent Hono provider |
| `glob` / `minimatch` | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | 13.0.6 / 10.2.5 → 14.0.4 / 11.0.6 | `cacache@21` floor 21.0.2; `cacache@20>glob` override | Sigstore signing → `make-fetch-happen` |

The follow-redirects threat is a caller-declared credential header reaching a
cross-origin redirect target when `sensitiveHeaders` is an array from another
JavaScript realm. A loopback probe forwarded the header on 1.16.1 and stripped it
on the installed 1.16.2, keeping an unrelated header.

The backslash-path advisory (GHSA-jpvv) is fixed on the 1.x line in 1.19.18,
but the `serveStatic` double-decoding advisory (GHSA-rmxm) has no 1.x fix, so
the 1.x line cannot clear both. VoltAgent's Hono package declares `^1.14.0`
but uses only `serve()`; Station's own provider binds with the root 2.x copy.
Version 2 drops Node 18 and the Vercel adapter, neither of which applies, so the
nested copy now resolves to the same 2.1.11 that Station already loads. A probe
through VoltAgent's resolution context served a Hono app on 2.1.11 (first
qualified on 2.1.7). The child override follows the root pin, so one copy is
installed. #6654 later removed `@voltagent/server-hono`, and this override with
it.

Glob 14 replaces regular expressions with a non-recursive matcher. Cacache
21.0.2 adopted glob 14 with library code identical to 21.0.1, so the Sigstore 5
copy moves to that patch release. Cacache 20 has no glob 14 release, but
20.0.4's glob calls match 21.0.2's, so its own override takes the release
upstream already ships. Put, verify and `rm.all` probes behaved the same on
glob 14 and on the untouched optional cacache 19 copy. Development-only glob 10
and minimatch 9 copies are unchanged.

Two groups of findings remained at the November review:

- `zod` 3.25.76, [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
  (high), is patched only in 4.6.6. GitLab's AI provider 3.6.1, VoltAgent's A2A
  server 2.0.3 and VoltAgent's v3 JSON Schema converter declare Zod 3, and
  VoltAgent core still requires the GitLab provider's 3.x line. A Zod 3 to 4
  override changes those consumers' runtime contract
  ([#4210](https://github.com/kontourai/station/issues/4210)).
- The three VoltAgent residuals above expired on 2026-11-07. VoltAgent core
  2.11.1 keeps uuid `^9.0.1` and the 0.203 and 0.204 OpenTelemetry exporters,
  which pin core 2.0.1 and 2.1.0
  ([#3510](https://github.com/kontourai/station/issues/3510)).

The November approval expired on December 13. The [VoltAgent dependency
controls](#voltagent-dependency-controls) now address the moderate findings.
The [Zod 3 removal](#zod-3-removal) addresses the high finding.
