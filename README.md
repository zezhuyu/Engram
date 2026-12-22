<p align="center">
  <img src="macos/assets/icon.png" alt="Engram logo" width="208">
</p>

<h1 align="center">Engram</h1>

**Shared memory for your AI tools, stored in a Markdown vault you control.**

Save a project decision in Codex and pick it up in Claude Code later. Engram gives connected AI tools a place to search past work, save notes and handoffs, and read a wiki you maintain. Each agent sees the workspaces and knowledge you grant it access to.

[Get started](#get-started) · [Set up with an agent](#set-up-with-an-ai-agent) · [How Dream works](#how-dream-works) · [How data is stored](#how-data-is-stored) · [Develop Engram](#develop-engram)

![Codex, Claude Code, and other compatible MCP clients access one Engram server with per-client permissions.](docs/images/shared-memory.svg)

## Get started

1. **Install Engram Server** on the computer that will hold your vault. Open its dashboard and complete the first sign-in. Install Engram Client on other computers if you want a local dashboard, background delivery, or offline workspace replicas.
2. **Connect your AI tools.** Give each agent a scoped credential and configure its connection to the server’s MCP endpoint. Use HTTPS for connections from other computers. Codex and Claude Code can also capture supported session events when you enable capture. Follow the [agent setup guide](docs/agent-configuration.md) or the [remote client walkthrough](docs/remote-client-setup.md).
3. **Try it with two agents.** In the first, ask “Save our decision to use PostgreSQL in the Research workspace.” In the second, ask “What database did we choose for Research?” Give both agents access to that workspace.

Check [GitHub Releases](https://github.com/zezhuyu/Engram/releases) for Apple silicon macOS disk images and Linux x64 Debian packages. Follow the [macOS install guide](macos/README.md) or [Linux install guide](linux/README.md) for setup and startup. If a matching installer is unavailable, try the local source build below.

### Set up with an AI agent

Paste this prompt into Codex, Claude Code, or another coding agent that can run commands on your computer.

```text
Set up Engram on this computer. Read docs/agent-configuration.md in the Engram
checkout, or read the setup reference at:
https://raw.githubusercontent.com/zezhuyu/Engram/main/docs/agent-configuration.md

Ask me in one message whether to install Server, Client, or both, which installed
AI tools to connect, and which workspace to use. For Server, ask where to keep
the vault and how remote clients should reach it. For Client, ask for the MCP
endpoint and the location of its credential file. Ask whether to enable passive
capture or Dream, and wait for my answers.

Install the newest matching installer from an approved version or a main branch
preview on GitHub Releases after verifying its SHA256SUMS entry. If none matches,
tell me how to proceed from source. Configure the selected services and MCP
connections with scoped credentials. Keep the vault path on the server in a
server-backed setup. Give capture hooks the server connection, and enable them
only with my consent.

Ask before using sudo, changing network exposure, editing shell startup files,
enabling a remote model, or overwriting existing settings. Keep credentials out
of chat and logs. Verify server reachability and workspace access, and report
what you changed, how to undo it, and what still needs my attention.
```

### Verify your connection

With both agents granted access to the same workspace, save a note from one and retrieve it from the other. If it fails, check **Clients** in the server dashboard for recent activity. On a machine where you installed Engram Client, `mdb service status` shows whether delivery is running. Run `mdb doctor --project` inside a configured project to inspect its workspace binding and available features. [Setup checks and troubleshooting](docs/agent-configuration.md#verify-the-setup)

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

## Develop Engram

Clone the repo with Node.js 22.13 or newer. Engram uses TypeScript and ES modules. Run the local vault example above against a disposable directory to exercise the CLI and open the dashboard.

```bash
git clone https://github.com/zezhuyu/Engram.git
cd Engram
npm ci
npm run build
node bin/mdb.js help
npm run verify
```

`npm run verify` runs lint, type checking, and tests. Start with the code for the area you want to change.

| Area | Start here |
| --- | --- |
| Vault, revisions, and permissions | [Core](packages/core) · [Local storage](packages/storage-local) |
| Public operations and agent connections | [SDK](packages/sdk) · [CLI](packages/cli) · [MCP](packages/mcp) |
| Dashboard, Dream, and passive memory | [Dashboard](packages/dashboard) · [Adaptive scheduler](packages/adaptive) · [Intelligence jobs](packages/intelligence) · [Memory](packages/memory) |
| Tests and release workflows | [Tests](tests) · [GitHub workflows](.github/workflows) · [Release publication](docs/release-publication.md) |

Read the [architecture guide](docs/architecture.md) before changing storage or retrieval. Make vault writes through the SDK or CLI so permissions, revision history, and the journal stay consistent. The [operations guide](docs/operations.md) covers running and maintaining a server.

## License

Engram is licensed under the [MIT License](LICENSE). Bundled third-party components retain their own licenses.

## Documentation

| I want to… | Start here |
| --- | --- |
| Connect Codex, Claude Code, or another supported client | [Agent setup](docs/agent-configuration.md) · [Integrations](integrations/README.md) |
| Configure capture, recall, or offline access | [Memory](docs/memory.md) · [Remote clients and replicas](docs/remote-client-setup.md) |
| Import a wiki or search saved material | [Wiki import](docs/wiki-import.md) · [Search and context](docs/search.md) |
| Configure Dream, a model, or the scheduler | [Dream](docs/dream.md) · [Intelligence](docs/intelligence.md) · [Scheduler](docs/adaptive-intelligence.md) |
| Operate the server | [Dashboard](docs/dashboard.md) · [Operations](docs/operations.md) |
