<p align="center">
  <img src="macos/assets/icon.png" alt="Engram logo" width="208">
</p>

<h1 align="center">Engram</h1>

<p align="center"><b>Your AI changes. Your knowledge stays.</b></p>

**Shared memory for your AI tools, stored in a Markdown vault you control.** Save a project decision in Claude Code and pick it up in Codex later. Engram gives connected agents one place to search past work, save notes and handoffs, and read a wiki you maintain. Each agent sees only the workspaces you grant it.

<p align="center">
  <a href="docs/images/engram-demo.mp4"><img src="docs/images/engram-demo.gif" alt="45-second demo: Claude Code saves a decision to Engram, a fresh Codex session retrieves it." width="720"></a>
</p>

<p align="center"><sub>45-second demo (animated preview; click for the full-quality MP4). Claude Code and Codex ran against an isolated demo vault with fictional data; the terminal windows replay their captured output.</sub></p>

[![CI](https://github.com/zezhuyu/Engram/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zezhuyu/Engram/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Status: early preview](https://img.shields.io/badge/status-early%20preview-orange)

[Why Engram](#why-engram) · [Quick start](#quick-start) · [Supported agents and platforms](#supported-agents-and-platforms) · [Dream](#how-dream-works) · [Data ownership](#how-data-is-stored) · [Docs](#documentation-and-contributing)

![Codex, Claude Code, and other compatible MCP clients access one Engram server with per-client permissions.](docs/images/shared-memory.svg)

## Why Engram

Native agent memory lives inside one product. Engram keeps your project knowledge outside any single tool.

- **Independent of the model and the agent.** Claude Code, Codex and other compatible MCP clients read and write the same memory. Switching tools doesn't mean starting over.
- **Yours, as plain Markdown.** The canonical store is a Markdown vault on a computer you control. Edits, deletes and restores append revisions, and search indexes can be rebuilt from the vault.
- **Scoped access.** Each agent gets its own credential and sees only the workspaces you grant it.
- **Optional passive capture.** For Claude Code and Codex, Engram can capture session events and recall them later. Capture is off until you consent.
- **Optional Dream.** With a configured model, Dream looks across your material and proposes evidence-linked insights, including connections between unrelated projects. Nothing is accepted until you review it.

## Quick start

The shortest path is one computer, Engram Server only, and two agents.

1. **Install the Server.** Download the Apple silicon macOS `.dmg` or the Linux x64 `.deb` for **Engram Server** from the [pinned preview build](https://github.com/zezhuyu/Engram/releases/tag/build-51157787884-1), verify it against `SHA256SUMS`, and follow the [macOS](macos/README.md) or [Linux](linux/README.md) install guide. Open the dashboard and create your password. Current macOS builds are not notarized; the macOS guide explains the one-time step to open them.
2. **Connect two agents.** Give Claude Code and Codex each a scoped credential for the same workspace. The quickest way is to paste the [setup prompt](docs/agent-configuration.md#set-up-with-an-ai-agent) into one of them, or follow the [agent setup guide](docs/agent-configuration.md).
3. **Hand off a decision.** In the first agent, say “Save our decision to use PostgreSQL in the Research workspace.” In a fresh session of the second, ask “What database did we choose for Research?”

If it doesn't work, check **Clients** in the server dashboard for recent activity. [Setup checks and troubleshooting](docs/agent-configuration.md#verify-the-setup). Other machines, HTTPS, offline replicas and capture hooks are covered in the [remote client guide](docs/remote-client-setup.md). If no installer matches your system, build from source below.

### Build from source instead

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

## Supported agents and platforms

| Capability | Claude Code | Codex | Other MCP clients |
| --- | --- | --- | --- |
| Read and write memory through Engram tools | Yes | Yes | Yes, if the client can call an MCP server |
| Passive session capture and recall (opt-in) | Yes | Yes | No. Memory access is manual |
| Verified in the demo above | Yes | Yes | Not tested |

| Platform | Server | Client (optional) |
| --- | --- | --- |
| macOS, Apple silicon | Disk image, ad hoc signed, not notarized | Disk image, ad hoc signed, not notarized |
| Linux x64 (glibc, systemd) | Debian package, beta | Debian package, beta |
| Other platforms | Build from source ([see Quick start](#build-from-source-instead)) | Build from source |

**Engram Client is optional.** Install it on other computers if you want a local dashboard, background delivery, or offline workspace replicas. A single computer needs only the Server. **Dream needs a configured model.** Search, notes, handoffs and vault maintenance work without one.

## How Dream works

Dream reads the material it is allowed to see and proposes insights, each linked to the notes it came from. Run it manually or enable the scheduler. It needs a configured model; see [model and privacy settings](docs/intelligence.md). Remote models need explicit opt-in.

**Illustrative example.** Suppose one project's notes record a Python service that exposes a typed API, and an unrelated project's notes record a JavaScript front end that struggles with hand-written API calls. Dream could propose:

> **Hypothesis:** Generate the JavaScript client from the Python service's API schema.
> **Evidence:** the API-schema note in project A; the hand-written-client note in project B.
> **Counterargument and test plan:** included with the proposal.

This is a made-up example of the shape of a proposal, not output from a real run. Dream output stays a hypothesis with a counterargument and a test plan; it never becomes fact on its own.

**Review step.** Proposals wait in **Dream & wiki** until you approve or reject them. Approval re-checks that the evidence exists and is readable, then writes the result to the vault. Rejection records a reason. Wiki changes go through **Wiki review**. See [Dream hypotheses and the review workflow](docs/intelligence.md#dream-hypotheses) and the [scheduler guide](docs/adaptive-intelligence.md).

![Engram Dream & wiki dashboard showing a completed run, elapsed time, and proposal counts.](docs/images/dream.webp)

*The screenshots in this README show a synthetic demo vault. The completed Dream run used a scripted test model.*

## How data is stored

Use **workspaces** for project notes, decisions, tasks, and handoffs. Add collections inside a workspace when you need finer organization or access control. Use the **wiki** for reviewed, reusable knowledge. **Shared**, **Profile**, and **Discoveries** are other global areas with their own permissions.

![Engram vault layout showing workspace and global buckets, canonical Markdown storage, and rebuildable indexes.](docs/images/database-architecture.svg)

The vault preserves imported files and accepted revisions. Edits, deletes, and restores append revisions through Engram, and the committed journal records their history. Search indexes, including optional SQLite, can be rebuilt from the vault. In a server-backed setup, the server owns the vault location and agents connect through the server endpoint. See [storage and recovery](docs/storage-format.md) and [security and permissions](docs/security.md).

### See what’s happening

The server dashboard shows storage and index health, workspaces, connected clients, capture, and scheduled jobs. Start with **Overview** to see what needs attention, then open **Dream & wiki** to inspect learning activity and proposals.

![Engram Server Overview showing vault integrity, search index, job queue, and the latest Dream run.](docs/images/dashboard.webp)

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

## Documentation and contributing

| I want to… | Start here |
| --- | --- |
| Connect Codex, Claude Code, or another supported client | [Agent setup](docs/agent-configuration.md) · [Integrations](integrations/README.md) |
| Configure capture, recall, or offline access | [Memory](docs/memory.md) · [Remote clients and replicas](docs/remote-client-setup.md) |
| Import a wiki or search saved material | [Wiki import](docs/wiki-import.md) · [Search and context](docs/search.md) |
| Configure Dream, a model, or the scheduler | [Dream and intelligence](docs/intelligence.md#dream-hypotheses) · [Scheduler](docs/adaptive-intelligence.md) |
| Operate the server | [Dashboard](docs/dashboard.md) · [Operations](docs/operations.md) |

## Project status and privacy

Engram is an **early preview**. Expect rough edges and changes between builds. Current macOS installers are ad hoc signed and **not notarized**, and Linux builds are beta.

- Your vault stays on the computer you choose. Engram makes no model calls unless you configure a model, and remote models need explicit opt-in.
- Agents receive scoped credentials and see only the workspaces you grant them. Credentials stay out of chat and logs.
- Passive capture is off until you consent. Capture only what you are comfortable storing.
- Installer update checks send public release queries to GitHub without vault data or credentials.

See [security and permissions](docs/security.md).

## Contributing and feedback

Bug reports, setup problems and ideas are welcome in [GitHub Issues](https://github.com/zezhuyu/Engram/issues). To contribute code, start with [Develop Engram](#develop-engram) and run `npm run verify` before opening a pull request. Please make vault writes through the SDK or CLI.

## License

Engram is licensed under the [MIT License](LICENSE). Bundled third-party components retain their own licenses.
