# Project Constitution

> This document defines what Station is, what it believes, and what it will not compromise on. It is the identity layer that persists even as features, priorities, and competitors change. Changes to this document require human approval.

*Origin: Station began as a personal workspace with the power of a CLI underneath.
Its direction joins that everyday usefulness with durable shared work and
Kontour's evidence infrastructure.*

---

## Mission

**Your agents are yours. What the work teaches belongs to the Project.**

Station is an open-source workspace for running coding agents and reviewing
their work. It is the one place from which a developer directs their agents, on
their own computer, from any device. When others join, everybody keeps their
own agents, and the Project keeps what was learned, so that nobody has to
explain or research the same thing twice. Plugins let people and organizations
shape the workspace around their work.

Evidence and receipts help people decide what to accept. A finished turn, a
Task's status, a passed review and a passed gate stay separate facts.

### The two sides

| | Personal | Project |
| --- | --- | --- |
| Whose | One person's | Everybody's who was invited |
| Holds | Agents and the lead that directs them, sign-ins, limits, private chats and memories, schedule | Tasks, plans, decisions, results, files, knowledge, and who is working on what |
| Good when | It feels like nobody else exists | It knows more than any single person |
| Never | Visible to others by itself | Dependent on what one person remembers or keeps in a private chat |

### The bridge between them

Things cross from the personal side to the Project **on purpose, as results,
not as transcripts**.

- A private chat isn't shared by itself.
- Work done in a Project's Task leaves its result there: what was decided, what
  changed and what was found, with its source and date. The next person or
  agent can go on without reading the whole conversation.
- When something in a private chat would help the Project, the person's lead
  may suggest sharing it. The person says yes or no.
- What you send to somebody else's computer can be seen by whoever runs it, and
  Station has to say so before you send it.
- Every agent reads what the Project already knows before it starts.

### What exists today

This page is a direction, not a promise that every part of it works. The guides
say what works now and where its limits are.

- **Exists:** you direct your own agents and continue from another device.
  Projects keep Tasks, plans, files and results. A new chat in a Project starts
  with the Project's goal and instructions, and work on a Task starts with the
  Task's decisions and open questions. A finished Task offers its lessons to
  the Project, and a person decides which to keep. In a channel, people can
  talk, and those who may run agents can ask one there.
- **Exists as a preview that is off by default:** one chat as your personal
  lead, and an agent that others may ask in a shared Task.
- **Doesn't exist yet:** offering your own agents to others. Today the only
  agents anybody can ask are those of whoever runs the Station. Also missing
  are the owner's choice to accept or decline a question, agents as members of
  a channel, a lead that suggests what to share, and agents that always look
  into the Project's knowledge first.

Connecting a second device doesn't show that two people can work together, and
supporting plugins doesn't show that Station is ready for a large organization.

---

## Why Station exists (the founding bet)

An individual developer must find Station useful before asking anyone else to
join. Coding, remote access, continuity, recovery, and review must form a
coherent everyday experience. A useful Task or result then gives an invitation
a purpose: clarify a plan, review a change, contribute a decision, or take over
a Task with everything in it.

The bet is that keeping context, visible activity and evidence together makes
work with agents easier, alone and with others. These are assumptions until
they are measured in complete journeys, by one person and by two:

| We expect | Because | We'd know by |
| --- | --- | --- |
| Shared context | An agent asked in a Project knows its Tasks, decisions and knowledge | How often a person explains something the Project already holds |
| Fewer wasted tokens | Agents look things up before they research, and get again only what changed; one answer serves several people | Tokens per finished Task, with and without the Project's knowledge |
| Transparency | Everybody sees which agent works on what, for whom, and what came of it, but not the private chat behind it | Whether a person can say in ten seconds what is going on |
| Working together | People clarify, review, decide and hand over in the same place | A real Task finished by two people |

Do not advertise less effort, fewer defects or lower cost before measuring them.

Kontour's published primitives provide claims and evidence, process gates,
repository readiness, and review contracts. Station makes those capabilities
useful where people and agents do the work, while each primitive retains its
own semantics and remains independently adoptable.

---

## Who directs which agent

- **Your lead** is one per person, across all their Projects and their own
  computers. It answers only to them.
- **A Task's own chat** leads that Task.
- **Agents are members of a channel, next to the people.** Everybody sees which
  agents are offered there, whose they are and what they were asked.
- **Everybody can offer their agents,** not only whoever runs the Station. Maya
  brings hers, you bring yours.
- **Every agent has somebody who answers for it:** the person who offers it. It
  runs on their computer and their account, so it works on their word and
  within their limits.

What "offered" means is that person's choice, for each agent and channel:

| Offer | Who can ask the agent |
| --- | --- |
| **Not offered** | Only its owner, and nobody else sees it. Every agent starts this way |
| **Ask me first** | Everybody in the channel. The owner accepts or declines each question |
| **Open for a while** | A named person or the whole channel, directly, until a time or a limit is reached |
| **Always open** | Everybody in the channel, directly, until its owner closes it. Always with a cost limit |

**Whose question is it?** With *Ask me first*, an accepted question counts as the
owner's and names its author. When the agent is open, people ask in their own
name, within the limits the owner has set.

**An agent for the whole Project** is simply an agent that is always open.
Somebody takes on its cost: whoever runs the Station, or a team that pays for a
model together.

**A channel is honest about who is there.** If the computer an agent runs on is
off, the channel says "Not here", and a question waits or goes to somebody else.

Reading a channel, directing an agent, and using somebody's account or model
are three separate permissions. Seeing an agent's answer gives nobody control
over that agent. Nobody gains more rights through an agent than they have
themselves.

### Asking somebody else's agent

Scout is your agent, and you offer it as **Ask me first**.

1. Maya writes "@Scout, can you check the prices?" in the channel. **Her
   message is there at once, for everybody.** Only the agent waits.
2. You see her whole question and **accept or decline** it. If you accept, the
   request counts as yours and names Maya as its author. If you decline, a short
   automatic reply says so, without using a model.
3. The answer appears in the channel **once, for everybody**. What is worth
   keeping goes into the Project, with who asked and whose agent answered.
4. If you like, you open Scout to Maya for a while, so that she can ask it
   directly. That is off until you choose it, and it says plainly whose account
   pays.

It works the other way round too: your agent may suggest a question for Maya's
agent, and Maya decides. A person is always at the start.

This is where the two sides meet: **you stay in charge of your agent and your
costs, and the team gets the answer.**

---

## Four questions for every feature

1. Does it help one person who works alone?
2. Does that person have to see or set up anything for a team? Then it's wrong.
3. When a second person joins, do they gain something without anybody setting
   it up?
4. Can we say in one sentence whose it is and who can see it?

---

## Core Beliefs

### 1. Evidence over confidence

An agent's claim of completion is an assertion. A verification claim requires
the corresponding current evidence and verdict; a recorded exception must keep
its authority and missing evidence visible. If a claim has not been checked,
state `NOT_VERIFIED`. Ordinary chat and Task lifecycle state do not become
verification claims. Confident prose never substitutes for receipts.

### 2. Primitives stay portable; Station is a consumer, not the authority

Surface, Flow, Veritas, Survey, and Flow Agents are standalone products with public contracts. Station consumes them through those contracts — the same npm packages, MCP servers, and file formats available to anyone. Station never forks a primitive, never holds privileged APIs into one, and never becomes the place where a primitive's semantics live. If Station needs a capability a primitive lacks, the capability is proposed upstream where every consumer benefits. The inverse also holds: when a Station subsystem proves itself as a portable primitive, it is extracted into its own product (see Belief 6).

### 3. A useful workspace, extended through public contracts

The included coding experience must be useful on its own. Core owns work
identity, execution, continuity, authorization, and composition. Plugins add
layouts, agents, tools, knowledge, connections, skills, and purpose-built work
surfaces through the public SDK. They can tailor a personal workflow or an
organization's experience. Supported extension points and their limits belong
in the plugin guide; describe built-in-to-plugin migration at its actual scope.

### 4. Engine choice with explicit capabilities

Station agents and External agents run through one orchestration layer with a unified event model (`CanonicalRuntimeEvent`). Process discipline applies at the common lifecycle seam while deeper prompt and tool enforcement follows the engine boundary Station actually owns. Station declares that depth instead of presenting every engine as uniformly controllable.

### 5. Local-first, user owns their data

All runtime data lives in the user's home directory. No cloud account required. No identifying telemetry without consent. Station may send anonymous, identifier-free aggregate counts to a publisher with clear notice and an always-available off switch; anything keyed to an installation requires explicit opt-in. DO_NOT_TRACK is honored. Evidence, runs, and reports are files the user can version-control. This is shared DNA with every Kontour product — local-first, file-backed, zero lock-in — and is non-negotiable for the developers and teams Station serves.

### 6. Stand-alone products are a success condition, not scope creep

When a subsystem of Station matures into something with its own users and its own contract — the runtime orchestration layer, the layout SDK, the ACP bridge — extracting it as an independent Kontour product is the *desired* outcome, mirroring how Surface was factored out beneath Survey and Veritas. Station should get thinner over time, not thicker.

### 7. Extensibility through standards, not opinions

Where standards exist (MCP for tools, ACP for agent communication, OpenTelemetry for observability, MCP-UI for rendered resources), Station adopts them. Where Kontour resource shapes exist (`apiVersion`/`kind`/`metadata`/`spec`/`status`/`proof`), Station emits them. Configuration remains portable in and out.

---

## Non-Negotiables

1. **No privileged access to Kontour primitives.** Station integrates with Surface, Flow, Veritas, Survey, and Flow Agents exclusively through their published contracts. Anything Station can do with a primitive, any third-party consumer can do.

2. **"Done" is a gate verdict, not a vibe.** Any feature that lets an agent mark work complete must route through evidence evaluation or explicitly record the absence of it. No UI affordance may present unverified agent output as verified.

3. **No hardcoded vendor dependencies in core paths.** The core runtime, SDK, and CLI work without any specific cloud or model provider. Provider-specific logic lives in adapters and plugins.

4. **Plugin authors get the same primitives as core.** The SDK is the contract. If core can do it, a plugin can do it.

5. **Every feature accessible via CLI, API, and UI.** If it's only in one surface, it's not done.

6. **CI gates are non-negotiable.** Every change passes lint, typecheck, and tests — and this repo runs under Veritas governance (`npm run veritas:shadow`, backed by `veritas readiness --working-tree` since the 0.5 migration), dogfooding the substrate it builds on.

7. **Security at boundaries.** All user input validated. External context (plugin manifests, project files, agent configs) is treated as untrusted; consequential actions derived from it require explicit approval, not content scanning (see `docs/security/remote-access-threat-model.md`). Secrets never in source.

---

## Product Boundaries

- **A focused coding entry.** Coding is the first complete journey to qualify.
  Broader agent work grows through the same work and extension contracts.

- **Working together follows the work.** People meet in a Project: in its
  channels and around its Tasks. A Task is the unit of work; it keeps the plan,
  the decisions, the review and the result.

- **Not the authority over Kontour primitives.** Like Console, Station renders and exercises the primitives without owning their semantics. Flow's gate verdicts, Veritas's readiness derivations, and Surface's trust state are computed by those products.

- **Preferred agents remain useful.** Supported engines retain their own tool
  loops. Station adds context, continuity, coordination, and configured evidence
  workflows; it declares the control it actually has over each engine.

- **Not locked to any model provider, and not a closed ecosystem.** Providers for Bedrock, Claude Code, Codex, Ollama, and command-backed engines; MIT-licensed plugins by convention; portable configuration.

### What we won't do

- Make a private chat readable to a team without the person's yes.
- Ask a single developer to think about teams, roles or permissions.
- Collect everything automatically. Knowledge nobody trusts costs tokens
  instead of saving them.
- Hide which agent did what, for whom, and on whose account.
- Let an agent work for somebody else without its owner knowing.

---

## Target Users

1. **Individual developers working with coding agents.** Earn everyday use with
   a reliable coding and review experience, project continuity, and useful
   remote access. No team setup is required to get value.

2. **Small teams growing from that experience.** They invite people into
   selected work and keep their own agents. Qualify a real two-person journey
   before presenting it as supported.

3. **Organizations adapting Station to their workflows.** Extensibility,
   self-operation, and explicit controls support adoption. Enterprise identity,
   managed policy, shared inference, isolation, and operating guarantees each
   require their own supported contracts and evidence.

Kontour dogfoods the same public experience. The reference journey is a real
coding Task: start, delegate, leave and return, inspect changes and checks,
resolve what needs a person, and retain the accepted result. A teammate should
be able to contribute within a defined scope. Reusing reviewed discoveries is
distinct from automatic recall or unqualified reuse of an old agent answer.
