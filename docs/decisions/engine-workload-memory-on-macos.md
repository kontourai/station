---
status: current
subject: Best-effort engine memory recycling on macOS
decided: 2026-11-29
evidence:
  - kind: doc
    ref: src-server/services/infra/workload-resources.ts
  - kind: doc
    ref: src-server/services/orchestration/orchestration-service.ts
  - kind: doc
    ref: docs/guides/development.md
---

# Best-effort engine memory recycling on macOS

Station applies no per-engine process-tree memory ceiling or aggregate workload
memory ceiling on macOS. Linux's systemd and cgroup v2 controls provide both
enforcement and tree accounting. macOS has no equivalent per-user workload
controller that Station can configure for arbitrary provider process trees.

An idle sweep may park a resumable Session based on the resident memory of its
attributed engine process. This sample excludes descendants, and it can be
unavailable when the adapter does not attribute a process to the Session or
the OS cannot identify or measure it. The usual idle timeout still applies.
Parking uses the same checks for active turns, child work, and open requests
on both platforms. See [workload budgets](../guides/development.md#linux-service-workload-budgets).
