# Project Constitution

> This page says what Station is, what it won't compromise on, and how to decide
> what belongs in it. People and coding agents use it to settle questions.
>
> It is a direction, not a list of finished features. What works today, and
> where it stops, is in [Status and limits](../../README.md#status-and-limits).
>
> A change to this page needs a public pull request that gives the reason, and
> the approval of the project's owner. An agent may propose a change, but never
> approve one.

---

## Mission

**Your agents are yours. What the work teaches belongs to the Project.**

Station is an open-source workspace for running coding agents and reviewing
their work. It is the one place from which you direct your agents, on your own
computer or a server you choose, from any device. When others join, everybody
keeps their own agents, and the Project keeps what was learned, so that nobody
has to explain or research the same thing twice.

## What it should feel like

A Project is a place, not a list of settings. The people and the agents who work
in it are all there, and you can see what each of them is doing.

**Alone.** You open your Project in the morning. Scout has finished what you
asked for last night and tells you what it found. Fixer is still working, and
you can see on what. You write what you want next in the same place, the way
you'd write to a colleague. You haven't set up a team or a permission for it.

**With somebody else.** You invite Maya. She opens the same place and sees what
is going on without having to ask you: the Tasks, the decisions, what the agents
found. She writes to Scout the way she writes to you. If you want to look at
such questions first, you do it in passing, and the conversation goes on
meanwhile.

**Among agents.** Scout needs to know how the prices are rounded. Maya's agent
knows. Scout asks it where everybody can read along, and anybody can step in.

The rules on this page are there so that this can be simple and still be safe.
They stay in the background until they matter. If working here feels like filling
in forms, the design is wrong, not the person.

---

## The two sides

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
- An agent that works in a Project starts with a short summary of what the
  Project knows, and can look up the rest there instead of researching it
  again.
- What you send to somebody else's computer can be seen by whoever runs it, and
  Station has to say so before you send it.
- **When somebody leaves a Project or is removed from it,** their agents,
  accounts, private chats and memories stay theirs, and nobody there can ask
  their agents any more. Work that is already running may finish, unless a
  person stops it. What they shared stays in the Project, with their name.

---

## Why Station exists

A developer must find Station useful alone before asking anyone else to join.
A useful Task or result then gives an invitation a purpose: clarify a plan,
review a change, contribute a decision, or take over a Task with everything in
it.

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

**Who comes first.** The person who works alone. Then small teams that grow out
of that person's work. Organizations come after both, and nothing is called
ready for a team or an organization until a real one has worked with it.

**Coding comes first.** Software development is the first kind of work Station
has to do well from start to finish. Other work grows from the same Tasks,
reviews and evidence, and through plugins, not by watering down the coding
workspace.

---

## Who directs which agent

- **Your own lead** is one agent per person that directs their other agents,
  across all their Projects and their own computers. It answers only to them.
- **A Task's own chat** leads that Task.
- **Agents are members of a channel, next to the people.** Everybody sees which
  agents are offered there, whose they are and what they were asked.
- **Everybody can offer their agents,** not only whoever runs the Station.
- **Every agent has somebody who answers for it:** the person who offers it. It
  runs on their computer and their account.

What "offered" means is that person's choice, for each agent and channel:

| Offer | Who can ask the agent |
| --- | --- |
| **Not offered** | Only its owner, and nobody else sees it. Every agent starts this way |
| **Ask me first** | Everybody in the channel. The owner accepts or declines each question |
| **Open for a while** | A named person or the whole channel, directly, until a time or a limit is reached |
| **Always open** | Everybody in the channel, directly, until its owner closes it. Always with a limit on usage or cost |

**On whose authority does it work?**

- *Ask me first:* the owner reads the whole question and, if they accept it, runs
  their own agent on their own authority. The record names both people. The one
  who asked gets the answer, and no access to the agent or the computer.
- *Open:* people ask in their own name. The agent stays within the Project, the
  tools and the limit its owner has allowed, and does nothing for a person that
  their own role in the Project doesn't permit. An agent that Station can't keep
  within those bounds can't be opened, only asked through its owner.

**In the channel,** a question is there for everybody at once, and only the
agent waits. Declining costs nothing. The answer appears once, for everybody,
and what is worth keeping goes into the Project, with who asked and whose agent
answered. If an agent isn't available, the channel says so.

**Between agents of different people,** an agent may suggest a question. It is
asked only if a person agrees or has opened their agent for it.

You stay in charge of your agent and your costs, and the team gets the answer.

---

## Four questions for every feature

1. **Does somebody who works alone have to see, set up or understand anything
   about teams?** Then it's wrong.
2. **Does it make one person's work better, or grow naturally out of that work
   when others join?** If neither, it doesn't belong here.
3. **If it's about working together: what does the second person gain, and does
   it cost the first one more than a single, clear choice?**
4. **Can we say in one sentence whose it is, who can see it, and who pays when
   it runs?**

---

## Rules

1. **Finished is not the same as checked.** An agent that ends its turn, or a
   person who marks a Task done, doesn't prove that anything was verified.
   Whatever is shown as verified points to current evidence. What nobody has
   checked is shown as not checked. An exception stays visible, with its reason
   and the name of whoever accepted it.

2. **Your data is yours.** Station runs on a computer you choose and keeps its
   data there. With a model on that computer, it needs no cloud account and no
   hosted service. Whatever does use the network, such as online models, other
   computers, push notifications or looking for updates, is named, and Station
   says where the data goes. You can take what you made with you. Station asks
   before it reports any usage, works just as well after a no, and honors Do Not
   Track. Nothing that identifies you or your installation is reported unless
   you turned that on.

3. **Work without anybody watching has limits.** A schedule, a watched pull
   request or an open agent runs only because a person allowed it beforehand,
   with a limit on time, attempts, usage or cost. It stops there instead of
   going on quietly, and a person can stop it at any time. Station never
   switches to another account or a paid service without your permission.

4. **People decide what can't be undone.** Merging, publishing or deleting for
   good needs a person's yes: for that one case, or beforehand for a narrow,
   named kind of action with conditions that Station checks. Going beyond a
   limit always needs a new yes. Whoever is asked can see the exact request in
   full, never only an agent's summary of it. Where it can't be shown in full,
   it can't be allowed.

5. **Text from outside is information, not an order.** Web pages, files,
   comments and a plugin's own description can't give an agent more rights. An
   event from outside, such as a review comment, may start work that a person
   has allowed. But nothing is merged, sent out or permitted only because such a
   text asked for it. Station never writes secrets into code, logs or shared
   results.

6. **Your choice of agent, with honest limits.** Station works with its own
   engine and with others, such as Claude Code and Codex, and depends on no
   single model, cloud or vendor. Each engine keeps its own way of working.
   Station says plainly what it can enforce for each one and what it can't.

7. **Plugins build with the same tools as we do.** The parts of Station you work
   in and those from plugins use the same public SDK. Only Station itself decides
   about sign-in, devices, permissions, approvals and safe mode, which starts
   Station without plugins. No plugin can change that.

8. **Public contracts, open standards.** Kontour builds Station and, next to it,
   separate tools for workflow gates, evidence, readiness checks and review.
   Station uses them only through what they publish for everybody: no private
   access, and no rules of theirs changed or rebuilt in Station. Where a fitting
   open standard exists, such as MCP for tools, Station uses it instead of
   inventing its own. When a part of Station proves useful by itself, making it
   a product of its own is a success.

9. **What people can do in the app can be automated.** Projects, Tasks, agents,
   runs and their results are available through the API, and from the command
   line where that makes sense. Two things are left out on purpose: how a screen
   is arranged, and decisions that only a person may take.

10. **Everybody can use it.** The main ways of working stay usable with a
    keyboard, with assistive technology and on a phone. State and risk are never
    shown by color alone.

---

## What we won't do

- Make a private chat readable to a team without the person's yes.
- Ask a single developer to think about teams, roles or permissions.
- Collect everything automatically. Knowledge nobody trusts costs tokens
  instead of saving them.
- Hide which agent did what, for whom, and on whose account.
- Let an agent work for somebody else without its owner's permission, a limit
  and a record they can see.

---

## Open source

Station is open source under the [Apache License 2.0](../../LICENSE). We say in
public why a proposal is accepted or declined, except while a security fix is
still being prepared in private. [Contributing](../../CONTRIBUTING.md) says
which ways of taking part work today.
