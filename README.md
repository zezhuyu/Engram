# Engram

**Shared memory for your AI tools, stored in a Markdown vault you control.**

Save a project decision in Codex and pick it up in Claude Code later. Engram gives connected AI tools a place to search past work, save notes and handoffs, and read a wiki you maintain. Each agent sees the workspaces and knowledge you grant it access to.

[Get started](#get-started) · [See the dashboard](#see-whats-happening) · [How Dream works](#how-dream-works) · [How data is stored](#how-data-is-stored)

![Codex, Claude Code, and other compatible MCP clients access one Engram server with per-client permissions.](docs/images/shared-memory.svg)

## Get started

1. **Choose a server.** Install Engram Server on the computer that will hold your vault. Install Engram Client on other computers if you want a local dashboard, background delivery, or offline workspace replicas.
2. **Connect your AI tools.** Give each agent a scoped credential and configure its connection to the server’s MCP endpoint. Codex and Claude Code can also capture supported session events when you enable capture. Follow the [agent setup guide](docs/agent-configuration.md) or the [remote client walkthrough](docs/remote-client-setup.md).
3. **Try it with two agents.** In the first, ask “Save our decision to use PostgreSQL in the Research workspace.” In the second, ask “What database did we choose for Research?” Give both agents access to that workspace.

Check [GitHub Releases](https://github.com/zezhuyu/Engram/releases) for installers. The packaging workflow builds Apple silicon macOS disk images and Linux x64 Debian packages. See the [macOS install guide](macos/README.md) or [Linux install guide](linux/README.md) for setup and startup. If installers are unavailable, build from source below.

### Try a local vault from source

From a clone of this repository, with Node.js 22.13 or newer:

```bash
npm ci
npm run build
node bin/mdb.js init --root ./my-vault --no-sqlite
node bin/mdb.js workspace create research --root ./my-vault
node bin/mdb.js put --root ./my-vault --workspace research --kind note \
  --title 'Database decision' --body 'Use PostgreSQL for this project.'
node bin/mdb.js grep PostgreSQL --root ./my-vault --scope workspace:research
node bin/mdb.js dashboard --root ./my-vault
```

Open the private setup URL printed in the terminal to create a dashboard password. This example uses the CLI and a local vault. To connect agents to a running server, follow the [agent setup guide](docs/agent-configuration.md).

### Let your coding agent handle setup

> Help me set up Engram using the [configuration reference](https://github.com/zezhuyu/Engram/blob/main/docs/agent-configuration.md). Ask which computer should hold the vault, which agents to connect, and whether I want passive capture or Dream. Then configure the selected agents with scoped credentials and verify that they can reach the server. Keep tokens and passwords out of the chat. Ask before using sudo, changing network exposure, enabling a remote model, or overwriting existing settings.

## See what’s happening

The server dashboard shows storage and index health, workspaces, connected clients, capture, and scheduled jobs. Start with **Overview** to see what needs attention, then open **Dream & wiki** to inspect learning activity and proposals.

![Engram Server Overview showing vault integrity, search index, job queue, and the latest Dream run.](docs/images/dashboard.webp)

## How Dream works

Dream looks for connections across the material it can read and proposes evidence-linked insights. You can run it manually or enable the scheduler. A configured model is needed for synthesis. Search and deterministic vault maintenance work without one.

Open **Dream & wiki** to inspect results and their sources. Review proposed findings before relying on them, and use **Wiki review** for proposed wiki changes. See the [Dream guide](docs/dream.md) and [model and privacy settings](docs/intelligence.md).

![Engram Dream & wiki dashboard showing a completed run, elapsed time, and proposal counts.](docs/images/dream.webp)

*Both screenshots show a synthetic demo vault. The completed Dream run used a scripted test model.*

## How data is stored

Use **workspaces** for project notes, decisions, tasks, and handoffs. Add collections inside a workspace when you need finer organization or access control. Use the **wiki** for reviewed, reusable knowledge. **Shared**, **Profile**, and **Discoveries** are other global areas with their own permissions.

![Engram vault layout showing workspace and global buckets, canonical Markdown storage, and rebuildable indexes.](docs/images/database-architecture.svg)

The vault preserves imported files and accepted revisions. Edits, deletes, and restores append revisions through Engram, and the committed journal records their history. Search indexes, including optional SQLite, can be rebuilt from the vault. In a server-backed setup, the server owns the vault location and agents connect through the server endpoint. See [storage and recovery](docs/storage-format.md) and [security and permissions](docs/security.md).

## Documentation

| I want to… | Start here |
| --- | --- |
| Connect Codex, Claude Code, or another supported client | [Agent setup](docs/agent-configuration.md) · [Integrations](integrations/README.md) |
| Configure capture, recall, or offline access | [Memory](docs/memory.md) · [Remote clients and replicas](docs/remote-client-setup.md) |
| Import a wiki or search saved material | [Wiki import](docs/wiki-import.md) · [Search and context](docs/search.md) |
| Configure Dream, a model, or the scheduler | [Dream](docs/dream.md) · [Intelligence](docs/intelligence.md) · [Scheduler](docs/adaptive-intelligence.md) |
| Operate the server or build on Engram | [Dashboard](docs/dashboard.md) · [Operations](docs/operations.md) · [Architecture](docs/architecture.md) |
| Develop or qualify a release | `npm run verify` · [Release publication](docs/release-publication.md) |
