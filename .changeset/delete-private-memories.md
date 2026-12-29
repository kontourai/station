---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

You can remove a selected private memory from Station. Existing chats,
backups and a connected Neo4j graph can still hold copies.
On the client returned by `createPrivateMemoryClient`, `deletion(proposalId)`
returns a `MemoryDeletionPreview` showing what else goes and what stays. Call
`remove(proposalId, revision)` on the same client to confirm.

`GET /api/knowledge/memory/erasure-preview` is gone: use
`GET /api/knowledge/memory/proposals/:id/deletion`.
`KnowledgeIndexProvider.removeByRecord` now returns whether what it removed is
out of the index file.
