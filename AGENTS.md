# Station agent instructions

Lead with outcomes, hierarchy, icons and charts. Review full screens against a polished sibling before handoff.

## Start here

- GitHub owns live work state. Check `git status -sb` against `origin/main`.
- Work only in a sibling worktree (`../station-worktrees/<lane>`), never the primary checkout or a nested one. Keep intentional edits; never `git stash`; once review starts, merge `origin/main` (no rebase).
- Match `.nvmrc` and `packageManager` before `dependencies:ci`; unshallow before docs-freshness checks; use a sole provided checkout/branch; without `gh`, use the GitHub connector for auto-merge.
- Use an isolated Station home, instance name and non-default ports (3141 and 3000 belong to the user).
- At handoff, mint a single-use `station open --print` link, never a bare `localhost` URL ([development](docs/guides/development.md)).
- Arm hooks via `npm run dependencies:ci` (pinned pnpm, never raw npm installs); check Codex hooks via `npm run doctor:hooks`.
- Run `npm run gate:for -- <paths...>` before editing to find the owner; after edits run [`npm run check:implementation`](docs/guides/code-quality.md#during-implementation) and `npm run test:focused -- <file...>` (avoid ad-hoc `npx vitest`).
- Never `git push --no-verify`: CI skips pre-push gates. Transfer env: `STATION_TRANSFER_BASELINE_ROOT`, `STATION_TRANSFER_CAPTURE_TIMEOUT_MS` ([testing](docs/guides/testing.md#pre-push-orchestration-transfer-gate)).
- Use focused tests/hooks; CI owns integration and full typechecking. Explanations, deferrals (`test:changed` exit 3) and reruns prove nothing. Run `ci:fast` only on failure/request, never `full:regression` just because `main` moved, and never background/poll `typecheck` or `ci:fast`. See [Verification](docs/guides/development.md#verification) for lanes, receipts and focused/hosted/Nightly proof.
- Diagnose the failure rather than rerun-to-green. Red is a signal to diagnose, not a request to rerun until green. For identical digests, join or reuse the existing lease.
- New Station Control tools or `station` CLI actions need parity or exemption in `scripts/cli-mcp-parity.json` ([parity](docs/guides/development.md#cli-and-station-control-parity)).
- If an explicit submission handoff is active, freeze the worktree. Never use shell background or relaunch loops, and do not edit or remove a worktree with a live handoff.

## Landing a pull request

Check overlap and conflicts, batch edits in draft, measure Cold Home for startup changes and mark ready once. Arm your own PR with `gh pr merge <n> --repo kontourai/station --auto --merge`. Confirm once with `gh pr view <n> --repo kontourai/station --json state,autoMergeRequest`. An open PR needs a non-null request. Only `MERGED` is done. Watch via host tools or report the link and blockers. Never merge by hand or busy-poll. Diagnose the first failure on the head and compare with its base. Avoid main-only refreshes. See [landing](docs/guides/development.md#landing-a-pull-request).

## Review the change

Trace changed actions across entry points, clients, engines, connections and automation; check visibility, reversal and recovery; explain omissions. Before removing or tightening, check base-revision readers for compatibility. Fix sibling defects and shared causes for review findings; revisit design if recurring.

## Test evidence

Test named behavior through real callers; broken behavior, caught errors and missing prerequisites must never pass. Pass the [test-audit](.agents/skills/test-audit/SKILL.md) authoring gate before adding tests: extend an existing owner-boundary or table-driven test file instead of creating a new `*.test.ts`, reject implementation-coupled, source-grep or duplicate-layer tests, and delete obsolete tests and test-only seams in the same PR. For fault injection, start from a clean commit, preserve intervening edits, and report baseline, failure and restored outcomes. See [fixture, cleanup and performance rules](docs/guides/testing.md#fixture-fidelity-and-test-effectiveness).

## Issue references

Use `#NNNN` here and `archive#NNNN` for [pre-2026-08-28 issues](https://github.com/kontourai/station-archive). Numbers overlap. See the [#27–#601 map](docs/migration/issue-number-map.json). Check both for ambiguous older references, especially in `packages/cli`, `packages/sdk`, `packages/connect`, `scripts` and `docs/adr`.

## Read only the route you need

For behavior or public-contract changes, use [documentation-audit](.agents/skills/documentation-audit/SKILL.md). Add a [Feature Preview](docs/guides/feature-previews.md) only when its off state protects the operator; at most 15 may exist.

Codex loads only this root. Read the routed scope. Claude imports it via `CLAUDE.md`.

| Touched path | Read |
| --- | --- |
| Documentation, decisions | [docs/guides/documentation.md](docs/guides/documentation.md) |
| `src-server/**` | [src-server/AGENTS.md](src-server/AGENTS.md) |
| `src-ui/**`, `packages/basis-pane/**`, `packages/board-pane/**` | [src-ui/AGENTS.md](src-ui/AGENTS.md) |
| `scripts/**`, `.github/**`, root configuration, package scripts | [scripts/AGENTS.md](scripts/AGENTS.md) |
| `src-desktop/**` | [src-desktop/AGENTS.md](src-desktop/AGENTS.md) |
| `packages/contracts/**` | [packages/contracts/AGENTS.md](packages/contracts/AGENTS.md) |
| `packages/sdk/**` | [packages/sdk/AGENTS.md](packages/sdk/AGENTS.md) |
| `tests/**` | [tests/AGENTS.md](tests/AGENTS.md) |

Read [docs/glossary.md](docs/glossary.md), the affected canonical guide, and [docs/architecture/module-map.md](docs/architecture/module-map.md) only when their topic is in scope. Station consumes sibling Kontour products through published contracts, never their internals.

<!-- veritas:governance-block:start -->
This repo uses Veritas for AI governance. Read `.veritas/GOVERNANCE.md` before making changes.
After changes, run `npx --no @kontourai/veritas readiness` and address any FAIL lines before finishing.
If npx says the package is missing, install this repo's dependencies, adding `@kontourai/veritas` as a development dependency if it is not one, and run it again.
<!-- veritas:governance-block:end -->
