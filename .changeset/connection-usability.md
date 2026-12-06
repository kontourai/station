---
"@kontourai/station-contracts": minor
---

Add `@kontourai/station-contracts/connection-usability`: `isConnectionUsable` and `connectionUnusableReason` say whether a saved model connection has the settings it needs to be used (an OpenAI-compatible connection needs a server URL), and `CONNECTION_NO_ADDRESS_MESSAGE` is the sentence that says what is missing. The save refusal, the runtime capability lookups, the Knowledge search model and the Providers pickers all ask this one place, so a record saved before addresses were required can no longer be chosen for work.
