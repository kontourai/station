---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A unified search result may carry an optional `provider`, the forge of the
linked pull request a chat result matched (`github` or `gitlab`), so a client
can name it a pull or a merge request. Station's linked pull request search
sets it; other providers and older Stations leave it out. The SDK's search
client accepts the field as text. An SDK older than this release rejects a
response that carries it.
