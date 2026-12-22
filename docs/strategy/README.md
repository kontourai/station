# Station Strategy

> **For AI agents:** Read [constitution.md](constitution.md) for durable identity
> and [AGENTS.md](../../AGENTS.md) for current execution rules. Query GitHub
> issues and pull requests before selecting work; this directory is not a live
> backlog.

> **For humans:** This directory contains Station's durable strategy — what it
> is, what makes it different, and how work ships. Live state (issues,
> priorities, ownership) belongs in GitHub, not here.

---

## Documents

| Document | Purpose | When to read |
|----------|---------|-------------|
| [constitution.md](constitution.md) | Project identity, core beliefs, non-negotiables | First. Always. |
| [differentiators.md](differentiators.md) | Durable differentiation and proof boundaries | When evaluating features or positioning |
| [kontour-integration-surface.md](kontour-integration-surface.md) | Verified public contracts of the Kontour products Station consumes | Before implementing against any `@kontourai/*` package |
| [local-merge-readiness.md](local-merge-readiness.md) | Historical CI-outage evidence policy | When investigating that period; use root AGENTS.md and the testing guide for current delivery |
| [multi-agent-delivery-protocol.md](multi-agent-delivery-protocol.md) | How agents deliver into this repo (layered review, fault injection, batch merges) | Before delivering a substantive change |
| [daily-driver-qualification.md](daily-driver-qualification.md) | The per-engine daily-driver qualification matrix, run weekly by the `daily-driver.yml` workflow: what it measures, how to run it, what it proves | Before running or changing `dogfood:daily-driver:*` |
| [dogfood/first-run-ritual.md](dogfood/first-run-ritual.md) | The 15-minute fresh-home tour run before each stable release cut | Before cutting a stable release |
| [vision/ai-ui-bridge.md](vision/ai-ui-bridge.md) | The AI ↔ UI bridge north star | When working on bridge-related features |
| [acp-extension-upstream-proposal.md](acp-extension-upstream-proposal.md) | Proposed ACP extensions, staged for upstream | When touching ACP integration surface |
| [station-delivery-retirement.md](station-delivery-retirement.md) | Why the internal `station-delivery` Flow definition was retired and how its old runs still render | When reading old delivery runs or the Flow run route's `flow.definition.retired` refusal |
| [task-experience-composition.md](task-experience-composition.md) | Historical tracer bullet for Direct, Deliver, Learn and Operate Task experiences | When working on optional Task experiences |

## How These Docs Work

- **Anyone can update** (AI or human) — except `constitution.md`, which requires
  human approval.
- **Note your reasoning** — when changing strategy, briefly explain why.
- **Keep it honest** — if a durable claim no longer matches reality, update the
  owning document.
- **Keep live state out** — issue status, assignees, priority, and merge state
  belong in GitHub, not in a strategy snapshot.

## For AI Agents: Quick Start

```
1. Read constitution.md     → Understand identity and constraints
2. Read AGENTS.md (root)    → Technical conventions and CI gates
3. Query GitHub             → Find current, unclaimed work
4. Recheck worktrees/processes → Avoid overlapping an active lane
5. Create a branch, implement, verify, and report exact evidence
```
