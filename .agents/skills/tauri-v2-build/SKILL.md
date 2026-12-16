---
name: tauri-v2-build
description: Review Tauri releases for Station or build, debug, and verify its desktop, Android, and iOS shells. Use for native adapters, IPC, permissions, WebViews, lifecycle, and packaging. Skip browser-only work.
---

# Station native shells

Follow the root and scoped AGENTS.md files for setup, gates, and delivery. After `npm run dependencies:ci`, run `npm run tauri:context -- --platform <platform>` for `macos`, `windows`, `linux`, `android`, `ios`, or `all`. For versions and merged platform settings use `node scripts/tauri-context.mjs --platform <platform> --json`. Check channel and CLI overrides separately. Resolve or disclose failed and skipped probes and relevant findings.

## Review upstream changes

- Compare the [Tauri](https://github.com/tauri-apps/tauri/releases), [plugin](https://github.com/tauri-apps/plugins-workspace/releases), and [Wry](https://github.com/tauri-apps/wry/releases) release notes and advisories with Station’s resolved versions. Separate stable releases from prereleases. Use `npm run tauri:docs -- --list-topics` and `npm run tauri:docs -- --topic <topic>` for a specific API question.
- Check `src-desktop/Cargo.lock` for transitive versions, including Wry and Tao. Look for exact pins in `src-desktop/plugins/*/Cargo.toml` as well as the shell. Check Rust and JS plugin versions separately.
- For a proposed version set, try `cargo update --dry-run` against candidate manifests in a disposable copy. Include optional test plugins in the analysis. They can block resolution even when disabled.
- Trace each change to a Station caller, enabled feature, or build target. Distinguish existing exposure from opt-in ideas. For a release review, report the affected paths and the checks an upgrade would need.

## Change and verify a shell

- Keep Tauri imports and platform detection in the reviewed adapters under `src-ui/src/platform/native/`. Mirror or generate Rust command and event contracts and validate IPC responses at runtime.
- Keep domain logic independently testable. Move blocking work off the main thread with `tauri::async_runtime::spawn_blocking` and avoid panics across mobile IPC.
- Review capabilities and CSP as permission changes. Keep grants platform-specific and test their exact scope.
- Make Android and Apple project changes in the owning config, template, or generation script. Verify regeneration preserves them.
- Use [native shell verification](../../../docs/guides/native-shell-verification.md) for inspection and [platform proof](references/platform-proof.md) for evidence levels and automation safeguards. Check shell behavior in a real WebView and lifecycle, credentials, pairing, and notifications on physical devices.
- Identify the revision, configuration, artifact, host, device, and interaction exercised. Mark untested claims `NOT_VERIFIED`. Report signing and store acceptance separately.
