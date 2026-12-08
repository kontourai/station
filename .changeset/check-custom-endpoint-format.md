---
"@kontourai/station-contracts": minor
---

Add `ProviderApiFormat` and `ProviderFormatAnswer`, and an optional `formats` on `ConnectionPreSaveCheck`. A pre-save check of an OpenAI-compatible address whose `config.apiFormat` is `"detect"` now reports which of the Chat Completions, Responses and Messages formats the address answers, by sending each route (the one the engine uses) one empty request and a request to a path that cannot exist, and accepting only the protocol's own validation error. Naming `"anthropic"` checks Anthropic's model list and Messages route. An OpenAI-compatible save or check refuses an `apiFormat` other than `detect`, `openai` or `anthropic`.
