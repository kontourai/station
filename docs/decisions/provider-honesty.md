---
status: current
subject: Identify as Station and use official provider interfaces
decided: 2026-11-28
evidence:
  - kind: doc
    ref: src-server/provider-handshakes.ts
  - kind: doc
    ref: src-server/providers/__tests__/provider-honesty.test.ts
  - kind: doc
    ref: src-server/providers/auth/claude-auth.ts
  - kind: doc
    ref: src-server/services/connections/credential-usage.ts
  - kind: doc
    ref: src-server/routes/connections/app-home.ts
---

# Provider honesty

## Decision

- Station identifies itself as `station` in engine and Station Control
  handshakes. Its native Station Control tools identify as `station-agent`.
- Station uses official engine CLIs and SDKs and documented endpoints by
  default. The two disclosed allowance reads below are the only private API
  exceptions. Private quota, usage and model-unlock APIs are otherwise out of
  bounds.
- Station reads credentials managed by another product for sign-in status and
  for the two opt-in allowance reads below. Station never logs or hashes those
  credentials or sends them to any other destination.
- When an official interface supplies no usage reading, Station reports the
  value as unknown. Local activity receipts describe observed Station activity
  and have their own coverage.
- Station documentation leaves interpretation of provider terms to the provider
  and the account holder. A working integration conveys no permission.

## Existing credential boundaries

The Claude macOS sign-in check needs the selected Keychain entry's content.
An entry can exist with malformed JSON or without any OAuth token, and that
case must stay unknown. The credential-profile route also needs a status
without spawning Claude, which can write to its config directory. The status
check requests the secret only for that selected namespace, parses it locally,
and returns a status. The namespace hash uses the config-directory path.

The confined Claude launch check reads its selected config file to establish
whether the confined engine can sign in. The sandbox path policy names
credential files to block access outside the selected config. The app-home
profile copy is a separate, explicit opt-in local copy for use by the same
engine. Station CLI profile credentials and operator-specified Datum repair
secrets have their own Keychain owners and are outside engine sign-in detection.

## Provider allowance exceptions

**Show allowance from Anthropic** and **Show allowance from OpenAI** are off
for each account until the operator accepts that account's notice. Agents may
read the choice. Only the operator may change it, and the receipt stores the
accepted notice revision. Missing or stale receipts leave the feature off.

The only recipients of the borrowed sign-in tokens are:

- Claude Code → `https://api.anthropic.com/api/oauth/usage`
- Codex → `https://chatgpt.com/backend-api/wham/usage`

The allowance reader alone owns these URLs. It checks the receipt before
reading credentials and again before sending. It sends `User-Agent: Station`
and refuses redirects. The stored account binding derives from config-home
and profile identifiers. It contains no token material.

While the choice is off, the account page uses the official Codex app-server
or Muse serve quota probe for the selected account. Selecting the default
account bypasses active-profile fallback. A failed account resolution or a
response without quota windows leaves limits unknown.
