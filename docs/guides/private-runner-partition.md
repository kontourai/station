# CI runners and the private runner partition

Station's ordinary CI runs on GitHub's runners, with
[one setting to use a paid provider](#choosing-who-runs-ci). A private native Windows host
remains available for interactive-workspace performance,
the Windows Vitest diagnostic, and recovering a
leaked physical-host capacity lease.

This is an operations plan for any remaining GitHub Actions fleet where short
feedback must remain available while long jobs share one physical host. It
deliberately does not modify a host from a repository checkout.

GitHub Actions treats `runs-on` labels as required set membership, not a
priority queue: a runner can accept a job whenever it has every requested
label. A shared broad label therefore lets a heavyweight job claim a feedback
listener before that job reaches its own resource lease.

## Choosing who runs CI

The repository variable `STATION_CI_RUNNERS` picks who runs most jobs. No
commit is needed.

| Value | Merge queue | Everything else |
| --- | --- | --- |
| unset or `github` | GitHub | GitHub |
| `depot-queue` or `blacksmith-queue` | that provider | GitHub |
| `depot` or `blacksmith` | that provider | that provider |

```bash
gh variable set STATION_CI_RUNNERS --repo kontourai/station --body depot-queue
```

Two jobs are exceptions, because a provider bills their minutes at several times
the Linux rate. The Windows check runs on the provider only in the merge queue.
The iOS build of a commit that already landed on `main` runs on GitHub.

On GitHub's runners, ordinary PRs and trains (`train/…` branches) share ten
test-shard slots. Ordinary PRs share three static-check slots and trains
share two separate ones. With `depot` or `blacksmith` each PR run gets its
own slots. Each PR runs at most four test shards concurrently on any provider.
The release bot shares one slot across its shards and static checks.

To go back to GitHub's runners, which are free for this public repository:

```bash
gh variable set STATION_CI_RUNNERS --repo kontourai/station --body github
```

Check which runner a job got by the runner name at the top of its log. The
switch affects new workflow runs. On 2026-12-23 a merge run that started before
a switch kept GitHub's runners even for the jobs it created afterwards. GitHub
documents that a rerun keeps the original event's commit, so start a new run
instead: push, turn auto-merge off and on, or let the merge queue build a new
group. A provider that runs out of paid or free minutes may fail jobs instead of
passing them to GitHub, so switch back before that happens.

A provider's image is not GitHub's. A job must install what it uses, such as a
default Rust toolchain. Depot's machines also carry an AWS identity, so the
browser suites start Station with `AWS_EC2_METADATA_DISABLED=true`; otherwise
a Bedrock connection finds that identity and is refused.

These jobs name a GitHub-hosted image directly and ignore the switch:

- Jobs that publish to npm. npm trusted publishing does not accept runners
  GitHub does not host.
- Jobs that attest an artifact. GitHub certifies a provider's runner as
  self-hosted, and Station's verifiers pass `--deny-self-hosted-runners`.
- The Linux portable archives and `node-pty` prebuilds, which build on Ubuntu
  22.04 to keep their glibc floor low, and the Intel macOS archive, because
  the providers' Macs are Apple silicon.
- TestFlight builds, which need the reviewed Xcode 27 image. The TestFlight
  upload runs on GitHub's Linux image, because it attests the uploaded app.
- The Seatbelt kernel checks, because Blacksmith's Mac image prints an extra
  line that those tests read as output.
- The full test run behind `Main: Qualification` and releases.
  Some process and network tests depend on the machine: on Depot `lsof` prints a
  warning they read as an unclean result.
- The cold Home measurement on `main` (`Main cold Home start`). It runs after a
  landing, so no pull request waits for it.
- The secret scan, whose shared workflow treats every self-hosted runner as a
  physical host that needs a capacity lease.

Short helper jobs, such as the status publishers and the jobs that decide what a
pull request needs, name `ubuntu-24.04` as their GitHub image. At busy times
GitHub hands out `ubuntu-22.04` more slowly, and a late status holds back a
finished pull request. Jobs that build for shipping stay on Ubuntu 22.04.

[`scripts/lib/ci-runners.mjs`](../../scripts/lib/ci-runners.mjs) lists the
reviewed images. `npm run gate:workflows` refuses any other provider image, a
Blacksmith action that is not pinned to its reviewed commit, and a job that
publishes or attests from a provider. It also keeps Blacksmith's checkout,
which reads a git mirror that pull-request jobs can write, out of jobs that hold
write access, release software or run fork code. Keep **Branch Protection for
sticky disks** on in Blacksmith's dashboard as well: it limits who can change
that mirror to jobs on the default branch.

## Label contract

The proposed partition, if Linux fast feedback returns to that physical host,
uses two independent Linux listeners:

| Listener purpose | Required custom labels | Must not carry |
| --- | --- | --- |
| Fast feedback | `fast-feedback` | `kontour-linux`, `heavy-host`, `docker`, `playwright`, `android-kvm` |
| Heavy host work | `kontour-linux`, `heavy-host`, plus its real capabilities such as `docker`, `playwright`, and `android-kvm` | `fast-feedback` |

Both listeners retain GitHub's default `self-hosted`, `Linux`, and `X64`
labels. Keep the existing native Windows listener and its `kontour-windows` /
`native` routing unchanged.

The [container smoke workflow](../../.github/workflows/container-smoke.yml)
runs on an Ubuntu VM with job-isolated Docker and repo-pinned Chromium. Only
`ci-extended.yml` and `recover-terminal-capacity-owner.yml` still request the
heavy Linux fleet labels. Remaining native Windows jobs request the hardware labels
(`kontour-windows`, `native`) and still
take a physical-host lease. If a Linux job is reintroduced on this host, route
only `ci.yml`'s `fast-checks` to `fast-feedback` and every other leased Linux
job to `heavy-host`. The lease is still required: the two listeners may run a
4-unit fast lane and a 6-unit heavy lane together, but never work that exceeds
the host's 10-unit budget.

## Safe rollout

This is an operator rollout plan, not a record that listeners were reconfigured
or tested. Inspect current runner inventory before any change.

1. Drain or disable the affected Linux listeners before changing their labels;
   do not relabel a listener while it runs a job.
2. Register or reconfigure exactly one fast listener and one heavy listener
   with the contract above, then verify their labels in GitHub's runner list.
3. Merge the workflow routing only after both listeners are online. Dispatch
   `PR: CI` and a representative heavy workflow; confirm `fast-checks` is assigned
   to the fast listener and the heavy job to the heavy listener.
4. Keep the physical-host capacity action enabled and inspect its lease output.
   Label partition prevents listener starvation; it does not replace resource
   accounting for CPU, Docker, browsers, KVM, or disk.

For another repository, add both labels to that repository's workflow-label
allowlist and a deterministic policy test. Do not merely document the labels:
assert that the fast lane has `fast-feedback` and no shared heavy label, that
every other persistent Linux job has an exclusive routing label, and that each
capacity-leased Linux job has `heavy-host` and no fast label. Reusable workflow
callers must pass a literal JSON label array; dynamic expressions make routing
uninspectable and must fail closed.
