# Scripts and verification scope

Keep new specs that use a stand-in engine out of `smoke-live`.

Executable policy is the source of truth. Keep a gate deterministic, fail-closed, and independently testable; do not widen an allowlist or bypass a guard to make it pass. New child-process tests must be classified in `scripts/vitest-resource-manifest.mjs`.

Before delivery, review the new-versus-inherited code-health report from `ci:fast` (or `node scripts/code-health-gate.mjs --base=<upstream-sha>`). Fix introduced unused exports/types or identify their real entrypoint/public contract. Give newly introduced advisory findings an evidence-backed disposition in the PR. Keep confirmed defects and remaining review separate; a scan count is neither a defect count nor a completion percentage. See [code-health prevention](../docs/guides/code-quality.md#code-health-prevention).

A new heavy check (one that saturates several cores or can hold GiBs, such as a fallow analysis) queues for the host-wide heavy-check slot: wrap its package script in `scripts/heavy-check-slot.mjs`, or, when it is also run directly, call `holdHeavyCheckSlotForProcess` at its entry as `code-health-gate.mjs` does. Keep its scratch data on disk, never under `os.tmpdir()`, which is RAM on a tmpfs host. See [host heavy-check slots](../docs/guides/testing.md#host-heavy-check-slots).

Capture synchronous child output through `scripts/lib/bounded-capture.mjs`: Node's 1 MiB default overflows on listings that grow with the repository (`git ls-files`, `tsc --listFiles`), and the helper refuses an overflow by name instead of truncating.

The generated verification schedule and reuse/failure policy live in [docs/guides/testing.md](../docs/guides/testing.md), regenerated from `scripts/verification-lanes.mjs`. Iterate with the focused policy tests, not a broad lane.

For evidence tooling, use the [fixture/profile/mutation commands](../docs/guides/testing.md#fixture-fidelity-and-test-effectiveness) rather than another bespoke runner. Reuse `scripts/lib/owned-process.mjs` for process-tree ownership and bounded output. A nonzero command exit is not automatically a caught mutation: distinguish assertion failure from missing dependencies, empty selection, timeout, and wrong-root execution. Restoration must preserve intervening edits. New policy needs known-bad catch tests and false-positive controls before joining `verification:policy:gate`.

For asynchronous verification, collect the process exit status before reporting PASS. A log containing only the command header, or no error yet, is still pending. Resolve retained artifact paths before passing them to owners that require absolute paths; relative report directories are valid caller inputs.

Before a scripted bulk edit, assert the expected match count and anchor replacement boundaries within the intended owner. Repeated loop names are not unique anchors. Inspect the complete diff and its size before committing; a green source guard does not prove unrelated checks survived its own edit.

One Vitest worker bounds one invocation, not aggregate disk I/O across worktrees. Use coordinated lanes for broad verification selections. Before interpreting browser latency failures, check for concurrent bulk tests and retain the host-load observation; do not increase product deadlines to compensate for a saturated host.

After the final autofix, run read-only `npm run lint:check` before freezing a long verification run. A successful autofix command does not establish that another formatter pass would leave the result unchanged.

Code without a production caller, compatibility code and dated evidence directories follow [code hygiene](../docs/guides/code-hygiene.md): an `UNWIRED(#N)`/`SUNSET(#N)` marker or a retention line, which `npm run hygiene:report` checks.
