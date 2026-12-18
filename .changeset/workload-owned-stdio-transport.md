---
'@kontourai/station-shared': patch
'@kontourai/station-contracts': patch
---

Add `createWorkloadOwnedStdioTransport` to `@kontourai/station-shared/mcp`. It
starts a stdio tool server with the same secure-argument handling as the
managed launch, for a caller that owns the child's workload itself. A
`${NAME}` argument resolves from the given secure fields only at spawn time,
and the transport's parameters keep the placeholder. These refusals throw
before any workload is prepared or child started:

- `UnsavedToolServerSecureFieldError`: an argument names a field the
  definition lists in `requiredEnvNames` but never saved.
- `ToolServerArgumentClassificationError`: the argument list cannot be
  verified.
- `MissingToolServerArgumentValueError`: a secure field has no value.

A failed spawn's error carries no argv. The returned `launch` is the prepared
workload, which the caller retires with `ownWorkloadTransport`.

The managed stdio launch now throws `UnsavedToolServerSecureFieldError` for
the unsaved required field case, with the same message as before.
`@kontourai/station-contracts/tool-server-arguments` exports that message as
`UNSAVED_TOOL_SERVER_SECURE_FIELD`.
