---
---

Station core only. A Station-engine Agent that is bound to a model provider (`execution.modelConnectionId`) now runs its turns on that provider when the turn names a model, as the connections guide says and as the readiness check already assumed. Before, the turn ignored the binding and used the Project's default, then Station's default, then the only enabled provider: with several providers on and no default, an Agent that looked ready failed with "Multiple enabled LLM provider connections require an application default", and with a default set, the turn ran on the default provider instead of the bound one.

What changes for a setup that works today: an Agent bound to one provider while a different default is set now runs on the bound provider, with that provider's key, cost and models. Check the bound provider is the one you want billed. A direct chat that names a model with no provider takes the same binding. A binding to a provider that is turned off, removed, not a chat provider or missing its server URL is refused in words that name the Agent's provider; the turn never falls back to a default provider, and an Agent bound to a provider missing its server URL is no longer reported ready. An Agent with no binding behaves as before.

Part of #5477.
