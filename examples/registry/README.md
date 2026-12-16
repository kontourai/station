# Example Registry Manifest

This directory holds the default registry and the fuller checkout catalog. The Registry
marketplace can also connect this manifest as an additional source through
**Add source**, using its absolute path on the host; Station recognizes it as
a Station manifest from its content.
Its entries still use the existing plugin preview, consent and installation
transaction. Source labels and author metadata do not establish verified
publisher identity or execution qualification.

- **`default.json` is the one that ships as a default.** When `registryUrl` is
  unset and the bundled file is present, Station uses this local catalog.
  Its plugin entries have no declared package dependencies or host build commands;
  that does not remove installation review, runtime prerequisites or permission
  grants. Missing bundled files yield no fallback registry.
- **`manifest.json` is the fuller catalog**, adding the examples that pull npm
  dependencies (`enterprise-layout`, `survey-review-workbench`,
  `fieldwork-review`). Point `registryUrl` at it to expose those too.
- Relative `source` values resolve from this directory, so both are reproducible
  from any checkout.
- Prebuilt server archives and desktop resources stage `default.json` with its
  declared local plugin and integration targets. The builder copies tracked
  source files, including Skill references and notices, and excludes untracked
  build-host files. The fuller `manifest.json` remains a checkout/source-archive
  catalog; it is not part of that prebuilt default.
- `npm run proof:registry-manifest` validates `manifest.json` through both the
  server registry provider and the CLI registry resolver.
  `src-server/providers/registries/__tests__/default-registry.test.ts` holds
  `default.json` to its stricter contract: every source resolves, no listed
  plugin declares dependencies or a host `build` command, and it stays a subset
  of `manifest.json` so the two cannot drift apart.

The [Kontour AI snapshot](kontour.json) ships alongside the six local examples
in `default.json`. Its six illustrated listings point at versioned external
packages. Browse them without downloading code. Use **Show examples** in
**Apps → Discover** to include the local tutorials, or select **Station** to
see them alone. A configured `registryUrl` replaces both catalogs.

For desktop resources and portable server archives, the
[package selection](optional-packages.json) pins Project Board for offline
installation. The [build step](../../scripts/lib/optional-plugin-packages.mjs)
downloads the package and its Sigstore bundle from the
[public release](https://github.com/kontourai/station-plugins/releases/tag/project-board-release-v1.0.0).
It checks the SHA-256 digest, signing workflow and tag, package files,
identity, capabilities and permissions before pointing the staged listing at
a local directory. A missing or invalid release fails packaging. Source
checkouts retain the Git tag.

This selection grants no permissions. Installation still requires review.
Keep the built-in Board until owner review of the distribution lock and a
safe migration are in place. High-risk permissions and additional access
beyond a reviewed lock require separate consent.

The checkout [engineering example](../matt-pocock-engineering/README.md)
remains in the fuller catalog for development. Releases offer Engineering
Toolkit from [station-plugins](https://github.com/kontourai/station-plugins)
under the same package ID. Existing installs require a separate review before
replacement. See [setup and release checks](../../docs/guides/plugins.md#kontour-ai).

The [starter integrations](integrations/README.md) add public web search,
library and Microsoft documentation, local Lightpanda browsing and local
document conversion. Hosted queries go to the named provider; local runtimes
require separate installation. The guide records setup, executed provider
probes and remaining qualification, and explains how public registries can
supply the wider catalog without maintaining an exhaustive vendor list here.

## Scope

This is the reproducible local fixture proof on which Phase 2 was closed. It is
not evidence that a registry has been published at a stable URL. Hosted
publication is separate distribution work and requires its own provider/CLI
verification.

## Local Use

```bash
./station registry ./examples/registry/manifest.json
./station registry
```

Read `plugins[].id` in `manifest.json` for the current fixture entries.
The CLI's `registry install <id>` submits no preview consent; executable or
lifecycle-bearing entries are refused by the installer. [#2809](https://github.com/kontourai/station/issues/2809)
tracks that caller. For now use Apps › Discover's reviewed preview flow, or
`./station plugin install ./examples/demo-layout` for the supported local
target. Setting a local CLI catalog does not configure an unrelated remote host.
