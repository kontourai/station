---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Check a proxy's request format before an engine is routed through it. `POST /api/connections/:id/formats` asks a saved OpenAI-compatible provider which of the Chat Completions, Responses and Messages formats its address answers, and the provider's check evidence (`ConnectionCheckEvidence`) carries the answer as `formats` and `formatsCheckedAt` for that exact configuration. The SDK gains `useCheckProviderFormatsMutation`. Contracts gain `ENGINE_PROXY_FORMAT`, the format Claude Code and Codex each need. A save that routes Claude Code or Codex to a proxy is refused, before anything is written, when the proxy does not answer that engine's format or cannot be asked (`code: "engine_proxy_format_unanswered"` or `"engine_proxy_format_unconfirmed"`, each with a fixed sentence).
