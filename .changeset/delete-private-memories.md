---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Private memories can be deleted for good. `createPrivateMemoryClient` has
`deletion(proposalId)`, which says what else goes and what stays, and
`remove(proposalId, revision)`, which deletes. `MemoryDeletionPreview` is the
answer to the first.

`GET /api/knowledge/memory/erasure-preview` is gone: use
`GET /api/knowledge/memory/proposals/:id/deletion`.
`KnowledgeIndexProvider.removeByRecord` now returns whether what it removed is
out of the index file.
