# Explore the Station HTTP API

Choose **More → Open API docs** in the [desktop tray](../guides/desktop-tray.md)
to sign in to the local Station in your browser. The tray follows the local
server even when the app is showing a remote Station. For a different server,
check the selected target in the [CLI reference](cli.md) and use that
server's own API origin and credentials.

## Find your first request

1. Open **server** and read `GET /api/system/identity`. Compare the instance
   name and revision with the target you expected. The boot ID changes on
   restart. A 503 means Station could not provide a complete identity.
2. Under **agents**, use `GET /agents` to find agent slugs. For engine
   availability and suggested fixes, use `GET /api/agents`.
3. Filter by a topic such as **sessions**, **fleet and remote work** or
   **people and sharing**. Expand an operation to see its access requirements.
   **Try it out** sends a real request to that Station. A write can affect
   everyone who uses the server.
4. To check a direct connection with **Station Fleet** enabled, open **fleet
   and remote work** and run `GET /api/environments/peers`. Copy one entry’s
   `environmentId` and `updatedAt` into `GET /api/environments/peers/readiness`.
   Read `data.readiness.status` to see whether that Station answered. A 200
   means the check ran. The peer can still be unreachable or read-only.

## Choose a reference

- The authenticated `/doc` response includes a reviewed operation only when
  this server mounts the same HTTP method and path. Start with **server**
  for identity, health and update state. **projects** includes Task lists and review.
  Find rooms under **people and sharing**, and delegations and peers under
  **fleet and remote work**.
- Station keeps launcher sign-in, device enrollment, peer-only exchanges,
  framework internals and command effect recovery out of this explorer.
  The [plugin command effects protocol](api.md#plugin-command-effects) still
  serves the browser and SDK. An operation's absence here says nothing
  about whether a handler exists or a client uses it.
- Swagger UI at `/ui` loads that document from the same origin. It needs
  access to the pinned Swagger UI assets on jsDelivr. When
  `NODE_ENV=production`, the tray opens the JSON document directly and
  Station leaves Swagger UI disabled.
- The [checked-in OpenAPI document](openapi.json) is a selected subset.
  [The generator](../../scripts/generate-openapi.ts) and
  [the server](../../src-server/openapi/runtime.ts) share the same
  [operation definitions](../../src-server/openapi/spec.ts). Regenerate the
  file with `npm run generate:openapi` after editing those definitions.

A listing does not grant access. The [authorization rules](../../src-server/security/pairing-route-scopes.ts)
give the pairing scope or separate authentication requirement. The handler
can also enforce locality, membership, deployment policy or a feature preview.
A 401 calls for sign-in. On 403, check the grant and [server policy](config.md).
A 404 can mean an absent resource, a hidden resource or an older server.
