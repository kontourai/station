---
"@kontourai/station-contracts": minor
---

Add `ProviderApiFormat` and `ProviderFormatAnswer`, and an optional `formats` on `ConnectionPreSaveCheck`. A pre-save check of an OpenAI-compatible address whose `config.apiFormat` is `"detect"` now reports which of the Chat Completions, Responses and Messages formats the address answers, by sending each route one empty request and reading only the status. An OpenAI-compatible save or check refuses an `apiFormat` other than `detect`, `openai` or `anthropic`.
