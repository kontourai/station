# Distribution profiles

A distribution profile controls which layout catalog entries Station presents on
first run and during later catalog reads. It is policy, not proof that a plugin is installed: Station joins the
profile with installed lifecycle state before it enables an action.

The required Home and shared Inbox/Chat slots are independent of layout
catalog policy. Their defaults cannot be disabled or marked uninstalled by
`itemPolicies`. Optional `requiredSlots` preferences reject empty fillers but
do not select executable code or replace Home-role consent; see
[required slots](plugins.md#required-home-and-inboxchat-slots).

## Built-in profiles

`standard` is the default. Coding, Tasks and Session Board have installed and
enabled catalog defaults; they do not require a separate plugin installation.
The layout picker offers Session Board only for a Project that has a Builder run;
a Session Board view that already exists shows **Needs a Builder run** and can be removed.
Review is another built-in entry, initially installable rather than enabled.
The profile also admits layouts from installed local plugins, subject to their
current installation readiness. It does not fetch a registry to render them.
`minimal` includes no catalog sources, so it intentionally
exposes no layout entries until an administrator supplies a profile.

## Offer a review order

With **Work map** enabled in Feature previews on a personal Station,
choose **Review blocked Tasks…** from All Tasks or a Project chat answer. The standard profile
pins [What can I unblock?](../../examples/registry/reviews/unblock/plugin.json)
by package digest. Minimal and profiles without a `review` offer nothing.
The [selection reader](../reference/sdk.md#work-review-selection) reads
when the review opens without a saved or explicit order and on **Refresh**
while using the suggestion. In **Draft review**, **Check suggestion** reads
the same offer on demand. **Copy ranking** copies just the order into the
editor. Removing the package leaves a saved personal copy intact. Turning
off the preview closes the read. Selecting an
order never installs a plugin, assigns an Agent or grants access.

### Inspect, replace or remove the suggestion

From a checkout with the review CLI, inspect both examples offline.

```sh
station plugin review examples/registry/reviews/unblock
station plugin review examples/unblock-review/oldest-first
```

1. Copy either folder into `config/reviews/<name>` under your Station home. Keep
   the original outside the copy. The [oldest-first example](../../examples/unblock-review/oldest-first/plugin.json)
   works without code, a Project checkout or a provider. To edit it, change
   `review.defaults.order` under `extensions["io.kontourai.station"]` to
   `downstream-impact` or `oldest-first`. Keep attribution and revise the
   version when sharing a change. Match the folder to the manifest name.
2. Run `station plugin review <copied-folder>`. Check the question, order
   and source. The offer accepts only `plugin.json` with an empty Skills
   list and null roles, view and routine. For a separate local reviewer,
   see [Agent bindings](../reference/agent-plugins.md#preview-a-local-binding).
   A role binding has no effect on this read.
3. Add the following `review` field to your [inline profile](#organization-profiles).
   Keep your layout sources and policies. This pin matches the unchanged
   oldest-first example. For edited bytes, use the `source.packageDigest`
   from the inspection. Restart Station after changing the profile.

```json
{
  "review": {
    "source": "local",
    "name": "oldest-first",
    "packageDigest": "sha256:64d3fe94aac787b1ef4cb442bddfe2a10a7618cec9260387cc9c33f92d1149c4"
  }
}
```

Remove just `review` to keep the rest of the profile. Restore the previous
pin and the exact reviewed bytes to bring it back. For the packaged version,
`source: "bundled"` resolves under `examples/registry/reviews` in the install
root. See the [standard pin](../../packages/contracts/src/distribution.ts).
A changed, missing or incompatible source returns no offer. The reader
never downloads a replacement, switches to a namesake or edits a local copy.
The [fallback catalog](../../examples/registry/default.json) remains a source
of teaching examples. It does not select a review.

### What the package controls

| Choice | Earlier owner | With a profile offer |
| --- | --- | --- |
| Question and priority | The person supplied a [review package](../../examples/unblock-review/package/plugin.json) and chose an order. | The selected author supplies a question and suggested order. An explicit personal choice takes precedence. |
| What counts as impact or waiting | [Work comparison](../../packages/contracts/src/work-review.ts) | Same comparison over one authorized observation. Impact counts readable chats waiting on a linked change. Age uses the recorded block time. Unknowns stay unranked. |
| Roles, prompts, stages and escalation | The [Project coordinator](../../src-server/services/projects/project-room-coordinator.ts) routes requests. [Starter work](../../src-server/services/starter-work/starter-registry.ts) can open a review receipt. | Neither runs for a suggestion. The question is display text. No specialist, automatic stage, reminder or escalation is selected. |
| Evidence and approvals | [Project work facts](../reference/api.md#read-project-work-facts) and the existing Task and approval routes | Same caller scope and navigation checks. No new evidence requests, verdicts or approvals. |
| Presentation | The former Review board template arranged personal work. | The order carries no view. A client can render the same result again without re-ranking or calling a model. |

The [route tests](../../src-server/routes/orchestration/__tests__/work-follow-up.test.ts)
cover profile selection, the disabled preview, removal, replacement and
two orders over fixture evidence. The [view tests](../../src-ui/src/views/work-follow-up/__tests__/WorkReview.test.tsx)
check precedence and refresh. These tests do not qualify managed installation
or a packaged desktop launch.

## Organization profiles

An organization may provide an inline `distributionProfile` in Station's app
configuration. Source URLs are declarative; they are not fetched while the
catalog is rendered. Local source paths must be relative. Remote sources accept
HTTP(S) URLs without embedded user-info credentials, but remain declarations for
a future adapter: the current catalog only produces built-in and local entries.
Adding a remote URL does not populate a remote layout catalog.

Use `{ "kind": "local", "source": "plugins" }` to allow layouts from every
installed plugin, or `plugins/<plugin-name>` to allow one. Omitting local sources
is a real whitelist: installed plugin layouts outside the selected sources do
not appear as ready or become applicable.

```json
{
  "distributionProfile": {
    "id": "acme",
    "registrySources": [{ "id": "builtin", "kind": "builtin" }],
    "itemPolicies": {
      "builtin:coding": { "visible": true, "preinstalled": true, "enabled": true },
      "builtin:tasks": { "visible": false },
      "builtin:session-board": { "visible": false },
      "builtin:review": { "visible": false }
    }
  }
}
```

Use `visible` to hide an entry. `preinstalled` and `enabled` set lifecycle
defaults whenever no explicit lifecycle override exists. Built-in entries missing from
`itemPolicies` default to visible and installable, so a curating profile must
list every builtin it wants hidden — including builtins added in later Station
versions. Users can later enable,
disable, install, or remove eligible entries in **Browse layouts**. These
explicit choices are persisted separately and do not rewrite profile policy.

## Lifecycle and trust boundary

Catalogue badges describe the current lifecycle honestly: `installable`,
`disabled`, or `installed`. Only installed and enabled layouts appear in a
project’s **Add view** picker. Adding one calls the server’s catalog operation.
Adding the same contribution again opens the existing view. A visible entry never auto-installs, executes plugin code, or grants
permission to bypass plugin validation.

For built-ins, install/remove changes a lifecycle override; it does not download
or delete their implementation. Installed plugin layouts instead depend on the
observed package and readiness state. Overrides live separately in
`config/distribution-lifecycle.json`. A cached catalog is an observation;
applying a layout resolves it again through the live owner.

When you disable a layout, connected Projects refresh without a reload. An open pane
made from one of that layout's tabs says it is turned off. For the operator, or one of
their own devices, it also offers to turn the layout on again (the layout catalog is
theirs), which restores the pane at its saved address if the plugin is still ready. A
plugin layout already saved in a Project stays there and its tabs still open. It loses
only the arrangement its plugin declares, such as Chat in the centre, until you enable
it again.

Disabling a layout does not stop its plugin's code; remove the plugin to do that. A pane
a plugin declares in `workspacePanes` is not a layout, so **Browse layouts** does not list
it and it has no switch in Station. Only the profile's `itemPolicies` can turn it off.

Each change of a plugin item's override also advances that item's revision,
written in the same document and the same atomic write, as a top-level
`revisions` member (`{ epoch, items }`) that older servers ignore. A failed
write therefore changes neither, and a retried change is counted again.
Station seals the history once at start, giving it a random epoch, never
during a read. A plugin's catalog contribution carries a
`lifecycleGeneration`: its installation (the admission journal's incarnation,
which every install mints anew, or the package's content digest), the epoch
and the item's revision, so no generation ever repeats. History Station
cannot vouch for — the document or its revisions lost or reset, revisions
that cannot be read, or a document an older server rewrote without them — is
`null`, under which no related pane is opened or rendered, until a new epoch
is sealed at the next start or by the next change. Unreadable revisions
refuse every change and are never sealed over. It is identity only, never a
grant, and a Project layout does not record it.

The [profile contract](../../packages/contracts/src/distribution.ts),
[built-in catalog](../../packages/contracts/src/layout.ts), and
[profile service](../../src-server/services/plugins/distribution-profile-service.ts)
own defaults and projection. [Project routes](../../src-server/routes/projects/projects.ts)
own application and current request authority; catalog visibility is not a grant.

For plugin authoring and explicit plugin installation, see the
[Plugin Guide](./plugins.md). Deployment operators should keep profile and
Station home configuration under their normal configuration-management controls;
see the [Deployment Guide](./deployment.md).

## Marketplace sources

Connected sources provide entries for Apps › Discover, Skills › Browse and
Customize › Tools › Add tool server › From the list. [Source management](../reference/api.md#manage-marketplaces)
adds catalogs; it does not grant, install or enable every entry. Distribution
profiles still decide which installed layouts a Project can use. Removing or
disabling a marketplace preserves installed packages and profile policy.

## Reproduce the minimal host check

To try the layout policy yourself, set `"distributionProfile": "minimal"` in
an [isolated Station home's](development.md) `config/app.json` and restart.
Keep the same build when comparing it with `standard`. In an authenticated
session, inspect `/api/registry/layouts` and `/api/plugins/home-role` together.
A healthy minimal home has no starter layouts and resolves both built-in slots.

The profile also limits which installed plugin panes can hold Home. After a
restart that excludes the source, the pane leaves the picker, new requests
for it fail and the existing override lapses. Station keeps the grant file.
Restoring eligibility can restore the override if the original approval
still matches. Revoke the grant to forget that choice. Excluding a source
does not uninstall a package or stop its code.

From a checkout with [development dependencies](development.md) installed,
run the following checks. They create temporary homes and use loopback ports.

```sh
npm run test:focused -- src-server/runtime/__tests__/minimal-host-startup.test.ts
npm run build:connect
npm run typecheck:e2e
npm run test:fixtures:check
npm run test:e2e:extended -- --spec=tests/minimal-host.spec.ts
npm run test:e2e:product -- --spec=tests/shell-safe-mode.spec.ts
```

The [runtime check](../../src-server/runtime/__tests__/minimal-host-startup.test.ts)
records the identifiers returned by each inventory route in test annotations.
It compares fresh homes with a used home containing a Task note, a separate
account and an earlier Home grant. It checks a stale Coding request and a chat
start without a configured engine. To withdraw optional sources it switches
`registryUrl` to a local catalog offering one replacement, sets
`STATION_MCP_CURATED_REGISTRY=off` and points `FLOW_AGENTS_SKILLS_ROOT` at a
missing directory. It then admits local packages only, installs and removes
each author's test pane in turn and reopens the same work after restart.

The [browser check](../../tests/minimal-host.spec.ts) changes only the layout
profile. It uses a local stand-in engine for a question, an answer, a return
from Settings to the saved Session and a stopped turn. The
[Safe mode check](../../tests/shell-safe-mode.spec.ts) separately exercises
shell recovery when a required surface fails.

### What to look for

The following is a snapshot of the December 30, 2026 checkout before the
remaining extractions. Counts can change as content moves.

| Surface | Observed on both fresh profiles unless noted | Why |
| --- | --- | --- |
| Layouts and slots | Standard had three installed layouts plus Review on offer. Minimal had no layouts. Both had Home and Chat. | The profile filters layout sources. The shell supplies the two defaults. |
| Skills | 26 at `/api/skills` | The [source resolver](../../src-server/services/flow/flow-agents-skills-source.ts) discovers the installed Flow Agents package and its kits. |
| Agents and templates | Station at `/api/agents` and Coding, Research and Chat at `/api/templates?type=agent` | The host supplies an Agent and starter templates independently of layouts. |
| Plugin offers | 13 at `/api/registry/plugins`, none installed at `/api/plugins` | The fallback [example manifest](../../examples/registry/default.json) and [sibling catalog](../../examples/registry/kontour.json) supply six and seven entries respectively. |
| Tool suggestions | 20 at `/api/registry/integrations` | Nine host entries, six manifest entries and five curated suggestions. The nine remained after withdrawal. |
| Task prompts | A linked work item adds tracker guidance | The [brief builder](../../src-server/services/projects/task-brief.ts) includes it directly. This is a source observation. |

An offer or a discovered Skill alone says nothing about execution, selection
or consent. The checks leave Skill selection (#7166), bundled source enrollment
(#7167), tracker guidance (#7168), Task tabs (#7169) and template extraction
(#7154) to their respective owners. They use local example packages with inert
bundles and a seeded earlier grant. They do not verify publisher identity,
a signed distribution (#3004), a real model, network isolation, or the fate
of every outstanding approval. The runtime check exercises a stale layout
request separately from the browser's valid saved Session link.
