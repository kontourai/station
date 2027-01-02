# Plugins and extensions

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [RegistrySourceManager](#registrysourcemanager) | Persist connected catalogs and bind discovery, inspection and acquisition to the exact current source. | `src-server/providers/registries/registry-source-manager.ts` |
| [AgentPluginLoader](#agentpluginloader) | Consume one installed Agent Plugins package without copying portable components or widening failure boundaries. | `src-server/services/plugins/agent-plugin-loader.ts` |
| [PackageMcpAdmissionJournal](#packagemcpadmissionjournal) | Retain package-incarnation admission evidence without inventing destructive retirement authority. | `src-server/services/plugins/package-mcp-admission.ts` |
| [InstalledPluginInventory](#installedplugininventory) | Keep valid and rejected installed plugin directories visible from one filesystem-backed inventory. | `src-server/services/plugins/installed-plugin-inventory.ts` |
| [LocalSkillMutationAuthority and SetupImportEffectJournal](#localskillmutationauthority-and-setupimporteffectjournal) | Serialize every local Skill mutation and retain each reviewed import effect through recovery. | `src-server/services/agents/skill-local-mutation.ts`, `src-server/services/setup/existing-agent-setup-import.ts` |
| [PluginCompositionModule](#plugincompositionmodule) | Stage and atomically activate scoped, reversible plugin capability graphs. | `src-server/services/plugins/plugin-composition.ts` |
| [PluginGrantReconciliation](#plugingrantreconciliation) | Converge runtime capability generations after a durable plugin grant change. | `src-server/services/plugins/plugin-grant-reconciliation.ts` |
| [PluginCommandEffects](#plugincommandeffects) | Admit plugin palette effects for browser documents, one per request, and report withdrawals honestly until each captured effect settles. | `src-server/services/plugins/plugin-command-effects.ts` |
| [RegistrySupplyChainPolicy](#registrysupplychainpolicy) | Verify registry package signatures and prepare exact pins and rollback sources. | `src-server/services/plugins/registry-supply-chain.ts` |

## Follow an extension through Station

Which owner handles a package from the first read to its removal. The
[glossary](../../glossary.md#extension-packages-and-catalogues) defines the words.

| Step | Current owner and boundary |
| --- | --- |
| Read the package | [Manifest loader](../../../src-server/services/plugins/plugin-manifest-loader.ts) recognizes legacy and Agent Plugins formats. Portable [component loading](../../../src-server/services/plugins/agent-plugin-loader.ts) isolates Skill/MCP component failures. |
| Review and install | [Install consent](../../../src-server/services/plugins/plugin-install-consent.ts) and [installation service](../../../src-server/services/plugins/plugin-installation-service.ts) bind reviewed bytes, permissions and dependencies. Installed, consented to and runtime-ready are separate states. |
| Select executable bytes | [Runtime artifact capture](../../../src-server/services/plugins/plugin-runtime-artifact.ts) requires a ready selected generation and current digest. [Catalog discovery](../../../src-server/services/plugins/plugin-catalog-installation.ts) may show an inert pending declaration. |
| Load a provider or server module | The [provider loader](../../../src-server/providers/plugin-provider-loader.ts) and existing server-module owner enforce their grants and generation fences. Trusted server JavaScript runs in process; this is not an OS sandbox. |
| Change permission or retire | [Grant reconciliation](../../../src-server/services/plugins/plugin-grant-reconciliation.ts) coordinates module, subscription, provider and connection cleanup. A `winding-down` response means work is still owned, not complete. |
| Render an MCP App | [MCPToolUIFrame](../../../src-ui/src/components/mcp-ui/MCPToolUIFrame.tsx) uses a distinct-origin proxy for interactive Apps and mediates their bridge calls. The inner App stays sandboxed without same-origin authority. |

[PackageMcpAdmissionJournal](#packagemcpadmissionjournal) follows installation
custody in detail. [PluginCompositionModule](#plugincompositionmodule) is a
separate mechanism that only tests call today; it is not the production plugin
registration or host-action path.

- A plugin can contribute portable Skills/MCP and Station declarations for providers, panes, Agents, settings and knowledge namespaces. Knowledge namespaces configure the existing RAG path; they do not register a `KnowledgeStoreAdapter`. Plugin-contributed record stores remain a [proposal](../../design/plugin-knowledge-store-contributions.md).
- Registry discovery, validated installation, consent, ready artifact selection and runtime activation are separate observations. A visible pending Pane is not permission to fetch its bundle or invoke its server module. Installing or disabling a package does not by itself prove that earlier external effects have ended.
- station-control exposes platform operations through their existing authorization and execution owners. Whether an operation creates a receipt comes from that owner; the presence of a callable tool is not receipt evidence.
- MCP App resource and tool requests go through the host's current occurrence and request authority. Read-only policy blocks ordinary tool calls, `require` leaves the decision to the server, and the ordinary prompt policy asks locally. Exact owner-bound read continuations such as Basis have a separate narrow protocol; a frame cannot use that as general tool-call authority.
- Portable package Skills and MCP definitions remain package-owned rather than copied into ordinary editable Skill or integration records. Local Skill mutation and setup import use their own directory locks and durable item receipts; editing those records is not permission to rewrite installed package content.

**Provider seams.** Use a documented plugin provider seam (for example Model, notification,
embedding, or vector database) when possible. `ISchedulerProvider` is a
server-internal composition interface today, not a plugin registration seam;
scheduled work is created and managed through the authenticated scheduler
HTTP/SDK projection.

Read [plugin authoring](../../guides/plugins.md) for supported contributions.
Trace a package through the [manifest reader](../../../src-server/services/plugins/plugin-manifest-loader.ts),
[portable component loader](../../../src-server/services/plugins/agent-plugin-loader.ts),
[install consent](../../../src-server/services/plugins/plugin-install-consent.ts),
and [provider loader](../../../src-server/providers/plugin-provider-loader.ts).
Installing bytes, granting permission, and publishing a provider are different
operations. Their failure and revocation paths must be reviewed together.

## RegistrySourceManager

When Station uses its bundled catalog, [registration](../../../src-server/providers/registries/register-manifest-registry.ts)
also exposes the release's optional [Kontour AI snapshot](../../../examples/registry/kontour.json)
as a separate, configurable plugin provider. It has its own source identity,
managed-policy checks and enablement. The starter catalog retains the Agent
and integration registrations. No external plugin code is loaded by listing the
snapshot. The [source schema](../../../src-server/providers/registries/registry-source-configuration.ts)
also bounds optional publisher artwork and plain-text walkthroughs on live
and cached listings. The [manifest provider](../../../src-server/providers/registries/json-manifest-registry.ts)
passes validated tags to [Discover](../../../src-ui/src/views/apps/DiscoverView.tsx),
which offers examples separately when other apps are available. Source and
package IDs play no part in this filter. Only package evidence supplies app facts and permission
decisions. See [distribution and installation](../../guides/plugins.md#kontour-ai).

[The source manager](../../../src-server/providers/registries/registry-source-manager.ts)
composes the existing visible Skill/plugin providers with sources a person
adds by location and optional ref. [Detection](../../../src-server/providers/registries/registry-source-detection.ts)
reads each source within fixed bounds, refusing rather than truncating past
them, and [reads a folder source only inside itself](../../../src-server/providers/registries/confined-local-read.ts),
following no link below the source root. Root indexes (a Station manifest, a Claude Code marketplace) decide the
kinds they declare, a structural scan finds the rest, and one source can supply
skills, plugins and agents through one catalog entry per kind
([decision](../../decisions/registry-sources-detected-by-structure.md)). It
persists source configuration, detections and last successful bounded snapshots
under the Station home. [The configuration reader](../../../src-server/providers/registries/registry-source-configuration.ts)
refuses corrupt/unsupported or nonregular files and bounds the file to 8 MiB
and retained snapshots to 32. [Installed-state projection](../../../src-server/providers/registries/registry-catalog-installed-state.ts)
uses the current local inventory and source ownership aliases for live and
offline plugin rows. Manifest providers supply one fresh coherent observation
for rows, source locations and untrusted publisher claims. Each local plugin
row also carries [what the app is](../../../src-server/providers/registries/registry-app-facts.ts),
read from its package's manifest and layouts within fixed bounds and cached
until those files change; a remote package is not fetched to list it. A snapshot is discovery evidence; source removal/disable and
plugin generation replacement/revocation are checked again before publication
and use. A revoked provider cannot publish its in-flight result or fall back to
its previously cached rows. Plugin-owned Skill catalogs also use the route's
existing caller visibility projection, before inspection/acquisition reads.
Installed-name/conflict projection also withholds provided plugin Skills from
callers who cannot see the owning legacy or portable Agent Plugin.

[Registry routes](../../../src-server/routes/plugins/registry.ts) expose source
management and source-qualified catalog tuples. The marketplace retains an
inspected selection through filtering/refresh, preserves equal names, names
partial/stale sources and returns installed content to the existing Library.
[SkillService](../../../src-server/services/agents/skill-service.ts) sends exactly
one selected provider through the existing staging/publication owner, records
its reviewed source/catalog revision and observed package digest, and stages
updates before replacing the installed tree. Plugin acquisition retains the
ordinary preview/consent/installer, raw publisher-signed item ID, source key and
applied trust policy; host source IDs cannot authenticate a publisher.

The public shapes and provider interfaces are in
[`catalog`](../../../packages/contracts/src/catalog.ts). SDK source actions
invalidate the existing Registry query family. Route tests exercise source
collision, unavailable sources, revision changes, retained installed packages,
signed acquisition, caller projection and provider revocation; UI tests cover
source actions and retained selection. These are local behavioral evidence,
not hosted marketplace, native device, release or arbitrary private-source
qualification. A readable source in no recognized format is added as
`nothing-recognized` and supplies no catalog; credential-bearing URLs are refused.

## Registry trust policy decisions

[Registry trust policy](../../../src-server/services/plugins/registry-trust-policy.ts) owns
bounded policy identity and EventStore compare-and-set decision publication.
`registryTrust` in AppConfig is only candidate configuration; the existing applied
startup/reload owner publishes its epoch after successful configuration construction and
rechecks the candidate under the existing mutation authority. Observations use
`observeAppConfigFile` without initialization or migration. The journal stores SPKI
fingerprints, not PEM keys. The applied decision, acquisition receipt, and local
admission fences are described in [Applied registry trust
policy](../../design/registry-trust-policy.md).

## AgentPluginLoader

[AgentPluginLoader](../../../src-server/services/plugins/agent-plugin-loader.ts) reads
portable package components in place. It is distinct from installation, permission
grants and provider/server-module activation.

**Intent and Interface.** `AgentPluginLoader` selects only locally vendored Agent
Plugins 1.0 schemas, reports component failures, and projects read-only Skill sources
and live ToolDefs from installed package bytes. Manifest-only parsing is shared with
public author builds through `packages/shared/src/agent-plugin-manifest.ts`; it has no
home/data provisioning side effects. Its generated standalone validators retain vendored
schema hashes and are checked by `scripts/agent-plugin-validators-gate.mjs`. Runtime
component discovery remains with this loader. `ConfigLoader` accepts that projection
through its read-only integration-source Interface; Station-owned files retain collision
precedence. Package ToolDefs remain definition-read-only: probes may return ephemeral
health, while mutations refuse until an owner-bound overlay exists, so no Station
integration snapshot can mask an updated or uninstalled package.

**Contract.** Fatal manifest failures discover nothing. Retired Station root fields
`layout`/`layouts` are fatal; other unknown root fields and a non-object `extensions`
value are reported and ignored. Only `io.kontourai.station` is validated. An
object-valued `extensions` map still requires every namespace member to be an object,
without inspecting unknown namespace contents. Vendored schemas resolve from the source
or bundled module asset tree and immutable compiled validators are shared across reads.
Skill, MCP-document, MCP-entry, and unsupported-transport failures remain isolated at
their specified boundary. Every recognized package root is excluded from legacy
recursive Skill discovery, even when the package fails fatally or none of its portable
Skills validate. A package declaring a Station `review` also stays out of
canonical Agent Skill discovery. The loader retains the declaration's presence
even if validation disables the extension, so an unsupported version cannot
expose the bundled Skills to Agents. Unreadable Skill enumeration is isolated
to that component. Recognized
packages never enter the legacy `prompts` or copied-`integrations` contribution paths,
and the shared hidden-content manifest scan runs before format dispatch. Stdio path and
environment projection owns containment, default cwd, single-pass placeholders, and
persistent plugin data. Streamable HTTP owns URL and literal-header validation and
refuses redirects so package headers cannot cross origins. No portable component is
copied into a Station integration or Skill directory.

**Seam, Implementation, callers, and tests.** Runtime bootstrap composes the loader into
`SkillService` and `ConfigLoader`; the shared MCP transport consumes the projected cwd
and headers.
The Skill routes also expose an inert installed experience inventory. The loader
uses the existing content lease, yielding digest reads and admission journal to
bind validated definitions to an exact package incarnation/materialization;
SkillService applies the current discovered Skill precedence. Neither that
snapshot nor author capability requirements authorize execution. The controlled
route proof is `src-server/routes/agents/__tests__/skill-experiences.routes.test.ts`.
Directory/git install validates a recognized package's manifest through the
shared manifest parser this loader also uses; it does not run the loader's
Skill and MCP component checks. The legacy parser remains an explicit #346
fallback. Behavioral and
real-child-process evidence lives in `agent-plugin-loader.test.ts`,
`plugin-install-transaction.test.ts`, and `mcp-v2.test.ts`. **Do not reintroduce:**
recursive Agent Plugin Skill discovery, copied MCP snapshots, schema fetching,
whole-plugin failure for an invalid Skill/server, or placeholder expansion in
commands/URLs/headers.

## PackageMcpAdmissionJournal

[The admission journal](../../../src-server/services/plugins/package-mcp-admission.ts)
remembers selected package generations and whether an MCP effect may have started. Its
records constrain later admission; they are not proof that a process tree or remote
effect has stopped.

**Intent and Interface.** EventStore composes one journal on its existing SQLite handle.
Host installation observations mint exact incarnation identities; `reserve` retains a
pre-effect claim, `enterEffectBoundary` is one-way, and `requestRetirement` fences new
admission for that package. The returned claim alone may release a proved never-started
reservation. SDK settlement retains possible effects, and foreign, crashed or PID-reused
owners are never pruned.

**One exception: the fence of a removal or replacement whose process has ended.**
`requestRetirement` may take that fence over, so a person can finish removing the
plugin or install it again; otherwise a Station that died partway would leave it stuck
for good. [The proof](../../../src-server/services/plugins/plugin-retirement-owner.ts)
needs two things: the mark was written on this computer, and no process here has the
recorded id with its start time. The writing computer is recorded beside each fence
(`package_plugin_change_hosts`, a hash of the machine's own id, on Linux with its process
namespace). A mark from another computer, from another container that may still run, or
from a Station that did not record this yet proves nothing. Known limit: computers
cloned from one image can share that id, so two of them on one data folder are not told
apart. The fence then stays until the
operator confirms that no other Station is using the home. That confirmation names
the exact fence, follows the lifecycle check above like every other write, is refused
while a process that may own the fence is running, and lasts only as long as the Station process it was given to. A change still
running in another live process is never taken over. Taking the fence over
does not open admission: the plugin's code stays off until the removal or reinstall
succeeds, and a failed attempt puts the old fence back. The exception covers the fence
only. Claims and possible effects stay on record, because the end of the process that
started them does not prove that they stopped. A removal or an install first gives a
selected plugin whose files are gone an empty place again (`restoreMissingPluginPlace`),
so the same two ways out work when someone deleted them.

**A plugin in the old format is one folder, so only whole folders move.**
[`plugin-folder-change.ts`](../../../src-server/services/plugins/plugin-folder-change.ts) gives
each change, a Git or catalog update too, a folder `plugins/.replaced/<plugin>~<date>~<number>/`.
The names in it say how far the change got; there is no other record. `before` goes back by
itself, `aside` means that the next version is complete in its place, `deleting` that the plugin
counts as removed. The plugin's Agents and integrations are written or removed only after that
point, from the folder in place, by the same functions as in an ordinary change. So
`settleUnfinishedPluginChanges`, at the start of Station and on Reload plugins, takes a change
back or finishes it, under the publication lock. An `aside` ends in `plugins/.kept/<plugin>/`,
which the operator deletes with `DELETE /api/plugins/:name/files-put-aside`. The next one
replaces it if its files still have the digest they had when Station installed them.
`plugin-folder-change.test.ts` ends Station after each whole move and looks at what the person
has then.

**Contract.** The active journal bounds generations and claims; settled effects and
retired empty generations move into separate SQLite history tables. That compaction is
not a bounded total-history or safe-deletion guarantee. Corrupt or oversized metadata
and uncertain commit acknowledgement fail closed. No filesystem path, integration
definition or secret is duplicated. `inspectMutationImpact` reports positive recorded
history or unclassified/unavailable, never a negative safety proof. Every inspection
says `mutationAllowed: false`: compatibility and native/descendant/remote terminal
proofs are absent. No destructive permit API exists. This is shared control-plane
evidence, not a supervisor or sandbox.

**Seam and tests.** EventStore owns schema/open/transaction lifetime and exposes the
memoized journal before later runtime service composition. `PluginInstallationService`
composes asynchronous installation-state and materialization backends; the local
implementation reuses this journal. Portable loader definitions carry captured admission
into existing MCP custody, and portable install/remove routes publish or withdraw
generation selection while retaining old code and the independent data scope.
`package-mcp-admission.test.ts` covers concurrent reservation/fencing and owner
crash with two real EventStore processes, and exact no-effect release,
same-content incarnation ABA, commit uncertainty and fixed-capacity refusal
against one real store. `plugin-interrupted-change.test.ts` kills a real installer
partway through a removal and an update, then finishes or reinstalls it;
`plugin-interrupted-change.routes.test.ts` holds the table of every way out against every
state, through the routes the app's page calls. See [MCP UI
host](../../design/mcp-ui-host.md#shared-package-admission-evidence-control-plane-prerequisite).
**Do not reintroduce:** new database opens, bare SDK-close drain receipts,
dead-parent/TTL release of a claim, declaration absence as historical proof, or a mutable caller
flag that upgrades this evidence into package deletion authority.

Public executable readers use `capturePluginRuntimeArtifact()` in
`src-server/services/plugins/plugin-runtime-artifact.ts`: the local installation adapter
supplies the selected physical root and admission state, and the reader checks its fresh
content digest. Pending activation cannot supply manifests, bundles, or server imports.
Public routes retain the captured artifact through module acquisition and recheck
currentness and grants before plugin callbacks; bundle delivery checks currentness again
after the asynchronous read. The runtime helper has no activation bypass and no
independent persisted state. `plugin-runtime-readiness.test.ts` exercises the real
journal and HTTP routes across pending/ready selection, content mutation, and stale
caller declarations. Operational subscription discovery unions journal-selected
identities with legacy inventory, binds each observer to the captured generation and
digest, and rechecks before dispatch. Reviewed-source resolution carries the same
capture through owner module reads and the final contribution publication. Neither
background reader accepts the installer's private pending-activation composition
capability. Ordinary provider boot also passes ready captured manifests to the existing
provider resolver, carries the physical artifact into preparation, and checks
grants/currentness before construction and at registry publication. An object exported
before a failed post-import check is disposed through the existing provider owner; a
refused factory is not run. Registry entries retain a separate ordinary readiness guard
and explicit activation-view predicate. Ordinary getters hide pending entries; a view
expires with its issuing activation owner. Returned methods recheck that same authority,
including previously captured method references. The existing retirement owner can still
call cleanup methods after revocation. A failed replacement keeps registry ownership
unchanged but does not leave changed source bytes callable through an older handle.

Inert installation discovery is separate from invocation capture:
`plugin-catalog-installation.ts` may project a validated pending declaration with typed
readiness, while executable readers still require ready admission. Plugin inventory
finishes awaited Git metadata reads before its synchronous current-selection projection.
Distribution catalogs discover journal-selected identities without aliases and preserve
disabled pending Panes with an explicit availability reason. The UI does not fetch
pending bundles, and recovery uses the SDK's fresh-preview consent flow. Post-ready
events refresh Project Pane and host-action queries as well as plugin inventory; they do
not authorize retries.

**Required slots.**

The [required-slot contract](../../../packages/contracts/src/required-slots.ts)
owns the single override → default → default-failed decision. The
[installation adapter](../../../src-server/services/plugins/required-slot-service.ts)
reads the existing Home-role grant against live installation state for each
`GET /api/plugins/home-role`; the visibility projection also covers its slot
metadata. No second persisted selection or cross-request resolution cache is
created. The [UI host](../../../src-ui/src/workspace-panes/RequiredSlotHost.tsx)
serves Home and the shared Inbox/Chat pane. Default render errors reach the
pane recovery frame; selection refusal and repeated default boundary catches have
non-authoritative renderer diagnostics. The [shell boot boundary](../../../src-ui/src/app-shell/ShellBootBoundary.tsx)
checks the built-in modules and observes the authenticated server boot option
before opening [registry admission](../../../src-ui/src/core/PluginRegistry.ts).
A recovery document mounts the operator's installed-plugin view without
mounting plugin hosts. The [recovery routes](../../../src-server/routes/plugins/plugin-safe-mode-routes.ts)
reuse the instance operator check for mutations. Browser disablement survives
process restart and is observed by the inventory and asset routes. Default mutation protection is
shared by the installer, lifecycle/configuration routes and distribution
lifecycle service. See [the guide](../../guides/plugins.md#required-home-and-inboxchat-slots)
for consent and extraction limits and the route/component evidence owners.

## Station plugin lifecycle authority

[The lifecycle check](../../../src-server/routes/plugins/plugin-operator-authority.ts)
is the one rule for every verb that changes Station plugin code or its
configuration. Only the operator may do so, never an agent. On a personal
Station, an operator's paired device needs both `orchestration:operate` and
`terminal:operate` to act as the owner. The check uses
`isOperatorInPersonNotAgent` and reads only the principal
the auth boundary bound to the request.

**Intent and Interface.** `stationPluginOperatorOnly(what)` is route middleware;
`refuseUnlessStationPluginOperator(c, what)` is its inline form for routes that
decide on the target first (registry removal through an agent id);
`isStationPluginOperator(request)` answers `canManage` on
`GET /api/plugins/safe-mode` and the proposal route's host-folder rule.

**Contract.** Install (direct, registry, and the registry's raw tree copy of
a catalog package), recovery and its preview, preview, update (direct,
managed and registry), removal (including plugin-provided registry layouts and
agent ids), settings, overrides, permission grants and withdrawals, and Turn
off and Turn on refuse any other caller before reading the plugin, so installed,
hidden and absent plugins answer alike. A person gets
`plugin-operator-required`; Station's agent tools, internal token and delegated
Stations get `person-approval-required`. Bundle delivery projects through the
caller's visibility in `plugin-public-routes.ts`. Turning a plugin off or on
emits `plugins:browser-admission-changed` with its name. In the browser,
[withdrawal tracking](../../../src-ui/src/core/pluginTurnOff.ts), loaded only
once a Station lists a plugin, treats a plugin whose code may have run in the
window and that a successfully read listing no longer admits (turned off,
removed, hidden or not ready, but not a row still activating or unreadable)
as withdrawn. Whenever the general stream reopens, it re-reads the list and
rebuilds the registry if a plugin's admission, version or permissions changed.
Every successful install, recovery or direct update records its installer and
scope in [the attribution record](../../../src-server/services/plugins/plugin-install-attribution.ts),
display and audit data only; removal clears it. The scope is always `station`
until user and project plugins exist.

Every read addressed by plugin name (settings, changelog, providers,
overrides, permissions, the `fetch` stub, the plugin server mount, and Kits in
a plugin's folder) answers a hidden plugin exactly as an absent one through
the caller's projection. Retained generations, trusted-permission approvals and
layout-catalog and Kit writes are operator-only. `POST /validate` reads a host
folder only for the operator or `coding:exec` and names installed conflicts
only to the operator; `validate_plugin` sends uploaded `plugin.json` text. A
background rollout update keeps the original installer or records
`service:plugin-rollouts`.

**Seam, Implementation, callers, and tests.** The install, lifecycle, config,
public, rollout, safe-mode, host-approval, validate and registry routes call
it. The composition test
`plugin-operator-lifecycle.routes.test.ts` drives every write through the real
auth boundary for the operator, the operator's device, another person's device,
a delegation, the internal token and an agent-tool request. **Do not
reintroduce:** a person-only check for these verbs, a lookup before the refusal,
or the internal token treated as the operator.

## InstalledPluginInventory

[The inventory scanner](../../../src-server/services/plugins/installed-plugin-inventory.ts)
keeps broken installations visible so a user can repair them. It does not make a
directory name into a validated plugin identity.

**Intent and Interface.** `scanInstalledPluginInventory()` freshly scans installed
directories and local managed aliases in deterministic order. A readable valid manifest
returns its parsed manifest; a missing, unreadable, unsafe, malformed, or invalid
manifest returns a rejected entry naming only the directory plus a bounded path-free
reason and recovery instruction. Rejections are not persisted in a second registry.

**Contract.** The scanner reuses the canonical manifest loader, including its Agent
Plugins dispatch when that loader is present. Hidden staging directories remain absent.
Malformed JSON never echoes source bytes, and filesystem diagnostics never reach the
collection response. Missing-manifest and manifest-read/validation rejections emit a
structured warning through the supplied logger. A failure resolving a managed alias
currently returns a rejected row without that warning; collection visibility and logging
are separate. Provider resolution and Registry installed-state consume only valid scan
entries, while `GET /api/plugins` projects both valid and rejected entries. A rejected
directory does not establish a plugin's identity, version, permissions or settings.
Apps › Library gives it a distinct selection identity. Once the inventory loads,
a link without a matching row leaves the list available. The operator can select
the rejected row to read the reason and repair instructions. If another Station
might still be changing the plugin, the operator must confirm that it has stopped
before taking further action. Otherwise the row offers removal and, when allowed,
reinstallation. Reload plugins is available unless the plugin's files are gone.

**Seam, Implementation, callers, and tests.** The canonical collection route, provider
resolver, and JSON manifest registry share this scanner; the SDK validates the
rejected-row union and Apps › Library renders it. Unit tests cover
classification, secret/path suppression, fresh repair recovery, logger routing, SDK
validation, view-model reload ordering, and visible detail controls.
`tests/plugin-rejection-visibility.spec.ts` is the managed-browser repair/reload
acceptance route; unit tests do not establish that browser journey. **Do not
reintroduce:** catch-and-continue inventory loss, `console.debug` rejection reporting, a
persisted rejection cache, a fake version, valid-plugin controls on a rejected row, raw
JSON parse snippets, filesystem paths, or treating a directory name as validated plugin
identity.

## LocalSkillMutationAuthority and SetupImportEffectJournal

[Local Skill mutation](../../../src-server/services/agents/skill-local-mutation.ts)
serializes writers to the same discovered directory. [Setup
import](../../../src-server/services/setup/existing-agent-setup-import.ts) records each
intended effect and its recovery outcome instead of treating a whole import as an
all-or-nothing success.

**Intent and Interface.** `SkillService` owns one cross-process capability for every
local Skill create, update, rename, remove, revision read, create-if-absent, and
compare-delete. `ExistingAgentSetupImportModule` persists one bounded effect record for
every reviewed import item before it may publish a Skill, then exposes that journal as
the sole itemized receipt projection: relative source ID, reviewed target,
state/outcome, stable reason/repair codes, known canonical target revision, and
retryable rollback state—never source bytes or filesystem identities.
Its source check applies the preview's own location checks, so a symlinked
Codex home or prompts folder is reported unavailable rather than offered. A
prompts folder past the 128-entry enumeration limit is refused as
`TOO_MANY_FILES`, and a file name holding a control or direction-changing
character is excluded as `unsafe-name`. A target that names an existing Skill in
any letter case or Unicode composition is refused on every host, since a Mac's
file system treats it as the same folder.

**Contract.** Capabilities are keyed by the discovered local Skill directory and
acquired in deterministic order for a rename, so ordinary, conditional, and registry
callers cannot bypass each other or deadlock. Registry providers write only to an
exclusive sibling stage; its bounded safe tree is validated and conditionally published
without replacing a target that another capability holder created. Create-if-absent and
compare-delete read their condition under that same capability. The canonical revision
is versioned and domain-separated, framing each sorted entry's type, UTF-8 relative
path, and content lengths/bytes; directory entries commit tree shape, and unsafe,
linked, oversized, or overly deep trees refuse revision. A two-file local publication
either completes or compensates its just-created package; a compensation failure is
indeterminate, never a false success. `expectedLocalSkillRevision()` is the pure
companion for recovery only when it has the exact canonical publication entries,
including directories; ordinary recovery reads the owned filesystem revision. A
target-review Interface issues an expiring witness for the exhaustive final target set
(including renames), binding each target's exact absence or revision before Apply;
changing choices resets it. Each reviewed item records source digest, adapter version,
intended target, and `pending` before moving through `applying`, `applied`, `skipped`,
`failed`, `compensating`, `compensated`, or `indeterminate`; pending recovery is failed
with `re-preview`, and applying is attributed only when the precomputed exact canonical
revision matches. Receipt reads and apply restart reconciliation inspect the canonical
Skill revision: incomplete publication is failed, a created package becomes applied with
its exact revision, and incomplete compensation is retained as an explicit indeterminate
item. Bounded receipt retention remains 64 entries/30 days. Workspace Skill lock paths
now follow the discovered Project directory; mixed old/new processes using the earlier
machine-root lock name do not share exclusion for those packages. This is a
same-protocol coordination guarantee, not an upgrade-wide filesystem lock.

**Seam, Implementation, callers, and tests.** `skill-local-mutation.ts` is the one local
writer/revision capability; `SkillService`, registry installation, and the setup-import
module compose it with their owned helpers and the guarded receipt-store Adapter.
Routes, React-free SDK transport, React query Adapter, CLI JSON, and the Skills page's
Codex import dialog pass that canonical receipt through without client reconstruction. Focused evidence is
`src-server/services/agents/__tests__/skill-revision.test.ts`,
`src-server/services/agents/__tests__/skill-service-install.test.ts`,
`src-server/services/agents/__tests__/skill-service.test.ts`,
`src-server/services/setup/__tests__/existing-agent-setup-import.test.ts`,
`src-server/routes/__tests__/setup-imports.routes.test.ts`, and
`src-ui/src/components/setup/__tests__/CodexPromptImportDialog.test.tsx`. **Do not
reintroduce:** a setup-only lock, a conditional check outside the local capability,
direct import target writes, pre-effect consumption without a durable item record, a
terminal aggregate that hides an unresolved item, browser-invented receipt rows, or a
retry that assumes an `applying` effect did not publish.

## PluginCompositionModule

[PluginCompositionModule](../../../src-server/services/plugins/plugin-composition.ts) is a
retained server-side composition mechanism, with fixture callers and no production
profile loader or activation route. Its guarantees describe the injected authorities
below, not the current global plugin provider registry.

**Intent and Interface.** The module from `createPluginCompositionModule()` accepts one
named Project- or Agent-scoped profile through `apply(profile)` and publishes a
generation only after every selected
contribution has been authorized and staged. Contribution-instance identity binds
profile, scope, plugin, contribution, and local instance while configuration has a
separate content digest, so reconfiguration preserves identity without sharing state
across scopes. `inspect(scope)` projects active, pending, failed, and explicitly
shadowed contributions without exposing staged handles or disposer authority.

**Contract.** Each capability has one selected provider; multiple implementations
require an explicit selection and remain visible as shadowed. Exact-version dependency
edges are resolved inside one profile scope, topologically staged, and rejected before
activation for cycles, incompatible versions, duplicate local instances or plugin
contribution identities, invalid selections, or cross-scope references.
`station.identity`, `station.authorization`, `station.evidence-admission`,
`station.receipts`, and `station.event-store` are fixed host authorities and cannot be
provided by a profile. One whole-plan authorization lease binds every selected
declaration to its exact plugin owner, installed generation, and host staging factory; a
missing, mismatched, malformed, or stale binding cannot stage or publish. Host
capability wrappers preserve their original receiver. The prior generation remains
active through staging. Every staged handle receives a unique host-owned occurrence
lease, and the Module fences all prior or rollback occurrences synchronously before any
disposer begins. A failed stage, malformed-but-disposable stage result, or changed plan
lease reverses acquired handles, while a successful stage publishes the next generation
synchronously before retiring the prior generation in deterministic reverse dependency
order. Shared handle or disposer identities cannot be claimed by a second scope, so
retiring one Project cannot cross-dispose another Project's occurrence. Every selected
contribution remains visible after whole-plan refusal or rollback. Disposal is
deadline-bounded; an unresolved disposer remains visible by exact generation and
instance, and that identity cannot be reused until settlement. Activation attempts
serialize per scope and release their chain on settlement. Retained scopes are bounded;
`retire(scope)` closes a scope, disposes its active generation, and releases its
retained state when no disposal fence remains.

**Seam, Implementation, callers, and tests.** This retained #1362 component is
server-internal and composes one whole-plan authorizer whose granted lease carries
host-owned installed-contribution factories; it adds no manifest field, persistence,
route, SDK, CLI, UI, provider registry, hook registry, or Session override. Those later
adapters must stage behind this generation boundary rather than registering directly.
Focused proof lives in
`src-server/services/plugins/__tests__/plugin-composition.test.ts`, covering scope and
occurrence isolation, owner-qualified bindings, exact authorization outcomes, stable
identities, dependency restoration, cycle/version/scope refusal, shadowing, fixed
authorities, atomic rollback, synchronous fences, reverse disposal, live fences,
shared-handle refusal, and concurrent activation ordering. **Do not reintroduce:**
mutable global registration, plugin-owned generation numbers, implementation-only
factory lookup, per-contribution authorization snapshots, implicit provider choice,
cross-scope lookup, replaceable trust authorities, disposal in dependency order, or
staging that mutates the active generation.

**Admission and retirement receipts.** A retained-scope capacity refusal returns a
transient inspection of the requested selected and shadowed contributions, with
`scope-capacity` on blocked selected rows, without retaining another scope or invoking
the authorizer. Retirement remains `pending` while lifecycle or disposal fences survive,
including failed disposers; only settled cleanup reports `retired`. Queue admission
bookkeeping settles before that completion receipt becomes observable, so freed capacity
can be reused immediately unless a queued successor already owns it.

**Authorization cleanup custody.** Every owned authorization release uses one memoized
actual operation, including published generations, missing bindings,
recognizable-invalid grants, late authorization, and rollback. A bounded wait does not
erase that obligation: `authorization-release-pending` or `authorization-release-failed`
remains inspectable, retains scope admission, and keeps retirement pending until actual
release succeeds. Published contributions remain available during this cleanup debt.
Rollback releases only after all owned disposers settle successfully; unleased denial
creates no release obligation. Public fence lists are snapshots, and simultaneous
release/disposer failures remain separately visible.

Empty profiles still pass through whole-plan authorization and can retire a prior
generation. With no selected contribution, retained authorization or release debt is
projected in `inspection.scopeLifecycle` with its exact scope generation, status, and
reason; contribution rows and `liveFences` remain contribution-only, never synthetic
placeholders. Late authorization hands that scope diagnostic to the actual release
owner, and it disappears only on proved settlement. Configuration validation checks
remaining structural key/node capacity before sorting object keys or collecting array
descriptors, including extra array properties; accessors, symbols, and non-data
structures remain refused.

**Captured authority, bounded configuration and disputed resources.** Construction
captures the exact data-method authorizer and original receiver, including prototype
methods, without executing accessor capabilities or unrelated getters; later
options/method replacement cannot change the trust authority. Configuration
canonicalization counts JSON-escaped UTF-8 bytes incrementally before sorting keys or
allocating a complete serialization, including punctuation, control escapes and lone
surrogates. Oversized configuration is not retained; bounded declaration metadata still
projects every selected contribution on refusal. Structural/malformed-profile refusal
remains separate. Intrinsic own-key enumeration and hostile synchronous Proxy traps are
not preemptible by these data bounds.

An exact handle already in host custody is borrowed, not a newly acquired resource: a
late borrowed return completes its staging obligation and releases only that plan's
lease after all earlier rollback settles. A distinct handle sharing an owned disposer is
different. Its real handle/capability, exact handle identity, and whole-plan
authorization remain retained with `staged-resource-conflict`; admission and retirement
stay pending. The active owner's occurrence is neither fenced nor disposed by that
conflict. A separate disputed-disposer reservation survives retirement of the original
active claim, so fresh handles cannot adopt that cleanup function while disputed
resources remain. Retirement of the original disposer owner does not silently authorize
cleanup or adoption of the disputed resource. This tracer has no separate recovery
authority for that case and must not manufacture cleanup success.

Late null/undefined/primitive returns settle the no-returned-handle obligation, just
like rejection, without releasing ahead of earlier rollback or actual lease cleanup.
Invalid object/function returns are not proof of absence: ordinary and late paths retain
the actual opaque value, its identity and lease with `staged-resource-ambiguous`,
without invoking unknown cleanup capabilities. Recognizable disposers still follow
normal rollback; disputed identities retain their separate fences. Retained ambiguous
resources remain bounded by the existing per-scope admission gate and cannot be silently
adopted by a later scope.

## PluginGrantReconciliation

[Grant reconciliation](../../../src-server/services/plugins/plugin-grant-reconciliation.ts)
updates runtime contributions after a permission decision. [Plugin
routes](../../../src-server/routes/plugins/plugins.ts) compose its real module,
subscription, provider and connection adapters.

Whole-registry reloads capture their candidate resolution, registry epoch, and complete
home-bound grant-state fingerprint under one grant read lease. That lease is released
before importing plugin code. Publication checks the captured grant fingerprint again
under the ordinary grant publication lease before any registry mutation, including empty
generations and absent-plugin-directory clears. A changed grant snapshot refuses the old
reload and retains cleanup ownership of its staged resources; it cannot bump a newly
granted source's generation and strand the newer reconciliation. The fingerprint proves
current state equivalence, not a monotonic grant revision or detection of every
intermediate ABA transition. An unavailable grant store refuses the reload without
inventing an empty authority set.

Provider publication additionally acquires the same cross-process grants-store lock used
by revoke, rebind, approval, and restoration writes. It re-reads effective
`providers.register` under that lock and retains it through the provider registry
commit. The common install/rollback loader and bootstrap/full reload use this same
authority; source and whole-registry generation checks refuse staging superseded during
preparation, and refused adapters retain exact cleanup ownership. Reconciliation
additionally encloses preparation and publication in the installed-content lease. This
orders publication against durable grant writes even before the route resumes to advance
its in-memory reconciliation generation. This does not claim synchronous retirement of
already-published providers in another runtime.

Response-independent reconciliation starts without inherited re-entrant content-lock
context. Its authority-bearing adapters acquire the same actual content mutex for their
complete preparation/publication span. A caller that still owns a live content guard
receives `winding-down` immediately, allowing the consent decision guard to release
without a forced deadline wait; the retained work then owns its own lease. Ordinary
awaited nesting remains re-entrant, and callers outside a live guard retain the fast
completed-response path. This is cooperative, process-local exclusion, not cross-runtime
package coordination or a sandbox for arbitrary plugin background work.

**Intent and Interface.** `PluginGrantReconciliationService.reconcile({ pluginName,
permissions })` converges the runtime generation for one installed plugin after its
durable grant state changes. It returns `completed`, `superseded`, `incomplete`, or
`winding-down` with a stable operation identity and generation; it never rewrites the
grant store.

**Contract.** Reconciliation is serialized per plugin and bound to the exact installed
content generation. A newer revoke, regrant, update, or removal supersedes stale work
rather than letting it publish over the newer generation; the newer operation inherits
the complete pending lifecycle-permission vector, so a disjoint grant change cannot
abandon earlier provider, module, or subscription cleanup. Revoking event authority
first quiesces and closes that plugin's operational-event consumers; revoking server
authority advances the existing module-generation fence and drains active leases.
Provider revocation atomically removes only that plugin's registrations, waits for
provider-adapter retirement, and removes its engine connections while holding both the
exact installed-content lock and provider-generation CAS; a replacement cannot publish
between the final check and connection deletion. Regrant holds the same
content-generation lock through manifest read and provider preparation, then publishes
only while both its reconciliation generation and exact provider-source generation
remain current at the synchronous registry commit boundary before reconciling
connections. Independent cleanup stages continue after a sibling failure and report
their exact bounded stage names. The HTTP response waits for a bounded interval; work
exceeding it stays owned by the service and returns `winding-down` rather than a false
completion. Releasing subscription quiescence is followed by an awaited reconciliation,
so the revoke path never relies only on the EventBus observer. Trusted-approval records
retain the exact reconciliation projection after they become approved, rather than
leaving it only on a transient event.

**Seam, Implementation, callers, and tests.** Runtime route composition supplies the
existing plugin-module quiescence, operational-event subscription quiescence/reconcile,
provider registry, Adapter retirement, and engine-connection Adapters. Both direct
revocation and the distinct-origin trusted regrant path invoke the same service.
Apps › Library renders terminal, winding, and incomplete truth with an actionable
idempotent check/retry path. Adversarial evidence covers drain ordering, disjoint
supersession, stale revoke/regrant generations, content-locked activation,
content-generation replacement, timeout ownership, partial failure, retained consent
projection, durable-write-before-retirement, and truthful HTTP 200/202 projection in
`plugin-grant-reconciliation.test.ts`, `plugin-installation-generation-fence.test.ts`,
`plugin-public-routes.test.ts`, and `plugin-host-approval-routes.test.ts`. **Do not
reintroduce:** grant-route provider mutation, fire-and-forget subscription retirement as
completion evidence, unbounded response waits, source-wide provider clearing,
implementation import outside the content-generation lease, or cleanup that can publish
after its installation generation was replaced.

## PluginCommandEffects

**Intent and Interface.** A plugin command row in the palette is not authority (kontourai/station#1418). `createPluginCommandEffectAdmission().admit()` admits one argument-free `navigate` or `seed-composer` effect for one browser document and returns a receipt whose effect content Station read from the installed declaration. `PluginCommandEffectService` owns the durable ledger in the Station home (`plugin-command-effects.json`): `recordAdmission`, `settle`, `beginWithdrawal`, `withdrawal`, `listWithdrawals`, `listUncapturedEffects`, `awaitWithdrawal`, `resolveWithdrawal` and `abandonEffect`. Wire shapes, including the operational event's data, live in `@kontourai/station-contracts/plugin-command-effect`.

**Contract.** Linearization points (kontourai/station#1419): LP-A is the atomic ledger append of an `admitted` effect, reached only after visibility (an invisible plugin is refused as absent), then inside the plugin content lock the installed artifact, exact generation, declaration, target and requirements (a session the caller can read; Project read authority and Task membership in that Project), a fresh currentness check, for `plugin-server` commands the grants read lease, and finally the request-window check at the append. LP-W is `beginWithdrawal`, called after an authority change is durable and under the serialization admission of that authority uses: uninstall (including owned-dependency removal and install rollback) and install-over inside the install transaction's content locks, the legacy update route inside its content lock, and `plugin.server` withdrawal after the grants write admissions append inside. A plugin has at most one open withdrawal; a later change joins it, so a withdrawal is never refused for capacity, and a change is never vetoed or rolled back by ledger trouble (it reports `commandEffectsUnavailable`). LP-K is the atomic settlement write: first terminal outcome wins, the same outcome is idempotent, a different one is a counted 409 conflict, and a cancel before any admission is kept, never displaced, until no matching admission can still be accepted. LP-C is a ledger read finding a withdrawal with nothing outstanding. `closed-indeterminate` derives only from the withdrawal's own operator resolution. Request identity, cancels and settlement are scoped to the caller's principal and document key. Bounds refuse growth and never evict outstanding effects or open withdrawals; every write is measured with the writer's own serializer, and a ledger at every bound fits under the growth limit. The audit event follows the ledger commit; a crash between them loses the event, not the record. The ledger lock is always taken last.

**Seam, Implementation, callers, and tests.** `routes/plugins/plugin-command-effect-routes.ts` is the HTTP seam; `plugins.ts` composes it with principal resolution, plugin visibility and the `commandEffects` options `runtime-routes.ts` supplies (hosted-deployment check, the runtime operational-event audit publisher, `createPluginCommandRequirementResolver`). Hosted deployments, and a composition without those options, refuse every route; admission, `resolve` and `abandon` also refuse non-person callers. `plugin-install-transaction.ts`, `plugin-lifecycle-routes.ts`, `plugin-public-routes.ts` and `plugin-host-approval-routes.ts` call `withdrawPluginCommandEffects`; lifecycle, install, registry and grant routes call `settlePluginCommandEffectsForResponse`, and `GET /api/plugins/host-approvals/:id` re-reads the withdrawal from the ledger. The UI uses the built-in palette's page-placement path for region-surface destinations and checks the ordinary navigation guard before route destinations; a blocked route settles `aborted` rather than opening an asynchronous confirmation. Ledger invariants, bounds, coalescing, scoping and fault-injected commits are in `plugin-command-effects.test.ts`; the real withdrawal paths against forced interleavings are in `plugin-command-effect-lifecycle.test.ts`; dependency capture is in `plugin-install-transaction.test.ts` and `plugin-managed-dependencies.test.ts`. **Do not reintroduce:** a palette row or cached intent as effect content, an audit event as the admission record, eviction of outstanding effects or unexpired cancels, a second open withdrawal per plugin, a lifecycle change refused because its withdrawal could not be recorded, a withdrawal reported complete without settlement proof, or a lifecycle response that waits while holding a plugin lock.

## RegistrySupplyChainPolicy

[Package verification](../../../src-server/services/plugins/registry-supply-chain.ts) and
[acquisition receipts](../../../src-server/services/plugins/registry-acquisition.ts)
connect the host's registry policy to the source bytes reviewed for installation.

**Intent and Interface.** `verifyRegistryPackage()` checks the source digest and
validates a declared or required Ed25519 signature against host-selected keys.
`registry-acquisition.ts` binds a configured profile's result to the applied policy
epoch and exact signing principal, or an explicit unsigned result when that profile
permits one. Public Node leaves own the canonical source-tree digest and signature
payload; the server keeps installed-root resolution in its existing wrapper.

A registry without a matching applied profile can take the compatibility path only
without a supplied claim or retained trust receipt. A claim with no policy is refused;
an existing verified installation cannot silently lose its trust continuity. Registry
discovery alone does not mean a package was signed.

**Contract.** Preview and the central installer obtain a fresh coherent host-provider
observation. Root and dependency consent carry an opaque trust revision. The existing
selected-generation journal binds the activation receipt digest; aliases cannot
authenticate or remove this binding. Exact replay remains supported, while changed
source/claim/key/policy continuity refuses with retained data. Offline recovery reuses
captured built bytes and original verification under the same policy, never a new
registry lookup. Source-tree and installed-artifact digests are distinct. Local
ready/pending/MCP admission checks the authoritative applied epoch; a candidate edit
alone is not completed withdrawal, and no check claims to terminate started effects.

**Seam, implementation, callers, and tests.** Runtime configuration publication,
registry resolution, preview/install/dependency/recovery routes, provider preparation,
and EventStore custody compose these owners. Signed graphs, alias/receipt loss, offline
recovery, stale preview, signing-key rotation, provider cleanup, and pinned-provider
startup are exercised by the registry policy, installer, loader, and cold-start tests.
The older alias-pin/LKG helper remains compatibility/tracer code, not the production pin
authority; its `invalidateExistingGrants` flag alone does not establish
signing-principal continuity. See [Applied registry trust
policy](../../design/registry-trust-policy.md) for the supported profile and explicit
hosted/migration limits. **Do not reintroduce:** registry-supplied trust anchors, alias
authority, content-only signer comparisons, unchecked legacy dependency builds,
synchronous remote-cache revocation claims, or direct live-tree rollback.
