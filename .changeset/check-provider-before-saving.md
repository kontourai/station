---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Add a check for a provider before it is saved. `POST /api/connections/check` answers what a check of a key and an address saw without storing the provider, and the SDK gains `useCheckModelConnectionMutation` (with an `AbortSignal`) and `ConnectionCheckUnsupportedError` for a host that does not have the route. The contracts gain `ConnectionPreSaveCheck` and an optional `sizeBytes` on `ModelOption`. The route is the Station operator's alone, refuses link-local and cloud metadata addresses, never follows a redirect and never uses a saved key; a saved key now also stays bound to the address it was saved for, compared with a case-insensitive scheme and host and a case-sensitive path and query. A catalogue entry that carries the key is dropped from the check, the saved record and the inventory, and the key-bearing check and save mutations are evicted from the cache once they settle.
