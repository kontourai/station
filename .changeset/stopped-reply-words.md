---
'@kontourai/station-shared': minor
'@kontourai/station-cli': patch
---

A reply that was stopped partway ends with *Canceled*, or a short reason when something else stopped it, instead of the engine's raw word. `station` chat reports it in the same words. `@kontourai/station-shared/runtime-event-projection` exports `stoppedTurnReason` and `TURN_CANCELED_LABEL`.
