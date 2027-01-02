# Dogfood reconcile test architecture

The six `station-dogfood-reconcile*.test.ts` files remain the physical Vitest
shards. `station-dogfood-reconcile.shared.ts` is their lazy dispatcher: a
focused shard imports only its behavior modules.

Behavior files own scenarios by contract rather than by shared setup:

- promotion policy and failure handling
- legacy adoption, its real CLI boundary, and adoption authority
- runtime recovery and supervision
- installer transactions and static/LaunchAgent rollback
- lifecycle locking
- the cutover matrix

`fixture.ts` is the only shared test capability layer. Keep filesystem cleanup,
command recording/stubs, state readers, and fixed identities there. Prefer a
small behavior-local helper when an abstraction is not shared across contracts;
do not turn the harness into a generic reconciliation DSL.

The 37 cutover cases and three LaunchAgent rollback cases run the installer
with real zsh on macOS and Linux. macOS uses native `plutil`. Linux needs
Python 3 for `plistlib` to validate and convert property lists. Both hosts use
controlled commands for launchd, network state and listener discovery.
