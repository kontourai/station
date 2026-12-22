---
'@kontourai/station-sdk': minor
---

Breaking: `sendMessage` and `streamMessage` now call Station's own routes in
place of the framework's `/agents/:id/text` and `/agents/:id/stream`.

`sendMessage` posts `{ input, model? }` to `POST /agents/:slug/invoke` and
resolves with `SendMessageResult` (`{ text, runId? }`) rather than the
framework's raw JSON. `SendMessageOptions` keeps only `model`: that route runs
one turn with no conversation, so `conversationId`, `userId` and `attachments`
are gone. Its failures match `invokeAgent`'s, including
`NativeInvocationIndeterminateError` when work may have started.

`streamMessage` posts one turn to `POST /api/agents/:slug/chat` and resolves
with `StreamMessageResult` (`{ text, conversationId?, clientTurnId?,
finishReason? }`) once Station sends `[DONE]`. `onChunk` now receives each
reply text delta rather than raw transport chunks, and `onComplete` receives
the result. `attachments` now take `ChatAttachmentInput` (`{ data, type }`). A
refused request rejects with `ChatHttpError`. An `error` frame, a malformed
frame, or a body that ends before `[DONE]` rejects with the new
`StreamMessageError`. `SendMessageOptions`, `SendMessageResult`,
`StreamMessageOptions` and `StreamMessageResult` are now exported from the
root.
