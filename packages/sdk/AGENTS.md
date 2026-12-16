# SDK scope

Read [the SDK reference](../../docs/reference/sdk.md) for the public tutorial and API surface. Plugins consume stable SDK exports; never import Station app internals. Keep public type and behavior changes documented in the canonical SDK reference rather than duplicating tutorial prose here.

When changing the [package export map](package.json), update the paths and count in the [SDK export audit](../../docs/design/extensibility-audit.md#sdk-export-audit). Run `npm run test:focused -- packages/sdk/src/__tests__/extensibility-inventory-contract.test.ts` from the repository root.

Include affected consumer tests in SDK evidence.

When testing cancellation or stream/query races, assert both the canonical cache and the waiting caller's result. Swallowing the rejected promise can hide a caller left in an unresolved state even when the cache is correct. Include a control that keeps cancellation or lost authority observable when no authoritative replacement arrives.
