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
No command here installs the package, asks a model, ranks live work,
opens a view or creates a schedule. See the
[review contract](../../docs/reference/agent-plugins.md#no-code-reviews)
for role selection, diagnostics and compatibility.
