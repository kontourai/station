# Agent Plugins contract

This document defines Station's Agent Plugins authoring contract and retained
compatibility boundary. The source consumes recognized Agent Plugins 1.0
packages for portable Skills and MCP and normalizes validated Station namespace
declarations through existing host contribution owners. Legacy Station manifests
remain accepted. This does not claim that legacy fallback has been removed or
that every feature in this source checkpoint is already released.

Station recognizes the **Agent Plugins 1.0.0** schema identifiers recorded in
its [contract constants](../../packages/contracts/src/agent-plugin.ts). The
[vendored schema provenance](../../schemas/agent-plugins/1.0.0/UPSTREAM.md)
records the imported revision. Recognition does not automatically advance when
upstream publishes another version. Loading uses local schemas, without a
schema fetch.

Portable package data remains in the closed root `plugin.json` shape. Station
reserves one client extension namespace, `io.kontourai.station`, for both the
manifest entry and an optional top-level directory. Runtime discovery exposes
the directory only after filesystem containment succeeds; discovery alone does
not execute its contents. Every namespace member must
be an object. Station leaves unknown objects' contents opaque.

```text
my-plugin/
  plugin.json                    # identity and optional Station extension
  mcp.json                       # optional portable MCP definitions
  skills/
    explain-project/SKILL.md     # optional immediate-child Skill
  io.kontourai.station/           # optional contained namespace directory
```

The package's code location and persistent `PLUGIN_DATA` directory are separate.
Updates can select new code while preserving data; a package cannot select its
own installation revision or grant itself permission by declaring a field.

## Field classification

| Legacy Station field | Agent Plugins 1.0 destination | Classification |
| --- | --- | --- |
| `name`, `version`, `description` | same root field | portable core |
| `$schema`, `author`, `homepage`, `repository`, `license`, `keywords` | same root field | portable core |
| `permissions` | `extensions["io.kontourai.station"].permissions` | generic candidate |
| non-secret `settings` | `extensions["io.kontourai.station"].settings` | generic candidate |
| secret `settings` / `secretEnv` | `extensions["io.kontourai.station"].secretReferences` | generic candidate; references only |
| `dependencies[].id` | `extensions["io.kontourai.station"].dependencies[].name` | generic candidate |
| `dependencies[].source` | none | dropped; dependency sources are not package authority |
| `displayName` | `extensions["io.kontourai.station"].title` | Station host |
| `sdkVersion`, `entrypoint`, `serverModule`, `build` | same key under the Station namespace | Station host |
| `capabilities`, `commands`, `links`, `agents`, `workspacePanes`, `workspacePaneHost` | same key under the Station namespace | Station host |
| `operationalEventSubscriptions`, `providers`, `integrations`, `tools`, `knowledge`, `prompts` | same key under the Station namespace | Station host |
| `chatChannels`, `automationTriggers`, `standingAgentTemplates` | same key under the Station namespace | Station host, [operational contribution declarations](../guides/plugins.md#operational-source-declarations) |
| No legacy field | `review` | Station-only [no-code review](#no-code-reviews) |
| inline `skills` | fixed `skills/<name>/SKILL.md` discovery | dropped |
| inline MCP/integration configuration | fixed root `mcp.json` | dropped |
| `layout`, `layouts`, `providers[].layout` | none | dropped |

The generic-candidate label does not make a field portable in Agent Plugins
1.0. It is a classification for possible upstream proposals; the portable
schema gives another client no Station-specific behavior for those fields.

Acquisition URL, resolved revision, content integrity, publisher signatures,
and lifecycle events are host observations—not package self-assertions. They
belong in Station-owned provenance and lifecycle records and are deliberately
absent from the extension manifest schema.

## Namespace schema

The optional `experiences` contribution references bounded JSON author
definitions in `io.kontourai.station/experiences/`. See the
[visual skill experience contract](skill-experiences.md) for source binding,
author validation, installed inventory, and compatibility limits. Admitted
packages can contribute inert definitions through the Skill inventory API;
this does not start a session or render a visual workflow.

The versioned schema for the Station value is
`schemas/agent-plugins/io.kontourai.station-1.0.schema.json`. Its closed root
rejects `layout` and `layouts`; provider entries explicitly reject `layout`.
`workspacePanes` is the only v1 pane declaration key. Existing owning parsers
remain responsible for the complete nested Workspace Pane, provider, event,
knowledge, prompt, and agent contracts.

The host manifest loader checks explicit `requiredSlots` declarations before
portable-format dispatch. An empty required filler (`null`, empty or `none`)
is a fatal host admission error even in the Station extension; disabling that
extension must not turn slot erasure into an accepted installation. Valid
slot preferences do not assign a role, and `requiredSlots` is not yet a field
of the Agent Plugins Station-extension schema.

An object-valued Station extension that fails its schema disables only
Station-specific contributions; independently valid portable Skills and MCP
servers can still load. A [review declaration](#no-code-reviews) keeps
its Skills out of Agent discovery even when that declaration is invalid.
A non-object namespace member, including an unknown
namespace or the Station namespace, is a fatal manifest error in the
[shared parser](../../packages/shared/src/agent-plugin-manifest.ts). This is
different from the runtime's warning-and-ignore handling of a non-object
`extensions` container. Unknown portable root fields are reported and ignored,
except the explicitly retired root fields `layout` and `layouts`, which are
fatal. A namespace that passes JSON schema can still lose its Station
contributions during host normalization—for example, duplicate setting keys.
The portable part remains separate from that normalization result.

## No-code reviews

A team can share the answer to “How should we review blocked work?”
separately from who does the review. Start with the
[editable package and two bindings](../../examples/unblock-review/README.md).
Run [station plugin review](cli.md#plugin-review) outside the Station home.
The command reads local files and prints the proposed choices. It never
runs a Skill, makes a model request, changes a Project or starts a routine.

**Leave the example uninstalled.** On a host with review support,
ordinary plugin installation leaves the bundled Skills readable as
package content. The [loader](../../src-server/services/plugins/agent-plugin-loader.ts)
keeps them out of [Agent discovery](../../src-server/services/agents/skill-service.ts),
including inherited Skills, explicit names and the legacy directory scan.
This also applies to a malformed or newer `review` field. A local binding
does not enable them or reserve their names against another source.
Older hosts can expose all three Skills to Agents that inherit the catalog
even without a binding.

### Author a review

The portable manifest already carries the package name, version and
author. Markdown Skills already carry instructions. Plugin settings can
ask questions but cannot connect a specific Skill selection to a role or
describe a replaceable ordering rule. One optional `review` object under
`extensions["io.kontourai.station"]` records those relationships.
Use the [1.0 schema](../../schemas/agent-plugins/io.kontourai.station-1.0.schema.json)
and [public types](../../packages/contracts/src/agent-plugin.ts).

| Field | Meaning |
| --- | --- |
| `version`, `id`, `question` | Reader version `"1.0"`, stable contribution ID within the package and the question people ask. Bump the package version when publishing an edit. |
| `skills` | Up to 16 unique names matching `skills/<name>/SKILL.md` and its frontmatter. Each entry can list required Skill names in `requires`. Select every dependency explicitly in the same role. |
| `defaults.order` | `downstream-impact` prefers more known dependents. `oldest-first` prefers longer waits. Neither choice supplies facts or treats missing counts as zero. |
| `defaults.coordinator`, `defaults.reviewer` | `null` omits the role. `"inherit"` keeps the local Agent's Skill policy. `[]` selects no Skills. A nonempty list selects only those bundled names at the pinned revision. |
| `defaults.view` | `null` for chat alone, or an existing built-in Workspace Pane by `descriptorId` and contract `version` of `"1.0"`. For example, choose `pane:builtin:evidence:plan` or `pane:builtin:evidence:readiness` as an adjacent destination. The descriptor supplies no renderer code or result display guarantee. |
| `defaults.routine` | `null`, `daily` or `weekly` as a suggestion. Timing, approval and activation stay local. |
| `setup` | Optional question text for `project`, either role, `order`, `view` or `routine`. Answers belong with the recipient. |

The author reader requires `author.name` and `version`. It admits only
the Station namespace with `schemaVersion`, optional `title` and `review`.
Keep just the manifest and listed Skill files in the package, each at
most 64 KiB. The reader ignores root Git metadata. It refuses extra files,
linked Skill directories, invalid names, missing or cyclic dependencies
and unsupported fields. Inspect executable plugins, MCP servers and
permission requests separately through ordinary plugin review and
consent. Markdown remains untrusted text. Validation cannot prove that
following its instructions would be safe.

### Preview a local binding

A [binding](../../examples/unblock-review/bindings/release.json) has
`version: "1.0"`, the inspected `packageDigest`, a canonical `project` ID,
local Agent slugs under `agents` for each retained role and `overrides`.
An omitted override preserves that author default. A supplied value
replaces the entire field. For the rule alone, use empty `agents` and
set both roles, view and routine to `null`. To author a rule-only package,
also empty `skills` and omit the Skills directory.

The Node [reader](../../packages/shared/src/agent-plugin-review.ts)
returns author attribution, package name and version, contribution ID
and the Station tree digest under `source`. Each selected Skill is relative
to that exact package. A changed byte requires a fresh review even when
names and versions match. The digest pins content. Publisher verification
and installed generation remain separate host observations. Use a stable
local copy while inspecting. A preview cannot authorize later use.

The [CLI](../../packages/cli/src/commands/plugin-review.ts) shows the
original `manifest`, Skill text, local `binding`, `effective` defaults
and each changed field with its before and after values. Keep this
output private. `--manifest` exports the portable defaults in a copy
without Project IDs, Agent bindings or host results. It preserves the
Skill roster. Use [plugin share](cli.md#plugin-share-and-plugin-restore-review)
to make a selected copy for distribution.

`host: null` means offline. With `--check-host`, Station checks protocol
compatibility, the visible Project, current Agent catalog and any
requested Project Pane through public reads. An unresolved Agent,
wrong Project, stale catalog or missing evidence of Skill support for
a selected list stops the check. Missing, incompatible or unavailable
optional views and missing Project schedule support appear in
`host.warnings`. Choices never silently change. Catalog presence cannot
establish permission to run or engine delivery. The command does not
test live work access, create a saved view or update an assignment.

### Review copy boundary

The [transfer command](../../packages/cli/src/commands/plugin-share.ts)
builds another ordinary Agent Plugin. The [copy plan](../../packages/cli/src/commands/review-copy.ts)
includes the name, version, author name, supplied license, title for a whole
definition, question, selected defaults, optional setup prompts and selected
Skill declarations and text.
It rebuilds Skill frontmatter with just name, description, license and
compatibility. The copy omits tool preferences, metadata, repository links,
contact fields, attachments and local binding records. A view references
a built-in pane. Personal arrangements and presentation stay local.

Read **all text** before confirming. Known credential patterns, recognizable
paths, URLs, common attachment markup and some labeled private data stop
the copy. Remove personal details, account and chat identifiers, local
paths, private notes, transcripts, approvals and event data yourself, including
anything in ordinary prose or encoded content. Treat instructions as untrusted.
Share only when you can redistribute the selected content under its license.

The optional `review.lineage` array holds up to 64 source revisions, each
with `name`, `version` and `packageDigest`. The copy keeps the author and
license. The [comparison](../../packages/cli/src/commands/review-merge.ts)
requires a recorded base digest and matching review identity, author and
license. A new upstream name or changed attribution requires separate review.
Lineage is an author claim. Verify the publisher independently. A local copy
has independent edits, no subscription and no inherited trust.

The [managed preview](../../src-server/routes/plugins/plugin-install-routes.ts)
returns `inertReviewId` for a recognized review. Restore requires that ID,
matching staged bytes, zero permissions and no additional plugins. The
[installer](../../packages/cli/src/commands/install.ts) sends the expected
installation and consent through the ordinary plugin transaction. Station
owns the installation generation, data scope, recovery and withdrawal.
The [managed transaction](../../src-server/services/plugins/plugin-install-transaction.ts)
also checks the closed package on ordinary installs. Updates cannot remove
the review marker or change its ID. Remove the review and inspect the
replacement separately before installing a package with ordinary Skills.
The [transfer tests](../../packages/cli/src/__tests__/plugin-share.test.ts)
cover selection and confirmation. The [managed route tests](../../src-server/routes/plugins/__tests__/plugin-review-transfer.test.ts)
exercise discovery, interrupted changes and removal in isolated homes.

### Ownership and upgrades

An older closed Station reader disables the unknown extension while
portable Skills remain independently readable. This reader keeps
packages without a review valid and rejects an unknown review version
during author inspection. See the [reader upgrade test](../../packages/contracts/src/__tests__/agent-plugin.test.ts),
[author tests](../../packages/shared/src/__tests__/agent-plugin-review.test.ts)
and [CLI round trip](../../packages/cli/src/__tests__/plugin-review.test.ts).

Setup transfer copies selected configuration. A Project template can
start a Project and a profile can suggest local choices. A Flow Kit
owns a portable workflow. This review needs only Agent Plugins for
packaging and the existing plugin lifecycle for any eventual install,
enablement, update or removal. Live work, credentials, grants, private
notes and execution stay with their current owners.

## Identity

The v1 target uses the Agent Plugins 1.0 name alphabet at storage boundaries:
1–64 lowercase ASCII letters, digits, hyphens, or periods; alphanumeric first
and last characters; no `--` or `..`. There is no second Station-only plugin ID
grammar. Both the shared portable parser and the legacy loader also reject the
otherwise-valid names `constructor` and `prototype` for compatibility with
Station's object-keyed stores. Installation additionally refuses Station's
[reserved route identities](../guides/plugins.md#reserved-plugin-names).
The logical plugin name identifies contributions and installation records; a
managed portable package's retained materialization directory need not have
that name.

## Secret boundary

Authors must not commit secret values in `plugin.json`, `mcp.json` `env`, or
MCP HTTP headers. `secretReferences` declares named inputs without embedding
their values, but its name does not imply a secret-store resolver.

The [manifest adapter](../../src-server/services/plugins/plugin-manifest-loader.ts)
currently converts each declaration to an ordinary string setting with
`secret: true`. The settings UI masks that input, the settings GET returns
`null` for its value, and the settings-change event withholds declared secrets.
The [settings PUT](../../src-server/routes/plugins/plugin-config-routes.ts)
persists submitted values through
[`ConfigLoader.savePluginOverrides`](../../src-server/domain/config-loader.ts)
as plaintext JSON in `<STATION_HOME>/config/plugin-overrides.json`. It refuses
a body over 256 KiB with 413 before parsing it. The settings-change event also
withholds an undeclared field whose name, or a key nested in its object or
array value, reads as secret-named, and warns about a credential-shaped string
anywhere in a field's value. It warns only for fields that request changed: new
ones, or ones whose value differs from the stored one.
[Provider factories](../../src-server/providers/plugin-provider-loader.ts)
receive those settings directly at construction. Masking and response
redaction do not encrypt storage or mediate provider access.

The [portable MCP loader](../../src-server/services/plugins/agent-plugin-loader.ts)
accepts literal environment and HTTP-header values; it does not resolve
`secretReferences` into them. Its placeholder expansion supports only
`PLUGIN_ROOT` and `PLUGIN_DATA`. A mediated secret authority for these plugin
inputs remains unimplemented.

## Current consumer behavior

Station requires the recognized manifest and MCP `$schema` identifiers; it
resolves those assets relative to the source/bundled server module rather than
the caller's working directory, reuses compiled validators, and
does not fetch schemas during load. Outside [review packages](#no-code-reviews),
portable Skills are served read-only from
immediate `skills/*/SKILL.md` children with `agent-plugin:<name>` provenance,
and a local Project Skill with the same name wins. MCP servers are projected
from the live package as stable, owner-qualified Station ToolDefs rather than
copied into `integrations/`; installing one makes it available but does not
attach it to an Agent. Probes return ephemeral health for these read-only
definitions. Definition mutations such as enablement, tool filtering, OAuth
health, edits, or deletion are refused until Station has an owner-bound overlay
store; they never materialize a shadow integration that could outlive or mask
the package.

The loader supports stdio and Streamable HTTP definitions. It reports and skips SSE,
invalid Skills, and invalid individual server entries at their narrow failure
boundaries. Stdio children receive persistent per-plugin `PLUGIN_DATA`, exact
`PLUGIN_ROOT`, the plugin root as default cwd, and single-pass expansion of
only those two placeholders in arguments, environment values, and cwd. HTTP
headers remain literal. A stdio command is a bare executable token or a
contained `./` path; cwd must stay within the package or declared data root.
Those loading checks do not prove a child can launch or a remote server accepts
the supplied credentials. For managed installations, code updates select a
retained materialization while preserving the same independently scoped data
directory. Managed removal withdraws future contributions and retains
code/data; it does not claim that
unmanaged descendants or remote work have ended. The separate
[installation lifecycle](../design/plugin-installation-lifecycle.md) defines
expected-revision publication, explicit reset, and reclamation limits.

Recognized Agent Plugins take this path during directory or git installation.
The old manifest parser remains only as an explicit compatibility fallback for
packages without an Agent Plugins `$schema`. Removing that fallback and
migrating the remaining legacy examples are separate completion requirements. Validated Station namespace declarations now use the existing host contribution
owners. Their durable activation and retained recovery are described in the
[installation lifecycle](../design/plugin-installation-lifecycle.md); full
combined qualification remains required before publication.


## Public author builds

The shared `parseAgentPluginManifest` implementation performs manifest-only
validation without deriving a Station home, provisioning data, loading package
modules, or fetching schemas. Server loading and author builds share that parser.
`buildPlugin` and `station plugin build` use only validated Station namespace
build fields. An unknown root `entrypoint` does not become build authority.
Invalid known Station namespace data is an authoring error, not an empty success.

Runtime compatibility preserves the existing warning-and-ignore handling of a
non-object `extensions` container. Author builds refuse that malformed container.
That runtime recovery behavior is not a claim that the malformed document
conforms to the upstream schema. Unknown namespace objects remain opaque.

The standalone manifest and Station-extension validators are generated from the
vendored manifest schema and Station's namespace schema by
`node scripts/generate-agent-plugin-validators.mjs`. The generated file records
schema hashes and tool versions and includes the bundled Ajv helper's license.
`npm run agent-plugin:validators:gate` reproduces and compares the generated
bytes; scoped pre-push and static verification run that check. Missing or stale
output fails rather than downloading a schema or silently regenerating on use.

The [Portable Author Kit](../../examples/portable-author-kit/README.md) provides
an editable package and source-checkout CLI commands. Build validation is not
installation consent or proof that runtime contributions activated. Installation
still owns acquisition, content review, current permission decisions, and durable
activation. The CLI carries parent and dependency grant revisions from preview.

## Follow the implementation

| Boundary | Owner and caller |
| --- | --- |
| Manifest admission and host normalization | [Shared parser](../../packages/shared/src/agent-plugin-manifest.ts), [server manifest adapter](../../src-server/services/plugins/plugin-manifest-loader.ts) |
| Package discovery, contained paths, Skills and MCP projection | [Portable loader](../../src-server/services/plugins/agent-plugin-loader.ts), [Skill discovery and mutation policy](../../src-server/services/agents/skill-service.ts), [MCP service](../../src-server/services/plugins/mcp-service.ts) |
| Selected code and persistent data | [Incarnation paths](../../src-server/services/plugins/plugin-incarnation.ts), [installation adapter](../../src-server/services/plugins/plugin-installation-local.ts) |
| Author builds | [Shared builder](../../packages/shared/src/build.ts), [CLI build command](../../packages/cli/src/commands/build.ts) |
| Schema freshness | [Generator](../../scripts/generate-agent-plugin-validators.mjs), [comparison gate](../../scripts/agent-plugin-validators-gate.mjs) |
