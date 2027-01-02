---
status: current
subject: Display recorded MCP app results in chat without granting session actions
decided: 2026-10-17
evidence:
  - kind: adr
    ref: docs/adr/0007-render-mcp-ui-in-an-open-hardened-host.md
---

# MCP app transcript previews

Completed MCP calls may mount the existing hardened web host alongside their
transcript row only when the server's already-open or shipped in-process tool definition declares an
App. A cheap successful-content-envelope and provider-identity filter precedes
membership in a per-server UI-tool catalog, cached for five minutes. App discovery
uses an explicit workspace context, bound once beneath the app's connection
and authority-scoped query providers; outside that workspace boundary it makes
no lookup and keeps ordinary rows. Lazy rows do not import the Connect barrel. The first-run sample deliberately
renders before the app query provider. Eligibility changes keep row ancestry
stable rather than remounting the transcript. Metadata
changes can wait for a stale mount/focus refetch; a reload refreshes membership. Unknown or
disconnected servers produce no membership and no card. History discovery,
resolution and resource reads never start stdio servers. Station Control uses
its shipped definitions and HTML directly, including on a Codex-default install
without a Station-engine client connection. Discovery is a read-tier operation. Static frame mounting does not qualify inventory data publication: the current
runtime composition deliberately returns unavailable for found App projections.
Seeded historical results can verify the shipped view without weakening that
publication boundary. Result `_meta.ui` is
neither required nor authority to mount, retain an envelope or read a URI.

At completion, EventStore overwrites any incoming `mcpAppResourceUri` with a
Station-owned stamp from the already-open or shipped in-process catalog. Only stamped successful MCP
results fitting the existing 24 KiB event bound retain their full envelope in
windows. Ordinary results retain diagnostic previews independent of catalog
lookup timing. Replayed terminals preserve the stored stamp even after
disconnect or declaration changes. The completion and membership readers apply
the same current enabled/disabled-tool/personal-credential policy. This additive optional runtime-event field leaves older readers
compatible. Pre-stamp history whose output was reduced to text stays ordinary.
Rendering rechecks the current catalog and render policy through the hardened
path; this is current-resource semantics, not a historical HTML snapshot.

Codex exposes the required result envelope and canonical identity. Claude-provider
MCP calls cannot mount: summarizeClaudeToolResult stringifies output and raw
`mcp__` names are ambiguous. ACP and managed-engine preservation remain
unqualified. The definition-only demo and seeded transcript establish browser
resource behavior, not real-provider execution.

The iframe sends no Session messages or model context. Station supplies the
recorded input and result and follows the host theme. The bridge refuses App
tool calls, resource reads, messages and links, even while an engine is running.
Native-shell containment restrictions remain in force.

## Trusted preview actions

**Visual reply actions** (a Feature Preview until 2026-12-21) offers **Open
beside** and **Pin to Board** in Station chrome beneath an eligible rendered
App. A Station that still has the switch off keeps the inline preview's
ordinary read-only behavior.
Only clicks on the Station controls reach the pane and Board owners. Its iframe
and bridge receive no action callbacks, write credentials or mutation APIs.

**Open beside** places a read-only tab in the right region when available on the
current Station. Its in-memory placement carries the original execution Session
and completion event reference and is bound to the viewer's Station authority.
The pane reads the occurrence again. A restored tab needs to be reopened from
its original conversation. **Pin to Board** stores the same reference with
provenance from the recorded tool call. The default destination is the bound
Task Board when one resolves and the Session Board otherwise.

Station rechecks the live preview, current in-person operator, Session read
access, Board write scope, and destination binding before writing. The pin
route resolves the exact Station-stamped completion in the source Session.
Board responses omit these widgets for callers who lack access to that Session,
and the read-only preview route checks access again before serving recorded
data. Existing pins stay readable after the preview is turned off. Both saved
placements require the original resource declaration to agree with the current
open catalog, and the hardened renderer still checks the current render grant.
The result is replayed from the bounded history record. Input is available when
the matching start can be recovered from the preceding bounded event window.

The `mcp-app-preview:` widget name prefix is reserved. A downgrade to an older
Board parser can make Boards containing the new `mcpAppPreview` field unreadable.
Remove those pins before downgrading if the older build needs those Boards.

This builds on ADR 0007. Per-message approvals and delivery of App context
remain future work and require their own authenticated occurrence binding.
The [host design](../design/mcp-ui-host.md#transcript-previews) records supported
metadata paths and the remaining capabilities.
