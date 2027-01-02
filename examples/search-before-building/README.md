# Search before building

This [Agent Plugin](plugin.json) provides one [Skill](skills/search-before-building/SKILL.md).
It asks an Agent to check the current Project for an existing solution,
inspect a caller and report a way to verify the match. It supplies no tools,
credentials, Agent or global command.

## Try it locally

Use a running, authenticated local Station and a matching CLI. Let the CLI
discover the active local Station or use its default loopback fallback.
An explicit API target or saved Station requires a Git source. See the
[CLI guide](../../docs/reference/cli.md) for host selection.

From the repository root, review the two files above and run the following.

```sh
station plugin install ./examples/search-before-building
```

Review the installation preview. In **Customize › Skills**, inspect
**search-before-building** and its source. Attach it to one Agent in
**Customize › Agents › Skills**. Choose an Agent that can already read the
Project and activate Station Skills. Ask it to find the code that resolves
conflicting Skill commands and identify a test. Check its answer against
[the resolver](../../packages/contracts/src/skill-command.ts).

## Remove or restore

Detach the Skill from the Agent and save. Check for other assignments and
Task references before withdrawing the Skill for everyone.

```sh
station plugin remove search-before-building
```

Keep a reviewed local copy to reinstall offline. After reinstalling, check
the source again before reattaching it. See the [inventory and lifecycle
checks](../../docs/design/skill-package-inventory.md) for the test scope.
