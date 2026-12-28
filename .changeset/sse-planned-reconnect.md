---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A Station stream can end on purpose so that its caller is decided afresh. Its last frame is `station:reconnect` (`SSE_PLANNED_RECONNECT_EVENT`, with `plannedReconnectDelayMs` to read its `{ "afterMs": n }`). `fetchSSE` keeps that frame from `onMessage`, calls neither `onError` nor `onRetry` when the stream then ends, waits the requested delay (at most 10 seconds) and reconnects from the same `Last-Event-ID` with its backoff untouched.
