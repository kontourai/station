# Station agent instructions

Lead with outcomes. Prefer hierarchy, familiar action icons and useful charts to verbose UI, docs and reports.

## Start here

- GitHub owns live work state. Check `git status -sb` against `origin/main`.
- Work only in a sibling worktree (`../station-worktrees/<lane>`), never the primary checkout or a nested worktree. Preserve intentional changes; never use `git stash`; after review begins, integrate upstream with `git merge origin/main`, not rebase.
- Match `.nvmrc` and `packageManager` before `dependencies:ci`. Unshallow before checking docs freshness. Use a sole provided checkout and branch. Without `gh`, use the GitHub connector for auto-merge.
- Use an isolated Station home, instance name, and non-default ports. Ports 3141 and 3000 belong to the user.
- At handoff, mint a single-use `station open --print` sign-in link. Never give a bare `localhost` URL. See [development](docs/guides/development.md).
- Arm Git hooks with `npm run dependencies:ci` (pinned pnpm, never raw npm installs). Check Codex setup with `npm run doctor:hooks`.
- Before editing run `npm run gate:for -- <paths...>` and find the existing owner. After each coherent edit run [`npm run check:implementation`](docs/guides/code-quality.md#during-implementation), then `npm run test:focused -- <file...>`. Avoid ad-hoc `npx vitest`.
- Never `git push --no-verify`: no required CI check re-runs the pre-push gates. The transfer gate uses `STATION_TRANSFER_BASELINE_ROOT`; slow captures use `STATION_TRANSFER_CAPTURE_TIMEOUT_MS` ([testing](docs/guides/testing.md#pre-push-orchestration-transfer-gate)).
- Use focused tests and hooks. CI owns integration and full typechecking. Explanations, deferrals (`test:changed` exit 3) and reruns cannot prove completion. Run local `ci:fast` only for a specific failure or explicit request, never `full:regression` merely because `main` moved. Never background a full `typecheck` or `ci:fast` to poll its sentinel. [Verification](docs/guides/development.md#verification) covers lanes and exact-SHA receipts. Distinguish focused, hosted and Nightly proof.
- Diagnose the failure rather than rerun-to-green. Red is a signal to diagnose, not a request to rerun until green. For identical digests, join or reuse the existing lease.
- A new Station Control tool or `station` CLI action needs a counterpart or exemption in `scripts/cli-mcp-parity.json` ([parity](docs/guides/development.md#cli-and-station-control-parity)).
- If an explicit submission handoff is active, freeze the worktree. Never use shell background or relaunch loops, and do not edit or remove a worktree with a live handoff.

## Landing a pull request

Check overlap and conflicts. Batch edits in a draft. For startup changes, measure Cold Home and leave headroom. Mark ready once. Arm auto-merge (`gh pr merge <n> --repo kontourai/station --auto`) without a method flag and confirm once. Never merge by hand or arm another lane's PR. Only `MERGED` is done. Use host watches or report armed with link and blockers. Never busy-poll. After dequeue, check the first failure on the composed candidate against its base. Avoid main-only refreshes. See [landing](docs/guides/development.md#landing-a-pull-request) and the ruleset.

## Review the change

Trace changed actions across entry points, clients, engines, connections and automation. Check visibility, reversal and recovery. Explain omissions. Before removal or tightening, inventory base-revision readers and verify compatibility. For review findings, search for sibling defects and fix the shared cause in scope. Revisit the design if it recurs.

## Test evidence

Test the named behavior through real callers. Broken behavior, caught errors and missing prerequisites must never pass. For fault injection, commit and confirm a clean tree first, preserve intervening edits, and report baseline, injected failure, and restored outcomes. See [fixture, cleanup and performance rules](docs/guides/testing.md#fixture-fidelity-and-test-effectiveness).

## Issue references

Use `#NNNN` here and `archive#NNNN` for [pre-2026-08-28 issues](https://github.com/kontourai/station-archive). Numbers overlap. See the [#27–#601 map](docs/migration/issue-number-map.json). Check both for ambiguous older references, especially in `packages/cli`, `packages/sdk`, `packages/connect`, `scripts` and `docs/adr`.

## Read only the route you need

For behavior or public-contract changes, use [documentation-audit](.agents/skills/documentation-audit/SKILL.md). Use a [Feature Preview](docs/guides/feature-previews.md) only for unhardened work whose off state protects the operator (spend, data leaving the Station, background work, hard-to-undo writes); otherwise ship it finished or as a setting. At most 15 may be offered, and above that an added preview must retire another in the same change.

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
