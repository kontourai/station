---
'@kontourai/station-sdk': minor
---

`listPlugins` rows carry `changeInterrupted: true` when Station ended partway
through removing or updating a plugin. The plugin stays off until it is removed
or installed again from its retained code. Where Station cannot prove that, the row
carries `changeUnconfirmed`, and the operator confirms it with the new
`confirmInterruptedPluginChange`. A removal that fails now leaves the plugin
working instead of stuck, and a plugin whose files were deleted can still be
removed or installed again.
Rows also carry `removalRevision`; passed to `usePluginRemoveMutation` as
`revision`, it keeps an old window from removing a plugin that was installed again.
For the operator, a row carries `filesPutAside`, the folder and size of the earlier files
Station put aside when it changed a plugin with a legacy manifest;
`deletePluginFilesPutAside` deletes them.
