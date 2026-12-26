# Native scope

Read [native shell verification](../docs/guides/native-shell-verification.md) and the relevant platform guide before changing desktop code. Preserve desktop ownership boundaries and Windows-safe process behavior. Native/device proof is separate from unit evidence; do not report it as verified without the physical identity, listener, service, and interaction evidence the guide requires.

Phones compile much of `src-desktop/src` too, and desktop tests can't see a mistake there. After changing a `.rs` file, run `npm run check:mobile-compile` before pushing. It checks iOS and Android and names any target it could not check.
