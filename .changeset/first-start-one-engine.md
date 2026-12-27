---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

An engine that refuses its sign-in is one attention item for the person who runs
the Station: `signInNeeded` and `engineName` on `SessionFailedAttentionItem`,
counted by `isNeedsYouAttentionItem` but for no Project. A Project's chat defaults
carry the Agent the person last used there (`lastAgent`). A failed engine add names
the saved connection (`connectionId`), so a caller can offer its sign-in.
