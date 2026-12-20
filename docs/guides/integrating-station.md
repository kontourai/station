# Integrating Station into your company or project

This guide routes teams building with Station to public contracts and reusable
operating instructions. It also records the intended hosted integration path.
**The multi-tenant SaaS path below is a delivery target, not an available
PostgreSQL adapter, cloud deployment recipe, or service-level commitment.**
The [deployment guide](deployment.md) owns supported deployment behavior;
[source and tests](../architecture/module-map.md) own implementation truth.

Read this page in two parts: the first table routes to existing public
interfaces; the hosted architecture, AWS sizing, and managed-offering sections
record design direction and delivery requirements. They are not an inventory
of shipped adapters or a current price quote. The
[hosted persistence boundary](../../src-server/runtime/bootstrap/hosted-persistence-boundary.ts)
checks private local home/database ownership and filesystem permissions; it
does not turn the default local stores into tenant-safe PostgreSQL repositories.

## Project sources

Project **Sources** composes repository bindings, canonical document stores and
experimental read-only S3 prefixes without turning every source into an
execution directory. Each source keeps its own admission and readiness state.
S3 is default-off pending real AWS acceptance; explicit Project sharing of a
host AWS profile is separate from principal-owned connected-tool credentials.
See [Knowledge sources](knowledge.md#project-files--folder-and-repositories) for the current
workflow and [the source API](../reference/api.md#experimental-project-s3-sources)
for bounded S3 reads.

## Start with one useful integration

Choose a concrete outcome, such as presenting a project's agent work in your
application or adding a tool to a Station workspace. Keep your application's
business rules in your application and use a documented Station boundary.

| Your task | Start here | Evidence to retain |
| --- | --- | --- |
| Call Station from another application | [API reference](../reference/api.md), [SDK reference](../reference/sdk.md), [contracts](../reference/contracts.md) | Exact client/server versions, authenticated request, expected result, and a refused unauthorized request |
| Read and control conversations from a local MCP app | [Local conversation server](../reference/cli.md#local-conversation-server) | Pair a dedicated device, verify read access, optionally grant Delegation, then remove the device to disconnect. |
| Let an existing local MCP client use selected Station tools | [External-client setup recipe](../reference/session-api.md#external-clients-using-station-tools), [`mcp-clients` CLI](../reference/cli.md#mcp-clients) | File-proven personal-host operator setup, explicit tools and expiry, authorized read or mutation, wrong-Project refusal, and confirmed revocation |
| Define and execute Agents from code | [Agent development](agent-development.md), [headless example](../../examples/headless-agent/README.md) | Public headless bundle, authorized execution, refused unauthorized request, observed lifecycle and uncertainty |
| Add a workspace experience or tool | [Build your first plugin](build-your-first-plugin.md), [plugin guide](plugins.md) | Installed example, declared permissions, successful use, revocation, and removal behavior |
| Automate an operator workflow | [CLI reference](../reference/cli.md) | Exact command, exit status, retry behavior, and redacted output |
| Supply deployment account authentication | [Authentication adapters](deployment-authentication.md) | Exact provider contract, current session verification, refusal and revocation evidence; Project membership remains separate |
| Receive disclosed Full product observations | [Usage telemetry](../reference/usage-telemetry.md), [standalone receiver](../../packages/telemetry-broker/README.md) | Exact sender/receiver revisions, explicit disclosure and source provisioning, matching commit/replay receipts, outage and storage boundaries; personal accounting and OTel remain separate |
| Run a private environment | [Deployment](deployment.md), [private-cloud design](../design/private-cloud-environment.md) | Runtime identity, persistence across replacement, and restore evidence for your environment |
| Build or extend Station | [Development](development.md), [example catalog](../../examples/README.md), [testing](testing.md) | Focused executable example and relevant checks |

Use the selected reference's actual authentication and configuration contract.
Do not invent a generic API key or infer supported methods from internal code.
Examples should run with your own project, provider, domain, and credentials;
Kontour infrastructure must not be an undocumented prerequisite. Keep secrets
in the documented secret mechanism, never in examples, images, or screenshots.

The external-client recipe exposes only selected Station tools over loopback.
It does not move the client's execution into Station or give it a bound browser
identity. It is separate from configuring Station to consume another MCP server.
The setup surface requires a recorded operator-owned Session and current Project
identity; that Session need not have a running engine. Its scoped bearer expires
and is lost on Station restart. The recipe records platform and live-qualification
limits; source availability does not establish a published client/server pair.

## Show a private report in a plugin

For a read-only JSON report, run an OAuth-protected Streamable HTTP MCP
service. Use the [connected app data example](plugins.md#read-a-personal-account-from-an-app)
to connect a personal account. Verify the resource in two accounts and
check that disconnect stops reads before deploying the pane. Keep private
service URLs and provider configuration in your integration.

Company builds can send product counts to their own receiver. Official
builds support an additional operator destination. See the
[receiver and consent rules](../reference/usage-telemetry.md).
Connecting a report grants no collection permission.

## Offline Buzz thread experiment

An embedding host can offer one outbound status link for an explicitly
reviewed Task revision. Station has no built-in Buzz account connection or
operator screen for this experiment. Use an isolated Station home and a
test community. Keep inbound messages, reactions, approvals and execution
out of scope.

### Review and confirm one reply

1. Enable **Plugin operational contributions**, install a version 1
   [channel declaration](plugins.md#operational-source-declarations) and
   grant `chat.channels.register` for the reviewed package digest. Supply a
   [host adapter](../../src-server/services/chat-apps/chat-channel-adapter-registry.ts)
   with `readBuzzThread()`. It must return the current session snapshot,
   channel ID, verified thread root and complete, freshly verified member
   list. Return `undefined` when verification is unavailable. A cached
   channel list cannot establish current access.
2. Authenticate the operator. Link their Station principal to the verified
   Buzz viewer and bind the exact community, channel and thread to the Task's
   Project under that principal. A channel-wide binding is insufficient.
3. On selection, call `runtime.chatApps.reviewBuzzTask(app, readSource)`.
   Have the trusted host read the current principal, Project, Task, selected
   reviewed revision and canonical HTTPS Station origin from authorized
   state on every call. Return `undefined` if authorization or the reviewed
   result is missing. Never take these facts from a client request.
4. Show the returned `review` to the operator, including identity, community,
   channel, root, members, revision and full text. Only call `confirm()` on
   explicit confirmation. If review is unavailable or confirmation is
   refused, check access and the delivery log before starting another review.

The [focused test](../../src-server/services/chat-apps/__tests__/buzz-outbound.test.ts)
uses this exact message with a reserved example origin.

> Reviewed v7 · Open in Station: `<https://station.invalid/tasks/result-1>`

A real [Task link](../../src-ui/src/app-shell/routing.ts) opens the current
Task under [Station access checks](../../src-server/routes/orchestration/tasks.ts).
The label identifies the reviewed revision. Opening the link neither freezes
that revision nor grants access. Everyone in the thread can see the Station
origin, Task ID and revision. The reply excludes transcripts, credentials,
mentions and attachments.

The [core](../../src-server/services/chat-apps/chat-app-core.ts) rechecks the
source, session, audience, identity link, binding and plugin admission on
confirmation. The [reply check](../../src-server/services/chat-apps/buzz-thread.ts)
rejects templates with additional tags, including automatic Agent invocations.
To stop new sends, revoke the identity link, disable the adapter, withdraw
the grant, remove the declaration or turn off the preview. After a package
change, review its new bytes, renew consent and supply the new digest.
Withdrawal cannot recall work already handed to Buzz.

### Interpret the delivery log

Station reserves the adapter, community, channel, thread, Project, Task and
revision together in its database before enqueue. Concurrent confirmations
and later attempts in the same database return `duplicate-delivery` after a
reservation, even after a restart or grant renewal. Separate Station databases
do not share this protection.

- `pending` means Station reserved the reply. A crash can leave it pending
  even if Buzz never saw it.
- `delivered` requires an outbox receipt or verified echo for the matching
  event ID, sender, text and exact thread tags. Station allows the pinned
  outbox's client ID and millisecond tags. An extra destination, mention
  or invocation leaves the outcome unconfirmed even after acknowledgement.
  This check happens after enqueue and cannot recall a changed message.
  A receipt does not establish that a recipient read the message.
- `unconfirmed` means Station could not establish delivery, including after
  a disconnect, transport exception or 12-second acknowledgement timeout.

Inspect the thread and Buzz outbox for pending or uncertain replies. Station
will not retry them. A newly reviewed revision needs its own confirmation.

### Reproduce the offline checks

From a [prepared Station checkout](development.md#source-prerequisites), run
the host tests with a simulated provider.

```sh
npm run test:focused -- src-server/services/chat-apps/__tests__/buzz-outbound.test.ts packages/contracts/src/__tests__/chat-app.test.ts
```

The optional [probe](../../scripts/probe-buzz-reviewed-task.mjs) runs code
from a clean, pinned Buzz checkout. Review that source before running it.
Fetching source and installing dependencies require network access. The
probe itself uses ephemeral keys, a temporary Station home and a scripted
relay with two community members. It needs no account or live service.

```sh
export BUZZ_SRC="$(mktemp -d)"
git -C "$BUZZ_SRC" init
git -C "$BUZZ_SRC" fetch --depth=1 https://github.com/block/buzz-app.git d19c28cdfdd21359b304c1b33b32c29cf28e1868
git -C "$BUZZ_SRC" checkout --detach FETCH_HEAD
(cd "$BUZZ_SRC" && pnpm install --ignore-scripts --frozen-lockfile --prod)
node --import tsx scripts/probe-buzz-reviewed-task.mjs
```

At [Buzz revision d19c28c](https://github.com/block/buzz-app/blob/d19c28cdfdd21359b304c1b33b32c29cf28e1868/docs/plugins.md#stability),
the preview author types expose a [relay snapshot](https://github.com/block/buzz-app/blob/d19c28cdfdd21359b304c1b33b32c29cf28e1868/src/features/relay/service.ts).
The [reply call](https://github.com/block/buzz-app/blob/d19c28cdfdd21359b304c1b33b32c29cf28e1868/src/features/relay/messages.ts#L823)
returns a local enqueue ID. The probe uses the pinned
[outbox](https://github.com/block/buzz-app/blob/d19c28cdfdd21359b304c1b33b32c29cf28e1868/src/features/relay/outbox.ts#L77)
and internal test transport to check one signed reply per case. An
acknowledgement yields `delivered`, a lost acknowledgement yields
`unconfirmed`, and reopening the core blocks replay in both cases.

[Buzz plugins run with the user's authority](https://github.com/block/buzz-app/blob/d19c28cdfdd21359b304c1b33b32c29cf28e1868/docs/plugins.md#trust).
The probe uses internal APIs and fixture identity checks. A scoped public
cross-app bridge, live membership and identity verification, real relay
acceptance and recipient access still need validation. Inbound messages
and execution require separate review.

For an already bound thread the walkthrough models two actions (select the
revision, confirm the displayed reply). Manually sharing takes four (copy
the status link, open the thread, paste, send). These counts exclude setup.
No live usability or timing measurement was made.

## Target: a multi-tenant service on your domain

A company hosting multiple customers needs tenant and member authorization in
its data stores and execution system, in addition to authenticated ingress.
Serving the current container at a public hostname does not establish those
boundaries. The [multi-tenant program](https://github.com/kontourai/station/issues/580)
owns this work; inspect its current implementation evidence before enabling a
surface. Closed backlog records can represent consolidation rather than delivery.

The intended separation is:

| Boundary | Hosted target | Local or self-hosted role |
| --- | --- | --- |
| Transactional application state | PostgreSQL repositories with explicit tenant/member scope, atomic claims, and recoverable transitions | Preserve SQLite implementations where their deployment assumptions apply |
| Artifact storage | Object-storage adapter with authorized access, checksums, bounded transfers, retention, and deletion | Local artifact storage implementing the same observable contract |
| Active repositories and execution | Isolated execution environments with scoped filesystem volumes, credentials, and resource budgets | Local workspace execution within its documented authority |
| Public access | Your domain, HTTPS, identity integration, membership, and authorization | Private ingress and pairing according to the deployment guide |

These are separate responsibilities. A filesystem abstraction must preserve the
semantics Git and execution tools require; an object store is an artifact
boundary. A database adapter must preserve transaction, ownership, retry, and
corruption behavior, rather than expose a generic collection of CRUD methods.
Do not give customer code the application database credential or unrestricted
access to other workspaces. Public requests cannot supply trusted tenant identity
merely by choosing a header, path, or resource identifier.

Before advertising a hosted capability, exercise two independent tenants through
its real API, background processing, storage, streams, and execution boundaries.
Include colliding resource IDs, revoked membership, retries, restart, and cleanup.
Unavailable surfaces remain explicit. Restore a representative environment into
a clean deployment, including uncommitted repository files and required secret
references, and measure recovery time and recoverable data loss.

## First cloud target: AWS

AWS remains the first planned commercial deployment profile. A private GCP
development recipe once recorded historical testing in an existing Google Cloud
organization; it was removed, and its last version is at
[`db816d256f6`](https://github.com/kontourai/station/tree/db816d256f64707a1e1278ad763fc0bc8a54773e/deploy/gcp-dev).
The foreground `service run` supervisor self-claims a fresh home without policy registration and waits while
another live owner holds that home. Current image and cloud qualification remain
separate from that startup contract. Start with one small EC2 instance for a
persistent private development environment, using the existing local storage
contracts. The larger service mapping below is an evolution target, not a
prerequisite for testing, a provisioned deployment, or a claim that Station
already supports these adapters.

### Grow from a persistent development environment

1. **Private development:** one EC2 instance, prebuilt Station image, and
   persistent EBS storage for the home and repositories. Use authenticated
   private access, preserve the data volume on replacement, and test backup and
   restore. Start with SQLite and files; RDS, a load balancer, and a NAT gateway
   are not mandatory components of this private single-host profile.
2. **Resize when measured:** test a small instance and increase memory/CPU when
   workload evidence calls for it. Build images in CI rather than compiling
   the repository on a memory-constrained runtime host.
3. **Scale independent work:** introduce separately owned execution workers and
   scale their capacity. An Auto Scaling group is not permission to run competing
   writers against one Station home. Replacement must drain/fence the old owner
   and recover the exact workspace. Persistent EBS volumes are AZ-bound; cross-AZ
   recovery requires a tested restore or replication procedure.
4. **Shared hosted service:** add tenant-safe repositories, managed PostgreSQL,
   object storage, and independent API capacity when the multi-tenant workload
   justifies them. ECS can use EC2 or Fargate; Fargate is an operational option,
   not the definition of scalability or a required final destination.

The private development profile is not a public multi-tenant launch. Use its
real workload and recovery measurements to select later stages.

### Evolution target

| Boundary | Initial AWS direction | Replacement contract |
| --- | --- | --- |
| Web/API compute | ECS on Fargate behind HTTPS ingress | Container lifecycle, readiness, draining, and reconnect behavior |
| Application database | RDS for PostgreSQL | Tenant-scoped repositories, transactions, migrations, and recovery |
| Artifacts | S3 | Authorized streaming, integrity, retention, and deletion |
| Execution and workspaces | Select Fargate or EC2 after workload validation | Admission, isolation, durable ownership, filesystem behavior, restart, and cleanup |
| Identity and secrets | Choose an identity provider and AWS secret/key services during deployment design | Principal/membership resolution and scoped secret access |
| Commercial integration | AWS Marketplace as a prospective purchase channel | Account mapping, entitlements, usage reporting, and subscription lifecycle |

Providers are selected through explicit, validated configuration at their owning
composition boundary. Unsupported combinations fail clearly. Tenant grants and
core domain rules remain consistent across providers. Replacing a provider can
require migration, draining, or restart; pluggability does not imply arbitrary
hot-swapping or letting untrusted plugins choose infrastructure credentials.
Build one tested implementation per boundary first and document the contract
before claiming another provider is compatible.

Execution must be evaluated separately from web hosting. Verify required tools,
process isolation, networking, filesystem performance, and replacement behavior
before choosing its compute profile. AWS supports multiple
[ECS storage options](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/using_data_volumes.html);
[EBS lifecycle rules](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ebs-volumes.html)
vary with service and standalone-task deployment. Do not assume a task-attached
volume survives replacement or that shared storage provides tenant isolation.

The first reusable AWS deployment should document resources, IAM permissions,
network boundaries, configuration, cost drivers, deployment, upgrades, rollback,
and tested recovery. Use customer-owned domains and account inputs. Distinguish
our hosted account from a customer's account in any bring-your-own-cloud profile.
Other clouds remain future adapter work until their own deployment and contract
checks pass.

AWS Marketplace is a separate integration and launch milestone. Select the
product and billing model before implementing its required APIs. Follow AWS's
[current SaaS onboarding](https://docs.aws.amazon.com/marketplace/latest/userguide/saas-product-customer-setup.html)
and [product guidelines](https://docs.aws.amazon.com/marketplace/latest/userguide/saas-guidelines.html),
including customer-account deployment documentation where applicable. Keep
Marketplace customer/account mapping separate from Station tenant membership;
a purchase alone must not grant access to another tenant's data. Test purchase,
entitlement changes, usage reporting where required, cancellation, and recovery
from duplicated or delayed notifications. Partner status, listing approval,
pricing, and marketplace availability are not established by this design.

### Marketplace can start with an EC2 product

A customer-account deployment can be delivered as an AMI, optionally with a
CloudFormation template. AWS supports
[AMI-based CloudFormation delivery](https://docs.aws.amazon.com/marketplace/latest/userguide/cloudformation.html)
without requiring Fargate. A future seller-hosted service can use the separate
SaaS product model. Choose the delivery and billing model for the offering;
a later compute migration does not automatically convert a listing between
product types. An AMI/template must contain no developer credentials or customer
state and must document resources, permissions, upgrades, backup, and removal.
Marketplace approval and commercial integration remain separate work.

## Cost target and sizing assumptions

Historical planning assumptions, recorded 2026-09-05: US East (N. Virginia), USD, 730 hours
per month, on-demand pricing, modest traffic, and no promotional credits or
long-term commitments. These are budgeting envelopes, not a measured Station
capacity result, AWS quote, or customer subscription price.
Reprice the selected resources using the linked provider pages before making a
deployment decision. These figures were not revalidated by the code audit.

For the first private development profile, a Linux `t3.micro` at $0.0104/hour
is about $7.59 per 730-hour month. Illustrative 30-GB gp3 storage at $0.08/GB-month
adds $2.40; one public IPv4 at $0.005/hour adds $3.65 if used. That is about
$14/month before snapshots, transfer, CPU-credit charges, and other services.
Budget roughly $15–25/month for this experiment, not as a production promise.
The instance has only 1 GiB RAM, so its ability to run Station plus development
tools is unverified. A `t3.small` doubles memory to 2 GiB; its $0.0209/hour
compute rate puts the same illustrative base near $21/month before extras.
See [T3 specifications/pricing](https://aws.amazon.com/ec2/instance-types/t3/)
and [EBS pricing](https://aws.amazon.com/ebs/pricing/). T3 CPU-credit mode must be
explicit: sustained burst usage can incur Unlimited charges or Standard-mode
throttling. Stopping compute does not stop persistent storage charges.

The following larger shared-service allowance applies to the later hosted
profile, not the initial EC2 development experiment:

| Shared service cost | Small hosted pilot monthly allowance |
| --- | --- |
| Web/API compute, roughly 1 vCPU and 2 GiB continuously | $35–45 |
| Small single-AZ PostgreSQL database and initial storage | $30–60 |
| Load balancer, low traffic, and public IPv4 allowance | $25–40 |
| Modest artifacts, logs, secrets, DNS, and backup overhead | $10–30 |
| Combined baseline, before execution and model usage | $100–175; reserve approximately $200 for planning |

A redundant web tier and multi-AZ database justify a separate roughly $300–600
planning envelope, depending on sizing and network design. Neither envelope is
a capacity commitment or includes sustained heavy traffic. Validate the actual
resource list in the AWS calculator before provisioning. Sources:
[Fargate pricing](https://aws.amazon.com/fargate/pricing/),
[RDS PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/),
[load-balancer pricing](https://aws.amazon.com/elasticloadbalancing/pricing/),
[VPC pricing](https://aws.amazon.com/vpc/pricing/), and
[S3 pricing](https://aws.amazon.com/s3/pricing/).

Execution is a separate usage budget. At the historical Linux/x86 Fargate
N. Virginia example rates, a 2-vCPU/4-GiB task is approximately $0.099 per
running hour: about $2 for 20 hours or $72 for 730 hours, before persistent
workspace storage, network, logs, and model calls. Startup and idle time count.
This resource size is an illustration, not a validated agent-workload minimum.

Keep the shared service independent of the number of registered tenants. Start
isolated workers on demand, bound concurrency, and stop idle workers only after
preserving workspace state and respecting active execution ownership. Separate
model-provider spending from platform and execution allowances; make per-tenant
usage and limits visible. Bring-your-own provider credentials can shift model
billing to the customer but do not remove execution costs or credential controls.

Do not deploy a permanent compute stack per basic-tier tenant, add Kubernetes or
extra databases without a workload need, or accept an unbounded log/artifact
retention default. Evaluate networking explicitly: one $0.045/hour NAT gateway
adds $32.85 per 730-hour month before processing and address charges. Gateway
endpoints, task networking, and private connectivity have different costs and
security properties; choose a reviewed design rather than removing isolation to
save money. Budget alarms notify; application admission limits must enforce
execution and provider budgets. Marketplace fees, tax, payment processing,
engineering/support labor, and development/staging environments are outside the
infrastructure estimates above.

## The integration material every shipped slice needs

Publish the following alongside each adapter, deployment option, or integration:

1. A short end-to-end guide for an external team, with prerequisites, supported
   versions, configuration ownership, and expected outputs.
2. A runnable example or deployment template using generic domains and paths,
   with no dependency on a maintainer's machine or account.
3. Contract documentation for authentication, tenant scope, errors, limits,
   retries, compatibility, and migration behavior.
4. Operational instructions for upgrades, rollback, backup/restore, retention,
   deletion, and troubleshooting, as relevant to that slice.
5. Executable evidence for the advertised behavior, including its failure and
   isolation cases. State the environment tested and any unverified steps.

Use the existing [documentation maintenance workflow](documentation.md) and
[example catalog](../../examples/README.md). Update the topic owner in the same
change as the behavior. Link to live implementation work for missing steps;
do not turn a proposal into a copy-and-paste production recipe.

## Self-operated and managed offerings

The product direction is a reusable integration that teams can understand and
operate, with a managed offering that removes ongoing operational work.
Document the public contracts and the self-operated path clearly. Provider-specific
examples may add convenience while identifying every external prerequisite.

The managed offering should earn its price through demonstrated value such as
provisioning, maintained integrations, upgrades, execution capacity, recovery,
monitoring, and support. These are candidate service responsibilities, not a list
of included features or promised service levels. Publish availability, limits,
pricing, and support terms only when the corresponding offering is actually ready.
Licensing and commercial rights remain governed by the repository's license and
applicable service terms; this guide does not change them.

Measure the distinction with external-team outcomes: time to first successful
integration, repeatability from a clean environment, upgrade effort, restore
results, and operator time. A maintained example and tested compatibility are
more useful than an integration claim that depends on private setup knowledge.

For a provider-independent checkout copy, use [Workspace packages](workspace-packages.md). This preserves supported staged and working bytes while target Project registration, sign-in, and execution remain explicit steps.
