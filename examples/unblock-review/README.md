# What can I unblock?

Use Station CLI with `plugin review` support and Node 24. Copy this folder
outside your Station home and leave it uninstalled. Older hosts can expose
all three Skills to Agents on install. Hosts with review support keep these
Skills out of discovery even when you preview a binding.
The [package](package/plugin.json) needs only JSON and Markdown.
Keep the two sample bindings outside it. From this directory, run

```sh
station plugin review package
station plugin review package --binding=bindings/release.json
station plugin review package --binding=bindings/research.json
```

The [release team](bindings/release.json) keeps downstream impact, a
[release reviewer](package/skills/release-review/SKILL.md), the Project
plan and a weekly suggestion. The [research team](bindings/research.json)
keeps the [coordinator](package/skills/coordinate/SKILL.md), asks about
the oldest missing evidence first and uses the
[citation reviewer](package/skills/evidence-review/SKILL.md) in chat.
It needs no checkout, saved view or routine.

## Change just the reviewer

1. Copy `bindings/release.json` to `mine.json`. Replace the empty
   `overrides` object with `{"reviewer": ["evidence-review"]}`.
2. Run `station plugin review package --binding=mine.json`. Check that
   `changes` has just one row and read both Skills in `skills`.
3. Copy `package` to a new directory named `remix`. Write the proposed
   manifest to the copy. Redirecting onto the input would truncate it.

```sh
station plugin review package --binding=mine.json --manifest > remix/plugin.json
station plugin review remix
```

Check the version and author attribution before distributing a revision.
Editing the manifest or any Skill changes `source.packageDigest`. Inspect
the new files before copying that digest into a new local binding.
The ordinary inspection output contains private choices. Only
`--manifest` emits just the portable manifest.

To check actual local references, put your Project ID and Agent slugs
in the binding and run `station plugin review package --binding=mine.json --check-host`
with access to your Station. The fictional examples will fail this check
unless the corresponding records exist. Read any optional warnings.
The inspection commands above leave the package, chats and schedules unchanged. See the
[review contract](../../docs/reference/agent-plugins.md#no-code-reviews)
for role selection, diagnostics and compatibility.


## Compare two orders without a model

With the Work map preview enabled and your own binding, run

```sh
station plugin review package --binding=mine.json --check-host --compare=private
```

Check the selected rule, its alternative and the revision. Both use the
same first page of up to 50 Tasks. Impact counts distinct readable chats
waiting on the open change recorded as a blocker. Age uses the time a
blocker was recorded. No evidence about a research source means unknown
impact. The command cannot infer missing citations, contact anyone or
start work. Keep the report private.

## Try an editable Orbit draft

With the Orbit preview on, open **Create Orbit agent**. Copy just the text
below or write your own. Use synthetic inputs for the first trial.

```text
Review open decisions
Read the evidence I provide. Identify the oldest recorded blocker and
explain what is missing. Ask me before proposing a follow-up.
```

Choose **Review proposal**, change the local Agent template and review
the instructions before saving. This is a manual copy. Removing the
example leaves your saved copy intact. Saving starts no chat or routine.
Starting a chat later can use model credits. See [Orbit setup](../../docs/user/settings.md)
for the separate steps. The plugin template catalog requires a plugin-owned
Agent and cannot choose a local one for you.
