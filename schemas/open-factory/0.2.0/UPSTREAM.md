# Open Factory Spec 0.2.0 schemas (vendored)

These files are unmodified copies from
[warpdotdev/open-factory-spec](https://github.com/warpdotdev/open-factory-spec)
at commit
[`b1eb020dfc8de1c475c6bfdc8d2a9b6274370785`](https://github.com/warpdotdev/open-factory-spec/tree/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785),
the revision of
[SPEC.md](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md)
that the repository's `factory.yaml` targets.
[`scripts/open-factory-review.mjs`](../../../scripts/open-factory-review.mjs)
validates the Factory files against them offline.

| File | Upstream path | Git blob | SHA-256 |
| --- | --- | --- | --- |
| `common.schema.json` | `schemas/common.schema.json` | `7fc78f991ec2b597cd8fd6ce1bc9bac2c772c13b` | `46faa1865fd5e493d53fa291c92b37a7a9a7a896f385669113e72e930696e12b` |
| `factory.schema.json` | `schemas/factory.schema.json` | `abc75f36506aff40277efbf1ec08c17132cc7190` | `22289c9635e508a0ba903f874441e344ada3ea1d974c027f8b63d61da2a2ec4d` |
| `worker.schema.json` | `schemas/worker.schema.json` | `e3a1e4e1bb1bbcac15f52502db9eebb889c1f6fa` | `22eedc037b23962d0a9cba5c6f4808b8d9f225da9e639e05b8abc77bfe822739` |
| `LICENSE` | `LICENSE` | `a279af8db574102f4cf33648c1f8fa8095cf2fd7` | n/a |

The schemas are licensed under the MIT License, Copyright (c) 2026 Warp; see
[`LICENSE`](LICENSE).

## Scope

Only the schemas the change review needs are vendored. The script refuses
automations, runners, webhooks, scorers, benchmarks, skills and stage files
rather than validating them, so their upstream schemas are not copied here.
Warp's runtime examples use a separate `v1alpha1` schema, which these files do
not cover.

## Update

Do not edit these files. To move to another revision, replace them with the
upstream bytes at that commit, update this table and `PINNED_SCHEMAS` in
`scripts/open-factory-review.mjs`, then run
`npm run test:focused -- scripts/__tests__/open-factory-review.test.ts`. The
script refuses to validate when a file's Git blob id differs from its pin.
