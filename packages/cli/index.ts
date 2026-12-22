import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { queryCommand, lineGrep, STREAM_COMMANDS, STREAMED } from './query.js';
import { detectUnix, unixMain } from './unix.js';
import { resolve } from 'node:path';
import { initializeProject, previewProjectInit, refreshContext, type Host } from '../project-init.js';
import { projectDoctor } from '../memory/project-doctor.js';
import { runContextHook } from '../memory/context-hook.js';
import { trustEngramCodexHooks } from '../memory/codex-trust.js';
import { recordHandoffState, runHandoffHook } from '../memory/handoff-hook.js';
import { localSink, pathsFromHookPayload, reconcile, remoteSink, syncFile, syncReport } from '../memory/file-sync.js';
import { readBinding } from '../core/project-binding.js';
import { isTrusted } from '../core/project-trust.js';
import { captureForUser, insideProject, setUserPaused, setupUser, uninstallUser, userStatus } from '../memory/user-setup.js';
import { manageInstructions, type InstructionHost } from '../memory/global-instructions.js';
import { touchActivity } from '../adaptive/activity.js';
import { mapCommand, remoteTarget, runRemote, usesServer } from './remote.js';
import { findTrustedBinding } from '../core/project-trust.js';
import { dashboardUrl, manageClientService, runClientDaemon } from './service.js';
import { createHttpCredential, credentialAudit, revokeHttpCredential, rotateHttpCredential, updateHttpCredentialPermissions } from '../mcp/credentials.js';
import { createRegistration, revokeRegistration } from '../memory/capture.js';
import { drainRemoteCaptureSpool, queueRemoteCapture } from '../memory/remote-spool.js';
import type { JobKind } from '../intelligence/index.js';
import { Engram, Vault, MDBError, OWNER, resolveRoot, createAdapter, captureFromHook, readStdin, recordExplicit, drainSpool, sweepAbandoned, spoolStats, listRegistrations, type MemorySearchRequest, type MemoryEventType, type InsightCategory, recordFeedback, rateDiscovery, resetLearning, learnedParams, familyOf, type RankingLabel, staleDiscoveries, readStats, type DiscoveryOutcome, type DreamMode, createProviderFromConfig, refreshRelevance, readRanking, clearRanking, relevanceStatus, showModel, setModel, testModel, isBuiltinProvider, effectiveProvider, type ModelProvider, type Scope, type PutInput, type PatchInput, CHAT_PROVIDERS, projectKeyOf, importChatEvents, parseGenericJson, parseChatGptExport, parseChatGptZip, parseClaudeExport, parseClaudeZip, parseGeminiTakeoutActivity, parseGeminiTakeoutZip, parseGenericJsonl } from '../sdk/index.js';
import { wikiImport } from './wiki-import.js';
import { wikiRetireWorkspace } from './wiki-retire.js';
import { manageShim } from './shim.js';
import { activeDomains, parseDomains, sanitizeDomainProposal, seedRegistry, suggestDomains } from '../profile/domains.js';
import { discoverPreferenceDomains, readDomainRegistry, setDomainAutoApply, verifyDomainEvidence, writeDomainRegistry } from '../profile/domain-registry.js';
import { unbindProject } from '../project-unbind.js';
import { DOMAIN_CLASSIFICATION_PROMPT } from '../models/prompts.js';

/** Builds the vault-configured built-in provider (openai, ollama, openai-compatible). Returns undefined, with a stderr note, when unavailable. */
async function configuredProvider(root: string): Promise<ModelProvider | undefined> {
  let config; try { config = await new Vault(root).config(); } catch { return undefined; }
  if (!isBuiltinProvider(effectiveProvider(config.model))) return undefined;
  try { return createProviderFromConfig(config.model); }
  catch (error) { if (error instanceof MDBError && ['CAPABILITY_UNAVAILABLE'].includes(error.code)) { process.stderr.write(`model provider unavailable: ${error.message}\n`); return undefined; } throw error; }
}

const HELP = `mdb — Markdown-native agent knowledge database
Usage: mdb COMMAND [arguments] [--root PATH] [--json]

mcp-proxy --url URL --token-env VAR [--workspace ID] [--outbox DIR] [--transport-trust tailscale]   stdio proxy for an agent host; keeps task/note/handoff writes locally while the server is unreachable and sends them when it returns
remote mode: any client runs these against the server instead of a local vault when --server URL [--token-env VAR] [--workspace ID] is given, ENGRAM_URL is set, or the current project is bound to a server (--root or --local forces a local vault)
service install|uninstall|status|start|stop|logs [--platform macos|linux] [--url URL --token-file F] [--workspace ID] [--project-dir D] [--dry-run]   manage the per-user outbox delivery daemon
shim install|status|remove [--dir PATH] [--json] [--dry-run]   manage the PATH launcher; never replaces or removes a foreign command
service dashboard-url [--role client|server]   print the safe local dashboard URL and first-time setup state as JSON
    search | grep | context | get | history | put | patch | workspace list|create | collection list | memory recent|timeline|search|get | chat account|project|import|list|get|search | insight search | capabilities
memory project list | observe NAME [--host H] [--cwd-hash H] | link KEY --workspace W [--create-workspace] | remap KEY --workspace W | unlink KEY | ignore KEY | backfill KEY [--apply] [--limit N]
chat account register|revoke|list --provider chatgpt|claude|gemini|generic --account ID [--label LABEL]
chat client register --provider P --account A --principal ACTOR --consent   owner-consented Engram-controlled two-way chat capture
chat project create|link --provider P --account A --project ID --workspace W [--name N] | remap|unlink --expected-version N | list|resolve
chat import preview|run|resume --provider P --account A --file PATH --format generic-json|generic-jsonl|chatgpt-json|chatgpt-zip|claude-json|claude-zip|gemini-takeout-json|gemini-takeout-zip [--batch ID --membership standalone|member|unknown]
chat import status --batch ID | list [filters] | get --conversation ID [filters] | search --query TEXT [filters]
    task upsert --id ID --title T --status S [--body B] [--expected-revision R | --as-of TIME]    note upsert --id ID --title T (--body B | --file F)    handoff write --session ID --state ended|interrupted [--completed a,b --next ... --blockers ... --files ... --open-tasks ...]
    remote tools | remote call TOOL --input JSON      (every server tool; task/note/handoff writes made while the server is unreachable are kept in the local outbox and merged in later)
outbox [drain --url URL --token-env VAR [--workspace ID] | watch --url URL (--token-env VAR | --token-file F) [--workspace ID] [--project-dir D] [--interval-sec N] [--exit-when-empty-sec N] | watch-unit --url URL --token-file F [--platform macos|linux] | log [--limit N]]   what is waiting on this machine (queued, conflicts, rejected); drain sends it now; log is the timestamped record
dashboard [--host ADDR] [--port N] [--open] [--allow-remote] [--client] [--reset-password] | credential create|list|revoke  password dashboard; remote admin is opt-in with MDB_DASHBOARD_REMOTE_ADMIN=true
storage status | breakdown | cleanup --dry-run   report logical storage paths/usage and preview only positively marked orphan scratch (nothing is deleted)
replica epoch status [--scope workspace:ID] | bump [--scope workspace:ID]   invalidate replica cursors after a server restore
replica init --server URL --token-file F [--name LABEL] | add WORKSPACE [--id ID] [--force] | remove WORKSPACE [--id ID] [--purge-local --yes] | list | status [--id ID] [--json] | sync [--id ID] [--once] | conflicts list|show|resolve|discard [--id ID] | resync [--id ID] | verify [--id ID] | daemon [--id ID] [--interval-s N] [--debounce-ms N]
wiki lint [--scope S ...] [--check CODE ...] [--min-severity error|warning|info] [--limit N] [--propose [--dry-run]]   deterministic ACL-safe wiki lint and pending proposal generation
wiki import [--target wiki --namespace SLUG | --workspace ID] --from DIR [--raw DIR] [--label TEXT] [--max-bytes N] [--dry-run] | wiki import verify --from DIR [--raw DIR] (--namespace SLUG | --workspace ID)   owner-only migration and hash verification
wiki retire-workspace --workspace NAME --into-wiki-verified [--allow-leftovers] [--dry-run] | --restore NAME   verify, tombstone or restore imported workspace copies
wiki propose retire --page ID --revision REV --reason TEXT | restore --page ID --to-revision REV --revision CURRENT --reason TEXT | rename --page ID --revision REV --title NEW | merge --target ID --revision REV --source ID:REV ... --title T (--body T | --file F) --evidence URI:REV[:SPAN] ... --reason TEXT
wiki proposals [--status pending|approved|rejected]   list visible reviewed wiki changes; trusted host reviews with intelligence approve|reject
model show | test | set (--local-agent [claude|codex|auto] | --api URL [--model NAME] [--api-key-env VAR|--api-key-ref NAME] [--allow-network]) [--allow-private-to-remote] [--no-check]
    one vault-wide model switch for profile/insight collection, dream and project insight relevance; keys come from private secret files or the environment

init [--no-sqlite] [--postgres] Initialize a vault (Markdown is canonical)
init --project --host claude-code|codex [--no-local-mcp] [--project-dir PATH] [--settings-path PATH] [--mcp-url URL --token-env NAME]
                               [--registration REG_ID --principal ACTOR --consent]
                               Initialize project memory, host capture, and AGENTS.md/CLAUDE.md
                               [--hosts claude-code,codex|auto instead of --host] [--workspace ID] [--profile-in-files|--no-profile-in-files] [--trust-codex-hooks] [--approve-engram-tools] [--dry-run]: previews project file changes; never writes project or vault state
setup --user --consent --hosts H --mcp-url URL --token-env NAME --registration REG --principal ACTOR [--workspace personal] [--exclude PATTERN,...] [--include PATTERN,...] [--claude-instructions-path PATH] [--codex-instructions-path PATH]
                               One-time user-level capture for EVERY project (also --show --pause --resume --uninstall)
instructions install|refresh|status|remove --host claude-code|codex|both [--dry-run] [--claude-instructions-path PATH] [--codex-instructions-path PATH] [--json]
notes sync [--project-dir PATH] [--report]          Synchronize approved Markdown files (needs init --file-sync-consent)
project trust-codex-hooks [--yes] [--project-dir PATH] | unbind --root DIR [--dry-run] [--json]   trust this project's hooks or reverse only manifest-recorded init changes
project refresh-context [--project-dir PATH] [--remote]   Rewrite the managed blocks from the current accepted profile
doctor --project [--project-dir PATH] [--no-probe]        Per-feature PASS/INCOMPLETE/DISABLED/FAIL/NOT_RUN report for this project
doctor | verify | recover | reconcile
credential permissions-template --agent [--workspace ID[,ID...]] | create --actor ID --permissions SCOPE:read,SCOPE:write | rotate ID [--permissions ...] | permissions ID --permissions LIST | revoke ID | audit
workspace create ID | list | info ID | describe ID --description TEXT | reactivate NAME | grant ID ACTOR --permissions read,write | revoke ID ACTOR
collection create ID --workspace ID | list --workspace ID | info ID --workspace ID
put --scope workspace:ID[:COLLECTION] --kind note --title TITLE --body TEXT [--file PATH]
get ID [--revision REV] | patch ID --revision REV [--body TEXT] | delete ID --revision REV
history ID | diff ID FROM TO | restore ID REV --revision CURRENT
ingest PATH --scope SCOPE       Explicit local source only; bytes preserved
grep TEXT [--regex] | search QUERY --mode keyword|semantic|hybrid|auto [--scope SCOPE]
links ID | backlinks ID | related ID --depth N
context --task TEXT --scope SCOPE --budget-tokens N
promote ID --to shared|wiki|discoveries --review --body SANITIZED_TEXT
session start --scope SCOPE | observe --session ID --body TEXT | end --session ID
profile show | propose --scope SCOPE | proposals | approve ID [--confirm-sensitive] [--confirm-hypothesis] | reject ID --reason TEXT | reconcile
profile correct --key SLUG --claim TEXT --category preference|goal|interest|capability|working_style|knowledge_gap [--workspace W] [--reason T] [--source URI --revision R --span QUOTE] | profile project
intelligence run --job index|profile|wiki|memory|reflect|dream
intelligence run --snapshot now --stage daily [--key IDEMPOTENCY_KEY]   (sealed-snapshot daily cycle: workspaces -> global profile -> dream)
intelligence schedule status|configure|pause|resume|tick|worker|service launchd|systemd [--label L] [--log FILE] [--interval-s N]|events   configure: --enable|--disable --timezone IANA --time HH:MM --quiet-start HH:MM --quiet-end HH:MM --mode adaptive|fixed --auto-accept none|low-risk --include A,B --exclude C
intelligence cycles list | cycles show ID
workspace daily list --workspace ID [--from DATE --to DATE] | daily show --workspace ID --date YYYY-MM-DD | changes --workspace ID --since DATE
dream rate ID --label useful|not_useful|duplicate|incorrect|needs_evidence --note T [--origin real-user|validated-evidence|synthetic|simulated-reviewer] | dream learning status [--as-of-version N] | dream learning reset --note T | dream run [--mode micro|deep|strategic] [--background] | dream feedback ID --outcome tested|validated|rejected|superseded --note T [--by user|experiment --evidence URI@REV] | dream status | dream list [--status S]
jobs status | retry JOB_ID [--run] | dismiss JOB_ID [--note TEXT] | index status|rebuild|sync|verify
query --json '{AST}' | --file F [--format table|json|jsonl|text] [--explain] | query save NAME --scope S --file F | query capabilities
cat ID | grep PATTERN --path ID | head|tail -n N | cut -c R | sed SCRIPT | trim | split -d D | replace A B | uniq | distinct | sort --by f:desc | select|pluck|count|sum|avg|min|max   (stream aliases read JSONL from stdin)
embed status | sync [--max-objects N] | clear | model preview|download|status|remove|test [--yes] (explicit local bge-m3 management)
memory recent|timeline|range|search|grep|get   (secondary recall; use your host's native memory first)
memory adapter detect|install|status|uninstall --host claude-code|codex [--consent --principal P --workspace W]
  remote offline buffer: with --mcp-url add --offline-buffer so task/note/handoff writes made while the server is unreachable are kept on this machine, then merged into the server's version (like git) and deleted locally when it returns
remote hooks: add --mcp-url https://HOST/mcp --token-env ENV --registration REG_ID
memory register --host claude-code|codex --principal ACTOR --workspace W --consent
memory revoke --registration REG_ID | memory drain-remote --token-env ENV
memory record --registration R --type note.created|decision|finding|task.completed --session S --text T | memory drain|sweep|status|capabilities | insight search QUERY | capabilities
skills list | show NAME | run NAME [--input JSON]
backup PATH | backup restore SOURCE DESTINATION

Examples:
  mdb init --root ./vault --no-sqlite
  mdb workspace create research --root ./vault
  mdb put --root ./vault --workspace research --kind note --title Example --body 'Authored note'
  mdb grep note --root ./vault --scope workspace:research --json
The CLI is a trusted local owner. MCP hosts must separately assign identity and grants.
No configured model means deterministic maintenance only. No implicit downloads or conversation scanning.
`;
type Flags = Record<string, string | boolean>;
function parse(argv: string[]): { args: string[]; flags: Flags } {
  const args: string[] = [], flags: Flags = {};
const switches = new Set(['local', 'enable', 'disable', 'json', 'help', 'no-sqlite', 'postgres', 'project', 'file-sync-consent', 'offline-buffer', 'no-local-mcp', 'no-profile-in-files', 'profile-in-files', 'no-instructions', 'trust-codex-hooks', 'approve-engram-tools', 'yes', 'force', 'purge-local', 'take-server', 'take-local', 'once', 'hook', 'user', 'agent', 'show', 'report', 'pause', 'resume', 'uninstall', 'no-probe', 'remote', 'allow-remote', 'allow-network', 'allow-private-to-remote', 'no-check', 'regex', 'case-sensitive', 'allow-fallback', 'include-history', 'review', 'reviewed', 'consent', 'dry-run', 'apply', 'run', 'into-wiki-verified', 'allow-leftovers', 'allow-root', 'propose', 'quiet', 'sensitive', 'confirm-sensitive', 'confirm-hypothesis', 'explain', 'meta', 'coerce', 'no-shared', 'allow-cursor-drift', 'stdin', 'first', 'all', 'open', 'client', 'reset-password', 'discover', 'recheck', 'create-workspace']);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') { args.push(...argv.slice(i + 1)); break; }
    if (!token.startsWith('--')) { args.push(token); continue; }
    const [key, ...parts] = token.slice(2).split('=');
    if (parts.length) {
      const value = parts.join('=');
      flags[key!] = ['scope', 'check', 'source', 'evidence'].includes(key!) && typeof flags[key!] === 'string' ? `${flags[key!] as string},${value}` : value;
    }
    else if (switches.has(key!)) flags[key!] = true;
    else { const value = argv[++i]; if (!value || value.startsWith('--')) throw new MDBError('INVALID_ARGUMENT', `--${key} requires a value`); flags[key!] = ['scope', 'check', 'source', 'evidence'].includes(key!) && typeof flags[key!] === 'string' ? `${flags[key!] as string},${value}` : value; }
  }
  return { args, flags };
}
function text(flags: Flags, name: string, fallback?: string): string | undefined { return typeof flags[name] === 'string' ? flags[name] as string : fallback; }
function instructionOverrides(flags: Flags) { return { ...(text(flags, 'claude-instructions-path') ? { claudeInstructionsPath: text(flags, 'claude-instructions-path')! } : {}), ...(text(flags, 'codex-instructions-path') ? { codexInstructionsPath: text(flags, 'codex-instructions-path')! } : {}) }; }
function required(value: string | undefined, name: string): string { if (!value) throw new MDBError('INVALID_ARGUMENT', `${name} is required`); return value; }
/** Provenance of a feedback label; the default (real-user) applies when the flag is absent. */
function origin(flags: Flags): 'real-user' | 'validated-evidence' | 'synthetic' | 'simulated-reviewer' { const value = text(flags, 'origin'); if (!['real-user', 'validated-evidence', 'synthetic', 'simulated-reviewer'].includes(value ?? '')) throw new MDBError('INVALID_ARGUMENT', '--origin must be real-user, validated-evidence, synthetic or simulated-reviewer'); return value as never; }
function number(flags: Flags, name: string): number | undefined { const value = text(flags, name); if (value === undefined) return undefined; const n = Number(value); if (!Number.isSafeInteger(n) || n < 1) throw new MDBError('INVALID_ARGUMENT', `--${name} must be a positive integer`); return n; }
const list = (flags: Flags, name: string): string[] | undefined => text(flags, name)?.split(',').map(s => s.trim()).filter(Boolean);
/** `mdb memory ...`: passive capture hook, spool draining, adapters, and on-demand recall. */
async function memoryCommand(client: Engram, root: string, sub: string | undefined, third: string | undefined, fourth: string | undefined, flags: Flags): Promise<unknown> {
  if (process.env.MDB_BACKGROUND_PIPELINE === '1' && ['capture', 'context', 'handoff-check'].includes(sub ?? '')) return '';
  if (sub === 'capture') { // lifecycle hook: silent, fail-open, never touches the vault or a model
    try {
      const input = await readStdin();
      if (text(flags, 'project-root') && !(await insideProject(input, text(flags, 'project-root')!))) return ''; // a hook is installed once per machine but belongs to one project
      if (flags.user) { await captureForUser(required(text(flags, 'host'), '--host'), input); return ''; }
      if (text(flags, 'remote-url')) {
        const token = process.env[required(text(flags, 'token-env'), '--token-env')];
        await queueRemoteCapture({ url: required(text(flags, 'remote-url'), '--remote-url'), registrationId: required(text(flags, 'registration'), '--registration'), token, payload: JSON.parse(input) });
      } else await captureFromHook({ root, host: required(text(flags, 'host'), '--host'), registrationId: required(text(flags, 'registration'), '--registration') }, input);
    } catch { /* the host must never be affected */ }
    return '';
  }
  if (sub === 'project') {
    const registry = client.agentProjects, action = third;
    if (action === 'list') return registry.list();
    if (action === 'observe') {
      await registry.ensureRegistry();
      const displayName = required(fourth, 'project name');
      return registry.observe(projectKeyOf(displayName), { displayName, ...(text(flags, 'host') ? { host: text(flags, 'host')! } : {}), ...(text(flags, 'cwd-hash') ? { cwdHash: text(flags, 'cwd-hash')! } : {}) });
    }
    await registry.ensureRegistry();
    const key = required(fourth, 'project key');
    if (action === 'link') {
      const linked = await registry.link(key, required(text(flags, 'workspace'), '--workspace'), { ...(flags['create-workspace'] === true ? { createWorkspace: true } : {}), ...(text(flags, 'description') ? { description: text(flags, 'description')! } : {}) });
      const preview = await registry.moveProjectEvents(key);
      process.stderr.write(`Backfill preview: ${preview.planned} planned, ${preview.skippedAlreadyMoved} already moved, ${preview.errors.length} errors. Run 'mdb memory project backfill ${key} --apply' to move them.\n`);
      return linked;
    }
    if (action === 'remap') return registry.remap(key, required(text(flags, 'workspace'), '--workspace'));
    if (action === 'unlink') return registry.unlink(key);
    if (action === 'ignore') return registry.ignore(key);
    if (action === 'backfill') return registry.moveProjectEvents(key, { apply: flags.apply === true, ...(number(flags, 'limit') ? { limit: number(flags, 'limit')! } : {}) });
    throw new MDBError('INVALID_ARGUMENT', 'usage: mdb memory project list|observe NAME|link KEY --workspace W|remap KEY --workspace W|unlink KEY|ignore KEY|backfill KEY [--apply] [--limit N]');
  }
  if (sub === 'context') { // SessionStart hook: prints host injection output only; silent and fail-open
    try { const result = await runContextHook({ host: required(text(flags, 'host'), '--host'), stdin: await readStdin(), ...(text(flags, 'project-root') ? { projectRoot: text(flags, 'project-root')! } : {}), ...(flags.user ? { user: true } : {}), ...(text(flags, 'root') ? { root: text(flags, 'root')! } : {}), ...(text(flags, 'format') ? { format: text(flags, 'format') as 'claude' | 'text' } : {}) }); return result.output; }
    catch { return ''; }
  }
  if (sub === 'handoff-check') { // Stop hook: asks the agent (once) to write the handoff; silent otherwise
    try { const result = await runHandoffHook({ host: required(text(flags, 'host'), '--host'), stdin: await readStdin(), ...(text(flags, 'project-root') ? { projectRoot: text(flags, 'project-root')! } : {}), ...(text(flags, 'root') ? { root: text(flags, 'root')! } : {}) }); if (result.outcome !== 'skipped' || !/outside this project/.test(result.reason)) await recordHandoffState(text(flags, 'host')!, result); return result.output; }
    catch { return ''; }
  }
  if (sub === 'drain') { const r = await drainSpool(root, { limit: number(flags, 'limit') }); return flags.quiet ? '' : r; }
  if (sub === 'record') return recordExplicit(root, required(text(flags, 'registration'), '--registration'), { type: required(text(flags, 'type'), '--type') as 'decision', sessionId: required(text(flags, 'session'), '--session'), text: required(text(flags, 'text'), '--text'), ...(text(flags, 'title') ? { title: text(flags, 'title')! } : {}), ...(text(flags, 'speaker') ? { speaker: text(flags, 'speaker') as 'user' } : {}) });
  if (sub === 'register') return createRegistration(client.vault, { host: required(text(flags, 'host'), '--host'), principalId: required(text(flags, 'principal'), '--principal'), workspaceId: required(text(flags, 'workspace'), '--workspace'), ...(text(flags, 'collection') ? { collectionId: text(flags, 'collection')! } : {}), ...(list(flags, 'capture') ? { capture: list(flags, 'capture') as MemoryEventType[] } : {}), ...(list(flags, 'exclude') ? { excludePatterns: list(flags, 'exclude')! } : {}), consent: flags.consent === true });
  if (sub === 'revoke') return revokeRegistration(root, required(text(flags, 'registration'), '--registration'));
  if (sub === 'drain-remote') { const token = process.env[required(text(flags, 'token-env'), '--token-env')]; if (!token) throw new MDBError('INVALID_ARGUMENT', 'Remote bearer token environment variable is empty'); return drainRemoteCaptureSpool({ token }); }
  if (sub === 'sweep') return sweepAbandoned(client.vault, { timeoutMs: (number(flags, 'timeout-minutes') ?? 60) * 60_000 });
  if (sub === 'status') return { registrations: (await listRegistrations(root)).map(r => ({ id: r.id, host: r.host, workspaceId: r.workspaceId, collectionId: r.collectionId ?? null, capture: r.capture, settingsPath: r.settingsPath ?? null })), spool: await spoolStats(root) };
  if (sub === 'capabilities') return client.capabilities();
  if (sub === 'adapter') {
    const host = required(text(flags, 'host'), '--host'); const adapter = createAdapter(host, { root, ...(text(flags, 'settings-path') ? { settingsPath: text(flags, 'settings-path')! } : {}) });
    const action = required(third, 'adapter action (detect|install|status|uninstall)');
    if (action === 'detect') return adapter.detect(); if (action === 'status') return adapter.status(); if (action === 'uninstall') return adapter.uninstall();
    if (action === 'install') { const projectRoot = text(flags, 'project-root'); const installed = await adapter.install({ ...(projectRoot ? { projectRoot: resolve(projectRoot) } : {}), consent: flags.consent === true, dryRun: flags['dry-run'] === true, principalId: required(text(flags, 'principal'), '--principal'), workspaceId: required(text(flags, 'workspace'), '--workspace'), ...(text(flags, 'collection') ? { collectionId: text(flags, 'collection')! } : {}), ...(list(flags, 'capture') ? { capture: list(flags, 'capture') as MemoryEventType[] } : {}), ...(list(flags, 'exclude') ? { excludePatterns: list(flags, 'exclude')! } : {}), ...(text(flags, 'mcp-url') ? { mcpUrl: text(flags, 'mcp-url')! } : {}), ...(text(flags, 'token-env') ? { tokenEnv: text(flags, 'token-env')! } : {}), ...(text(flags, 'registration') ? { registrationId: text(flags, 'registration')! } : {}) }); return projectRoot ? installed : { ...installed, warnings: ['These hooks live in the host\'s user-level settings file and fire for EVERY project on this machine, not only this workspace\'s project. Add --project-root PATH to limit them to one project, or use `mdb init --project`, which does that for you.'] }; }
    throw new MDBError('INVALID_ARGUMENT', 'Unknown adapter action');
  }
  const request = (mode: MemorySearchRequest['mode'], query?: string): MemorySearchRequest => ({
    mode, ...(query ? { query } : {}), ...(text(flags, 'scope') ? { scope: text(flags, 'scope') as MemorySearchRequest['scope'] } : {}), ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), ...(text(flags, 'collection') ? { collectionId: text(flags, 'collection')! } : {}),
    ...(text(flags, 'from') ?? text(flags, 'since') ? { from: (text(flags, 'from') ?? text(flags, 'since'))! } : {}), ...(text(flags, 'to') ?? text(flags, 'until') ? { to: (text(flags, 'to') ?? text(flags, 'until'))! } : {}), ...(list(flags, 'types') ? { types: list(flags, 'types')! } : {}),
    ...(text(flags, 'session') ? { sessionId: text(flags, 'session')! } : {}), ...(text(flags, 'around') ? { aroundId: text(flags, 'around')! } : {}), ...(number(flags, 'window') ? { window: number(flags, 'window')! } : {}), ...(number(flags, 'limit') ? { limit: number(flags, 'limit')! } : {}),
    ...(text(flags, 'cursor') ? { cursor: text(flags, 'cursor')! } : {}), ...(text(flags, 'detail') ? { detail: text(flags, 'detail') as MemorySearchRequest['detail'] } : {}), ...(number(flags, 'budget-tokens') ? { tokenBudget: number(flags, 'budget-tokens')! } : {})
  });
  if (sub === 'recent') return client.memory.recent(request('recent')); if (sub === 'timeline') return client.memory.timeline(request('timeline')); if (sub === 'range') return client.memory.timeRange(request('time_range'));
  if (sub === 'get') return client.memory.get(required(text(flags, 'ids'), '--ids').split(',').filter(Boolean), { ...(number(flags, 'budget-tokens') ? { tokenBudget: number(flags, 'budget-tokens')! } : {}) });
  if (sub === 'grep') return client.memory.query(request(flags.regex ? 'regex' : 'grep', required(third, 'query')));
  if (sub === 'search') return client.memory.query(request((text(flags, 'mode') ?? 'auto') as MemorySearchRequest['mode'], third));
  throw new MDBError('INVALID_ARGUMENT', 'Unknown memory command. Run mdb help.');
}
function parseScope(flags: Flags): Scope {
  const value = text(flags, 'scope');
  if (value) {
    const pieces = value.split(':');
    if (pieces[0] === 'workspace' && pieces[1] && pieces.length <= 3) return { type: 'workspace', workspaceId: pieces[1], ...(pieces[2] ? { collectionId: pieces[2] } : {}) };
    const area = pieces[0] === 'global' ? pieces[1] : pieces[0];
    if (['wiki', 'shared', 'discoveries', 'profile'].includes(area ?? '') && pieces.length <= 2) return { type: 'global', area: area as 'wiki' | 'shared' | 'discoveries' | 'profile' };
    throw new MDBError('INVALID_ARGUMENT', 'Scope must be workspace:ID[:COLLECTION] or global:AREA');
  }
  return { type: 'workspace', workspaceId: required(text(flags, 'workspace'), '--scope or --workspace'), ...(text(flags, 'collection') ? { collectionId: text(flags, 'collection')! } : {}) };
}
async function body(flags: Flags): Promise<string> { return text(flags, 'file') ? readFile(resolve(text(flags, 'file')!), 'utf8') : required(text(flags, 'body'), '--body or --file'); }
function jsonInput(flags: Flags): Record<string, unknown> { const value = JSON.parse(text(flags, 'input', '{}')!); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MDBError('INVALID_ARGUMENT', '--input must be a JSON object'); return value; }

async function chatFileEvents(file: string, format: string) {
  const info = await stat(file);
  if (!info.isFile()) throw new MDBError('INVALID_INPUT', '--file must be a regular file');
  const limit = format === 'chatgpt-zip' || format === 'claude-zip' || format === 'gemini-takeout-zip' ? 256 * 1024 * 1024 : 64 * 1024 * 1024;
  if (info.size > limit) throw new MDBError('INVALID_INPUT', `Chat export exceeds the ${limit} byte CLI limit`);
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk as Buffer);
  const sourceSha256 = digest.digest('hex');
  if (format === 'generic-jsonl') return { sourceSha256, events: parseGenericJsonl(createReadStream(file)) };
  const bytes = await readFile(file);
  const content = bytes.toString('utf8');
  const parsers: Record<string, () => ReturnType<typeof parseGenericJson>> = {
    'generic-json': () => parseGenericJson(content),
    'chatgpt-json': () => parseChatGptExport(content),
    'chatgpt-zip': () => parseChatGptZip(bytes),
    'claude-json': () => parseClaudeExport(content),
    'claude-zip': () => parseClaudeZip(bytes),
    'gemini-takeout-json': () => parseGeminiTakeoutActivity(content),
    'gemini-takeout-zip': () => parseGeminiTakeoutZip(bytes),
  };
  const parser = parsers[format];
  if (!parser) throw new MDBError('INVALID_ARGUMENT', 'Unsupported --format; use generic-jsonl, generic-json, chatgpt-json|zip, claude-json|zip, or gemini-takeout-json|zip');
  return { sourceSha256, events: parser() };
}

async function chatCommand(client: Engram, sub: string | undefined, action: string | undefined, flags: Flags): Promise<unknown> {
  const registry = client.chatProjects;
  if (sub === 'account') {
    if (action === 'list') return registry.listSourceAccounts();
    const provider = required(text(flags, 'provider'), '--provider') as typeof CHAT_PROVIDERS[number];
    if (!(CHAT_PROVIDERS as readonly string[]).includes(provider)) throw new MDBError('INVALID_ARGUMENT', 'Unsupported provider');
    const account = required(text(flags, 'account'), '--account');
    if (action === 'register') return registry.registerSourceAccount({ provider, sourceAccountId: account, ...(text(flags, 'label') ? { label: text(flags, 'label')! } : {}) });
    if (action === 'revoke') return registry.revokeSourceAccount(provider, account);
    throw new MDBError('INVALID_ARGUMENT', 'usage: chat account register|revoke|list --provider P --account ID');
  }
  if (sub === 'client') {
    if (action !== 'register') throw new MDBError('INVALID_ARGUMENT', 'usage: chat client register --provider P --account A --principal ACTOR --consent');
    const provider = required(text(flags, 'provider'), '--provider') as typeof CHAT_PROVIDERS[number];
    if (!(CHAT_PROVIDERS as readonly string[]).includes(provider)) throw new MDBError('INVALID_ARGUMENT', 'Unsupported provider');
    return createRegistration(client.vault, {
      host: 'engram-chat-client', principalId: required(text(flags, 'principal'), '--principal'), workspaceId: 'personal',
      consent: flags.consent === true, chatSource: { provider, sourceAccountId: required(text(flags, 'account'), '--account') },
      capture: ['user.message', 'assistant.message']
    });
  }
  if (sub === 'project') {
    if (action === 'list') return registry.listProjects();
    const provider = required(text(flags, 'provider'), '--provider') as typeof CHAT_PROVIDERS[number];
    if (!(CHAT_PROVIDERS as readonly string[]).includes(provider)) throw new MDBError('INVALID_ARGUMENT', 'Unsupported provider');
    const sourceAccountId = required(text(flags, 'account'), '--account');
    const externalProjectId = text(flags, 'project');
    if (action !== 'resolve' && !externalProjectId) throw new MDBError('INVALID_ARGUMENT', '--project is required');
    if (action === 'create') return registry.createWorkspaceAndLink({ provider, sourceAccountId, externalProjectId: externalProjectId!, projectName: text(flags, 'name', externalProjectId)!, workspaceId: required(text(flags, 'workspace'), '--workspace'), ...(text(flags, 'description') ? { description: text(flags, 'description')! } : {}) });
    if (action === 'link') return registry.linkProject({ provider, sourceAccountId, externalProjectId: externalProjectId!, projectName: text(flags, 'name'), workspaceId: required(text(flags, 'workspace'), '--workspace') });
    if (action === 'remap') return registry.remapProject({ provider, sourceAccountId, externalProjectId: externalProjectId!, workspaceId: required(text(flags, 'workspace'), '--workspace'), expectedVersion: number(flags, 'expected-version')! });
    if (action === 'unlink') return registry.unlinkProject({ provider, sourceAccountId, externalProjectId: externalProjectId!, expectedVersion: number(flags, 'expected-version')! });
    if (action === 'resolve') {
      const membership = required(text(flags, 'membership'), '--membership') as 'member' | 'standalone' | 'unknown';
      return registry.resolveProject({ provider, sourceAccountId, ...(externalProjectId ? { externalProjectId } : {}), membership });
    }
    throw new MDBError('INVALID_ARGUMENT', 'usage: chat project create|link|remap|unlink|list|resolve');
  }
  if (sub === 'import') {
    if (action === 'status') {
      const batchId = required(text(flags, 'batch'), '--batch');
      const personal = await client.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal' }] });
      const record = personal.find(doc => doc.kind === 'chat_import_run' && doc.metadata.batchId === batchId);
      return record ? { ...JSON.parse(record.body) as Record<string, unknown>, warnings: personal.filter(doc => doc.kind === 'chat_import_warning' && doc.metadata.batchId === batchId).map(doc => JSON.parse(doc.body) as unknown) } : null;
    }
    if (!['preview', 'run', 'resume'].includes(action ?? '')) throw new MDBError('INVALID_ARGUMENT', 'usage: chat import preview|run|resume|status');
    const provider = required(text(flags, 'provider'), '--provider') as typeof CHAT_PROVIDERS[number];
    if (!(CHAT_PROVIDERS as readonly string[]).includes(provider)) throw new MDBError('INVALID_ARGUMENT', 'Unsupported provider');
    const sourceAccountId = required(text(flags, 'account'), '--account');
    const file = resolve(required(text(flags, 'file'), '--file'));
    const format = required(text(flags, 'format'), '--format');
    const batchId = action === 'resume'
      ? required(text(flags, 'batch'), '--batch (resume requires the original batch ID)')
      : required(text(flags, 'batch', `chat-${Date.now().toString(36)}`), '--batch');
    const parsed = await chatFileEvents(file, format);
    let startOffset = action === 'resume' ? number(flags, 'offset') : undefined;
    if (action === 'resume' && startOffset === undefined) {
      const docs = await client.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal' }] });
      const saved = docs.find(doc => doc.kind === 'chat_import_run' && doc.metadata.batchId === batchId);
      if (!saved) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Import checkpoint not found');
      startOffset = Number((JSON.parse(saved.body) as { nextOffset?: number }).nextOffset);
    }
    const membership = text(flags, 'membership', 'unknown')! as 'member' | 'standalone' | 'unknown';
    if (!['member', 'standalone', 'unknown'].includes(membership)) throw new MDBError('INVALID_ARGUMENT', '--membership must be member, standalone or unknown');
    return importChatEvents(client.vault, registry, parsed.events, { provider, sourceAccountId, batchId, sourceSha256: parsed.sourceSha256, ...(startOffset !== undefined ? { startOffset } : {}), ...(number(flags, 'max-records') ? { maxRecords: number(flags, 'max-records')! } : {}), preview: action === 'preview', membershipForProject: projectId => projectId ? 'member' : membership });
  }
  const scopes = text(flags, 'workspace') ? [{ type: 'workspace' as const, workspaceId: text(flags, 'workspace')! }] : undefined;
  const provider = text(flags, 'provider'), sourceAccountId = text(flags, 'account'), externalProjectId = text(flags, 'project'), role = text(flags, 'role');
  const includeNonUser = flags['include-non-user'] === true || flags['include-non-user'] === 'true';
  if (sub === 'list') return client.chatConversations.list({ ...(scopes ? { scopes } : {}), ...(provider ? { provider } : {}), ...(sourceAccountId ? { sourceAccountId } : {}), ...(externalProjectId ? { externalProjectId } : {}), ...(role ? { role } : {}), ...(text(flags, 'since') ? { since: text(flags, 'since')! } : {}), ...(text(flags, 'until') ? { until: text(flags, 'until')! } : {}), ...(includeNonUser ? { includeNonUser } : {}), ...(number(flags, 'limit') ? { limit: number(flags, 'limit')! } : {}), ...(text(flags, 'cursor') ? { cursor: text(flags, 'cursor')! } : {}) });
  if (sub === 'get') return client.chatConversations.get({ externalConversationId: required(text(flags, 'conversation'), '--conversation'), ...(scopes ? { scopes } : {}), ...(provider ? { provider } : {}), ...(sourceAccountId ? { sourceAccountId } : {}), ...(includeNonUser ? { includeNonUser } : {}), ...(text(flags, 'cursor') ? { cursor: text(flags, 'cursor')! } : {}), ...(number(flags, 'max-messages') ? { maxMessages: number(flags, 'max-messages')! } : {}) });
  if (sub === 'search') return client.chatConversations.search({ query: required(text(flags, 'query'), '--query'), mode: text(flags, 'mode') as 'keyword' | 'grep' | undefined, ...(scopes ? { scopes } : {}), ...(provider ? { provider } : {}), ...(sourceAccountId ? { sourceAccountId } : {}), ...(externalProjectId ? { externalProjectId } : {}), ...(role ? { role } : {}), ...(text(flags, 'since') ? { since: text(flags, 'since')! } : {}), ...(text(flags, 'until') ? { until: text(flags, 'until')! } : {}), ...(includeNonUser ? { includeNonUser } : {}), ...(number(flags, 'limit') ? { limit: number(flags, 'limit')! } : {}), ...(text(flags, 'cursor') ? { cursor: text(flags, 'cursor')! } : {}), ...(text(flags, 'source-cursor') ? { sourceCursor: text(flags, 'source-cursor')! } : {}) });
  throw new MDBError('INVALID_ARGUMENT', 'usage: chat account|project|import|list|get|search');
}

function summarizeRun(r: { cycle?: { id: string; state: string; watermark: number; error?: { category: string; message: string }; workspaces: Record<string, { status: string; outcome?: string }>; global: { status: string }; dream: { status: string; proposals: unknown[] } }; ran: boolean; reason?: string }): unknown {
  const c = r.cycle; return { ran: r.ran, ...(r.reason ? { reason: r.reason } : {}), ...(c ? { cycle: c.id, state: c.state, watermark: c.watermark, workspaces: Object.fromEntries(Object.entries(c.workspaces).map(([k, w]) => [k, w.outcome ?? w.status])), global: c.global.status, dream: c.dream.status, dreams: c.dream.proposals.length, ...(c.error ? { error: `${c.error.category}: ${c.error.message}` } : {}) } : {}) };
}
/** Commands that never change the vault: they must not record activity either (a read leaves the vault byte-identical). */
const READ_ONLY_COMMANDS = new Set(['doctor', 'verify', 'get', 'history', 'diff', 'grep', 'search', 'context', 'links', 'backlinks', 'related', 'query', 'capabilities', 'insight', 'storage', 'dashboard']);
const READ_ONLY_SUBCOMMANDS: Record<string, string[]> = { model: ['show', 'test'], wiki: ['lint', 'proposals'], intelligence: ['proposals'], workspace: ['list', 'info', 'daily', 'changes'], collection: ['list', 'info'], credential: ['audit'], profile: ['show', 'proposals'], jobs: ['status'], index: ['status', 'verify'], memory: ['recent', 'timeline', 'range', 'search', 'grep', 'get', 'status', 'capabilities', 'adapter'], embed: ['status'], skills: ['list', 'show'] };
export function isReadOnlyCommand(command: string | undefined, sub: string | undefined, third?: string, flags?: Flags): boolean { if (!command) return true; if (command === 'wiki' && sub === 'import') return third === 'verify'; if (command === 'query') return sub !== 'save'; if (command === 'memory' && sub === 'adapter') return true; if (command === 'memory' && sub === 'project') return third === 'list' || (third === 'backfill' && flags?.apply !== true); if (command === 'chat') return ['list', 'get', 'search'].includes(sub ?? '') || (sub === 'project' && ['list', 'resolve'].includes(third ?? '')) || (sub === 'account' && third === 'list') || (sub === 'import' && ['preview', 'status'].includes(third ?? '')); return READ_ONLY_COMMANDS.has(command) || (READ_ONLY_SUBCOMMANDS[command]?.includes(sub ?? '') ?? false); }
export async function execute(argv: string[]): Promise<unknown> {
  const { args, flags } = parse(argv);
  const [command, sub, third, fourth] = args;
  if (!command || command === 'help' || flags.help) return HELP;
  if (command === 'replica' && sub === 'epoch' && ['bump','status'].includes(third ?? '')) {
    const { bumpEpoch, epochStatus } = await import('../replication/feed.js');
    const scopeText = text(flags, 'scope');
    const scope = scopeText ? parseScope({ ...flags, scope: scopeText }) : undefined;
    return third === 'status' ? { epochs: await epochStatus(), scope: scopeText ?? '*' } : { epoch: await bumpEpoch(scope), scope: scopeText ?? '*' };
  }
  if (command === 'replica' && sub !== 'epoch') {
    const { initializeReplica, enrollWorkspace, fetchReplicaBlob, republishReplicaOperation, unenrollWorkspace, listReplicaConfigs, openReplica, syncReplica, replicaStatus, resyncWorkspace } = await import('../replication/client.js');
    const id = text(flags, 'id') ?? text(flags, 'name');
    const chooseId = async () => { if (id) return id; const all = await listReplicaConfigs(); if (all.length !== 1) throw new MDBError('INVALID_ARGUMENT', 'Pass --id; this command needs a replica id when zero or multiple replicas are configured'); return all[0]!.replicaId; };
    if (sub === 'init') return initializeReplica({ serverUrl: required(text(flags, 'server'), '--server'), tokenFile: required(text(flags, 'token-file'), '--token-file'), ...(text(flags, 'name') ? { name: text(flags, 'name') } : {}) });
    if (sub === 'list') return { replicas: await listReplicaConfigs() };
    if (sub === 'add') return enrollWorkspace(await chooseId(), required(third, 'workspace'), undefined, flags.force === true);
    if (sub === 'republish') { if(flags.reviewed!==true)throw new MDBError('INVALID_ARGUMENT','inspect the rejected candidate first, then pass --reviewed to create a new origin object');return republishReplicaOperation(await chooseId(),required(third,'operation id'));}
    if (sub === 'fetch-blob') return fetchReplicaBlob(await chooseId(), required(text(flags,'workspace'),'--workspace'), required(third,'sha256 digest'));
    if (sub === 'remove') { const rid=await chooseId(),ws=required(third,'workspace'),{store}=await openReplica(rid),status=store.status(),scopes=JSON.parse(await (await import('node:fs/promises')).readFile(`${store.state}/scopes.json`,'utf8').catch(()=> '[]')) as string[];if(flags['purge-local']){if(!flags.yes)throw new MDBError('INVALID_ARGUMENT','--purge-local requires --yes confirmation');if(status.pendingPush&& !flags.force)throw new MDBError('INVALID_ARGUMENT','pending operations exist; pass --force to purge them');if(scopes.length>1)throw new MDBError('INVALID_ARGUMENT','local purge is supported only when this is the replica’s only enrolled workspace');}const result=await unenrollWorkspace(rid,ws);if(flags['purge-local']){const fs=await import('node:fs/promises');await fs.rm(store.root,{recursive:true,force:true});}return result; }
    if (sub === 'status') {const rid=id?await chooseId():undefined;return rid?replicaStatus(rid):{replicas:await Promise.all((await listReplicaConfigs()).map(x=>replicaStatus(x.replicaId)))};}
    if (sub === 'sync') return syncReplica(await chooseId());
    if (sub === 'resync') {const rid=await chooseId(),workspace=text(flags,'workspace');if(workspace)return resyncWorkspace(rid,workspace);const {store}=await openReplica(rid);await store.resync('keep-pending-and-refetch');return {resynced:true,scope:'all'};}
    if (sub === 'verify') return (await openReplica(await chooseId())).store.verify();
    if (sub === 'daemon') {const {runReplicaDaemon}=await import('../replication/daemon.js');const interval=number(flags,'interval-s'),debounce=number(flags,'debounce-ms');if(interval!==undefined&&(!Number.isFinite(interval)||interval<1))throw new MDBError('INVALID_ARGUMENT','--interval-s must be at least 1');if(debounce!==undefined&&(!Number.isFinite(debounce)||debounce<50))throw new MDBError('INVALID_ARGUMENT','--debounce-ms must be at least 50');const abort=new AbortController();const stop=()=>abort.abort();for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,stop);try{await runReplicaDaemon({replicaId:await chooseId(),...(interval!==undefined?{intervalMs:interval*1000}:{}),...(debounce!==undefined?{debounceMs:debounce}:{}),signal:abort.signal});}finally{for(const signal of ['SIGINT','SIGTERM'] as const)process.removeListener(signal,stop);}return STREAMED;}
    if (sub === 'conflicts') {const rid=await chooseId(),{store}=await openReplica(rid);if(third==='list')return store.conflicts.filter(c=>c.state==='open');const objectId=required(text(flags,'object'),'--object');const conflict=store.conflicts.find(c=>c.objectId===objectId&&c.state==='open');if(!conflict)throw new MDBError('NOT_FOUND_OR_FORBIDDEN','Open conflict not found');if(third==='show'){return {conflict,local:await store.vault.get(objectId,conflict.localRevisionId),server:await store.vault.get(objectId,conflict.serverHeadId)};}if(third==='discard'){await store.discardCandidate(objectId);return {discarded:true,objectId};}if(third==='resolve'){if(flags['take-server']){await store.discardCandidate(objectId);return {resolved:'server',objectId};}const local=await store.vault.get(objectId,conflict.localRevisionId),title=text(flags,'title',local.title)!,body=text(flags,'body',local.body)!;const result=await store.resolveConflict(objectId,conflict.localRevisionId,title,body);return {resolved:true,revisionId:result.revisionId};}}
    throw new MDBError('INVALID_ARGUMENT','usage: mdb replica init|add|remove|list|status|sync|fetch-blob|republish|conflicts|resync|verify|daemon');
  }
  if (command === 'dashboard' && flags.client === true) {
    const { dashboardEnabled } = await import('../dashboard/server.js');
    if (!dashboardEnabled()) throw new MDBError('INVALID_ARGUMENT', 'Dashboard disabled by MDB_DASHBOARD_ENABLED=false');
    const home = process.env.HOME ?? '';
    const defaultState = process.platform === 'darwin' ? resolve(home, 'Library/Application Support/Engram/client-dashboard') : resolve(process.env.XDG_CONFIG_HOME ?? resolve(home, '.config'), 'engram/client-dashboard');
    const stateDir = resolve(process.env.MDB_CLIENT_DASHBOARD_STATE_DIR ?? defaultState);
    process.env.MDB_DASHBOARD_AUTH_FILE ??= resolve(stateDir, 'auth.json');
    const portValue = text(flags, 'port') ?? process.env.ENGRAM_CLIENT_DASHBOARD_PORT ?? process.env.MDB_DASHBOARD_PORT ?? '4872';
    const port = Number(portValue);
    if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new MDBError('INVALID_ARGUMENT', '--port must be between 0 and 65535');
    const { createDashboardServer } = await import('../dashboard/server.js');
    const dashboard = await createDashboardServer({ engram: { vault: { root: stateDir }, search: { close: async () => {} } } as never, host: text(flags, 'host') ?? '127.0.0.1', port, clientMode: true });
    const { passwordFilePath, passwordIsSet } = await import('../dashboard/password.js');
    process.stderr.write(`Dashboard password file: ${await passwordFilePath(stateDir)}\n`);
    const passwordSet = await passwordIsSet(stateDir);
    if (process.env.MDB_DASHBOARD_TOKEN_NOTE) process.stdout.write(`Dashboard password: ${passwordSet ? 'set' : 'not set'}\n`);
    else process.stderr.write(`Dashboard password: ${passwordSet ? 'set' : 'not set; use the printed one-time URL for first setup'}\n`);
    const url = `http://127.0.0.1:${dashboard.port}/#t=${dashboard.token}`;
    (await import('../dashboard/announce.js')).announceDashboard({ urls: [url], passwordSet });
    return `${passwordSet ? url.split('#')[0] : url}\n`;
  }
  if (command === 'service') {
    if (sub === 'daemon') return runClientDaemon({ url: required(text(flags, 'url'), '--url'), tokenFile: resolve(required(text(flags, 'token-file'), '--token-file')), allowRoot: !!flags['allow-root'], ...(text(flags, 'log-file') ? { logFile: resolve(text(flags, 'log-file')!) } : {}), ...(text(flags, 'workspace') ? { workspace: text(flags, 'workspace') } : {}), ...(text(flags, 'outbox') ? { outbox: resolve(text(flags, 'outbox')!) } : {}), ...(text(flags, 'project-dir') ? { projectDir: resolve(text(flags, 'project-dir')!) } : {}) });
    if (sub === 'dashboard-url') {
      const role = text(flags, 'role'), platform = text(flags, 'platform');
      if (role && !['client', 'server'].includes(role)) throw new MDBError('INVALID_ARGUMENT', '--role must be client or server');
      if (platform && !['macos', 'linux'].includes(platform)) throw new MDBError('INVALID_ARGUMENT', '--platform must be macos or linux');
      return dashboardUrl({ role: role === 'server' ? 'server' : 'client', ...(platform ? { platform: platform as 'macos' | 'linux' } : {}), ...(text(flags, 'home') ? { home: text(flags, 'home') } : {}), ...(text(flags, 'note-file') ? { noteFile: text(flags, 'note-file') } : {}) });
    }
    return manageClientService({ action: sub ?? '', ...(text(flags, 'platform') ? { platform: text(flags, 'platform') as 'macos' | 'linux' } : {}), ...(text(flags, 'home') ? { home: text(flags, 'home') } : {}), ...(text(flags, 'url') ? { url: text(flags, 'url') } : {}), ...(text(flags, 'token-file') ? { tokenFile: text(flags, 'token-file') } : {}), ...(text(flags, 'workspace') ? { workspace: text(flags, 'workspace') } : {}), ...(text(flags, 'outbox') ? { outbox: text(flags, 'outbox') } : {}), ...(text(flags, 'project-dir') ? { projectDir: text(flags, 'project-dir') } : {}), dryRun: !!flags['dry-run'], allowRoot: !!flags['allow-root'] });
  }
  if (command === 'mcp-proxy') {
    if (text(flags, 'transport-trust')) process.env.MDB_TRANSPORT_TRUST = text(flags, 'transport-trust')!; // stdio proxy for an agent host: forwards to the server and keeps task/note/handoff writes in a local outbox while it is unreachable
    const tokenEnv = required(text(flags, 'token-env'), '--token-env'), token = process.env[tokenEnv];
    if (!token) throw new MDBError('INVALID_ARGUMENT', `Environment variable ${tokenEnv} is not set`);
    const { runMcpProxy } = await import('../memory/mcp-proxy.js');
    await runMcpProxy({ url: required(text(flags, 'url'), '--url'), token, ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), ...(text(flags, 'outbox') ? { outbox: resolve(text(flags, 'outbox')!) } : {}), input: process.stdin, output: process.stdout, log: line => process.stderr.write(`engram-proxy: ${line}\n`) });
    return STREAMED; // stdout is the protocol channel: never print a result into it
  }
  if (command === 'outbox') { // writes kept on this machine while the server was unreachable: status (default), `drain` to send them now, `log` for the timestamped record
    const { outboxStatus, defaultOutboxDirectory, readLog } = await import('../memory/outbox.js'); const directory = text(flags, 'outbox') ? resolve(text(flags, 'outbox')!) : defaultOutboxDirectory();
    if (sub === 'log') return readLog(directory, number(flags, 'limit') ?? 50);
    if (sub === 'watch' || sub === 'watch-unit') { // keeps retrying by itself so delivery does not wait for the next agent session; `watch-unit` only PRINTS a launchd/systemd definition (nothing is installed)
      if (process.env.ENGRAM_AUTO_RECONNECT === '0') throw new MDBError('CAPABILITY_UNAVAILABLE', 'Outbox watch is disabled by ENGRAM_AUTO_RECONNECT=0');
      const url = required(text(flags, 'url'), '--url'); const tokenFile = text(flags, 'token-file') ? resolve(text(flags, 'token-file')!) : undefined;
      if (sub === 'watch-unit') { const { watcherServiceText } = await import('../memory/outbox-watch.js'); return watcherServiceText(text(flags, 'platform') === 'linux' ? 'linux' : 'macos', { node: process.execPath, mdb: process.argv[1] ?? 'mdb', url, tokenFile: required(tokenFile ? text(flags, 'token-file') : undefined, '--token-file'), ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), ...(text(flags, 'outbox') ? { outbox: directory } : {}), ...(text(flags, 'project-dir') ? { projectDir: resolve(text(flags, 'project-dir')!) } : {}) }); }
      let token: string | undefined;
      if (tokenFile) { const info = await stat(tokenFile).catch(() => undefined); if (!info?.isFile()) throw new MDBError('INVALID_ARGUMENT', `Token file ${tokenFile} does not exist`); if ((info.mode & 0o077) !== 0) throw new MDBError('INVALID_ARGUMENT', `Token file ${tokenFile} must not be readable by others (chmod 600)`); token = (await readFile(tokenFile, 'utf8')).trim(); }
      else { const tokenEnv = required(text(flags, 'token-env'), '--token-env or --token-file'); token = process.env[tokenEnv]; if (!token) throw new MDBError('INVALID_ARGUMENT', `Environment variable ${tokenEnv} is not set`); }
      const projectDir = text(flags, 'project-dir') ? resolve(text(flags, 'project-dir')!) : undefined; const { watchOutbox } = await import('../memory/outbox-watch.js');
      const syncProject = projectDir ? async () => { const binding = await readBinding(projectDir); if (!binding.serverUrl || !(await isTrusted(projectDir, binding))) return; await reconcile({ projectDir, binding, sink: remoteSink(binding) }); } : undefined;
      const abort = new AbortController(); for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => abort.abort());
      await watchOutbox({ url, token, ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), outbox: directory, intervalMs: (number(flags, 'interval-sec') ?? 10) * 1000, ...(number(flags, 'exit-when-empty-sec') !== undefined ? { exitWhenEmptyMs: number(flags, 'exit-when-empty-sec')! * 1000 } : {}), ...(projectDir && syncProject ? { projectDir, syncProject } : {}), signal: abort.signal, onEvent: event => process.stderr.write(`engram-outbox-watch: ${JSON.stringify(event)}\n`) });
      process.exit(0); // a service command: leave when asked, even if an idle keep-alive connection is still open
    }
    if (sub === 'drain') {
      const tokenEnv = required(text(flags, 'token-env'), '--token-env'), token = process.env[tokenEnv]; if (!token) throw new MDBError('INVALID_ARGUMENT', `Environment variable ${tokenEnv} is not set`);
      const url = required(text(flags, 'url'), '--url'); const { drainOutboxNow } = await import('../memory/mcp-proxy.js');
      const drained = await drainOutboxNow({ url, token, ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), outbox: directory }); return { ...(await outboxStatus(directory, entry => entry.url === url)), drain: { ...(drained ?? {}), ...(drained?.stopped === 'auth' ? { note: 'The server refused the credential: nothing was lost, every queued write is kept. Set the new token in the environment variable and drain again.' } : drained?.stopped ? { note: 'The server did not answer: every queued write is kept.' } : {}) } };
    }
    return outboxStatus(directory);
  }
  // Remote mode: a client machine runs the same commands against the server (see cli/remote.ts). --root or --local keeps a command on a local vault.
  if (command === 'wiki' && ['import', 'retire-workspace'].includes(sub ?? '') && (flags.server || flags['token-env'] || (process.env.ENGRAM_URL && !flags.root && !flags.local))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'wiki migration tools are owner-CLI only and require a local vault');
  if (command === 'jobs' && ['retry', 'dismiss'].includes(sub ?? '') && (flags.server || flags['token-env'] || (process.env.ENGRAM_URL && !flags.root && !flags.local))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'job retry and dismissal are owner-CLI only and require a local vault');
  if (usesServer(command, sub)) { const target = await remoteTarget(flags); if (target) return runRemote(target, args, flags); }
  const explicitRemote=!!(text(flags,'server')||text(flags,'mcp-url')||process.env.ENGRAM_URL);const trustedProject=!(flags.root||flags.local||explicitRemote)?await findTrustedBinding(process.cwd()).catch(()=>undefined):undefined;const replicaStore=trustedProject?.trusted&&trustedProject.binding.mode==='replica'&&trustedProject.binding.replicaId?(await import('../replication/client.js')).openReplica(trustedProject.binding.replicaId).then(x=>x.store):undefined;const selectedReplica=replicaStore?await replicaStore:undefined;
  const root = selectedReplica?.vault.root ?? resolveRoot(command === 'project' && sub === 'unbind' ? undefined : text(flags, 'root'));
  const provider=(['intelligence', 'dream', 'profile'].includes(command) || (command === 'jobs' && sub === 'retry' && flags.run === true) || (command === 'model' && sub === 'test') || (command === 'project' && sub === 'relevance' && third === 'refresh')) ? await configuredProvider(root) : undefined;
  const client = selectedReplica ? new Engram(root,selectedReplica.vault.actor,provider,{vault:selectedReplica.vault}) : new Engram(root, OWNER, provider);
  if (STREAM_COMMANDS.has(command)) return queryCommand(argv, client, root); // typed query AST and stream aliases (packages/cli/query.ts)
  if (command === 'grep' && (flags.path || flags.stdin)) return lineGrep(argv, client);
  const abort = new AbortController(); const interrupt = () => abort.abort(); process.once('SIGINT', interrupt);
  try {
  const v = client.vault, engine = client.intelligence;
  const id = () => required(sub, 'object ID');
  const revision = () => required(text(flags, 'revision'), '--revision');
  const search = () => ({ query: required(command === 'context' ? text(flags, 'task', sub) : sub, 'query'), mode: text(flags, 'mode', command === 'grep' ? 'grep' : 'auto') as 'grep' | 'keyword' | 'semantic' | 'hybrid' | 'auto', ...(flags.scope || flags.workspace ? { scopes: [parseScope(flags)] } : {}), regex: !!flags.regex, caseSensitive: !!flags['case-sensitive'], allowFallback: !!flags['allow-fallback'], includeHistory: !!flags['include-history'], limit: number(flags, 'limit'), cursor: text(flags, 'cursor'), kinds: text(flags, 'kinds')?.split(','), tags: text(flags, 'tags')?.split(',') });
  switch (command) {
    case 'dashboard': {
      const { dashboardEnabled } = await import('../dashboard/server.js');
      if (sub === 'credential') {
        const { createDashboardCredential, listDashboardCredentials, revokeDashboardCredential } = await import('../dashboard/credentials.js');
        if (third === 'list') return listDashboardCredentials(root);
        if (third === 'create') {
          const label = required(text(flags, 'label'), '--label'), mode = text(flags, 'mode', 'admin');
          if (mode !== 'admin' && mode !== 'view') throw new MDBError('INVALID_ARGUMENT', '--mode must be admin or view');
          const expires = text(flags, 'expires-days'); const days = expires === undefined ? 90 : Number(expires);
          if (!Number.isInteger(days) || days < 1 || days > 366) throw new MDBError('INVALID_ARGUMENT', '--expires-days must be between 1 and 366');
          return createDashboardCredential(root, { label, mode, expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), ...(text(flags, 'source-ips') ? { sourceIps: text(flags, 'source-ips')!.split(',').map(item => item.trim()).filter(Boolean) } : {}) });
        }
        if (third === 'revoke') return { revoked: await revokeDashboardCredential(root, required(text(flags, 'id'), '--id')) };
        throw new MDBError('INVALID_ARGUMENT', 'usage: mdb dashboard credential create --label NAME [--mode admin|view] | list | revoke --id ID');
      }
      if (flags['reset-password']) {
        const { resetPassword } = await import('../dashboard/password.js');
        const removed = await resetPassword(root);
        return removed ? 'Dashboard password removed. The next dashboard start requires the one-time token URL to set a new password.\n' : 'No dashboard password was set.\n';
      }
      let enabled: boolean;
      try { enabled = dashboardEnabled(); } catch (error) { throw new MDBError('INVALID_ARGUMENT', (error as Error).message); }
      if (!enabled) throw new MDBError('INVALID_ARGUMENT', 'Dashboard disabled by MDB_DASHBOARD_ENABLED=false');
      const portValue = text(flags, 'port') ?? process.env.MDB_DASHBOARD_PORT ?? '0';
      const port = Number(portValue);
      if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new MDBError('INVALID_ARGUMENT', '--port must be between 0 and 65535');
      const { createDashboardServer } = await import('../dashboard/server.js');
      const idleMinutes = Number(process.env.MDB_DASHBOARD_IDLE_MINUTES ?? '0');
      if (!Number.isFinite(idleMinutes) || idleMinutes < 0) throw new MDBError('INVALID_ARGUMENT', 'MDB_DASHBOARD_IDLE_MINUTES must be a positive number of minutes when set.');
      const testIdleMs = process.env.NODE_ENV === 'test' && /^\d+$/.test(process.env.MDB_DASHBOARD_TEST_IDLE_MS ?? '')
        ? Number(process.env.MDB_DASHBOARD_TEST_IDLE_MS) : undefined;
      const requestedHost = text(flags, 'host') ?? (flags['allow-remote'] ? '0.0.0.0' : process.env.MDB_DASHBOARD_HOST ?? '127.0.0.1');
      let dashboard;
      const idleMs = idleMinutes > 0 ? idleMinutes * 60_000 : testIdleMs && testIdleMs >= 1 && testIdleMs <= 60_000 ? testIdleMs : undefined;
      try { dashboard = await createDashboardServer({ engram: client, host: requestedHost, port, clientMode: !!flags.client, autoStartTunnel: !flags.client, ...(idleMs ? { idleMs } : {}) }); }
      catch (error) { throw new MDBError('INVALID_ARGUMENT', (error as Error).message); }
      const { passwordFilePath, passwordIsSet } = await import('../dashboard/password.js');
      process.stderr.write(`Dashboard password file: ${await passwordFilePath(root)}\n`);
      process.stderr.write(`Dashboard password: ${await passwordIsSet(root) ? 'set' : 'not set; use the printed one-time URL for first setup'}\n`);
      const remote = dashboard.host !== '127.0.0.1' && dashboard.host !== '::1';
      const scheme = process.env.MDB_DASHBOARD_TLS_CERT && process.env.MDB_DASHBOARD_TLS_KEY ? 'https' : 'http';
      const urlFor = (ip: string) => `${scheme}://${ip.includes(':') ? `[${ip}]` : ip}:${dashboard.port}/#t=${dashboard.token}`;
      const urls = dashboard.host === '0.0.0.0' || dashboard.host === '::'
        ? [...(await import('../dashboard/server.js')).dashboardIPv4Addresses().map(urlFor), urlFor('127.0.0.1')]
        : [urlFor(dashboard.host)];
      const url = urls[0]!;
      const passwordAlreadySet = await passwordIsSet(root);
      (await import('../dashboard/announce.js')).announceDashboard({ urls, passwordSet: passwordAlreadySet });
      if (remote && scheme === 'http') process.stderr.write('WARNING: Remote dashboard uses plain HTTP on the network. Anyone who can reach this port and has the token gets owner-level settings access. Prefer a trusted LAN or VPN. Keep the token private.\n');
      if (flags.open) {
        const { spawn } = await import('node:child_process');
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
        spawn(opener, process.platform === 'win32' ? ['/c', 'start', '', passwordAlreadySet ? url.split('#')[0]! : url] : [passwordAlreadySet ? url.split('#')[0]! : url], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
      }
      return `${(passwordAlreadySet ? urls.map(item => item.split('#')[0]) : urls).join('\n')}\n`;
    }
    case 'shim': {
      const action = required(sub, 'install|status|remove');
      if (!['install', 'status', 'remove'].includes(action)) throw new MDBError('INVALID_ARGUMENT', 'usage: mdb shim install|status|remove [--dir PATH] [--json] [--dry-run]');
      try { return await manageShim({ action: action as 'install' | 'status' | 'remove', ...(text(flags, 'dir') ? { dir: text(flags, 'dir') } : {}), dryRun: !!flags['dry-run'], json: !!flags.json }); }
      catch (error) { throw new MDBError('INVALID_ARGUMENT', (error as Error).message); }
    }
    case 'init': {
      const mode = text(flags,'mode') as 'local'|'remote'|'replica'|undefined;
      if(mode&&!['local','remote','replica'].includes(mode))throw new MDBError('INVALID_ARGUMENT','--mode must be local, remote, or replica');
      const mcpUrl = text(flags, 'server') ?? text(flags, 'mcp-url');
      if(mode==='replica'&&!mcpUrl)throw new MDBError('INVALID_ARGUMENT','replica project init requires --server URL');
      if(mode==='replica'&&!text(flags,'token-file'))throw new MDBError('INVALID_ARGUMENT','replica project init requires --token-file F');
      if (!flags.project) return await v.init({ sqlite: !flags['no-sqlite'], ...(flags.postgres ? { postgres: true } : {}) });
      const hostsFlag = text(flags, 'hosts'); const singleHost = text(flags, 'host');
      if (hostsFlag && singleHost) throw new MDBError('INVALID_ARGUMENT', 'use --host or --hosts, not both');
      const hostList = hostsFlag === 'auto' ? 'auto' as const : (hostsFlag ?? required(singleHost, '--host or --hosts')).split(',').map(item => item.trim()).filter(Boolean) as Host[];
      if (hostList !== 'auto') for (const item of hostList) if (item !== 'claude-code' && item !== 'codex') throw new MDBError('INVALID_ARGUMENT', '--host/--hosts must name claude-code and/or codex (or --hosts auto)');
      let replicaId=text(flags,'replica');
      if(mode==='replica'&&!flags['dry-run']){const{initializeReplica,listReplicaConfigs,enrollWorkspace,replicaServerUrl}=await import('../replication/client.js');const existing=(await listReplicaConfigs()).find(item=>item.serverUrl===replicaServerUrl(mcpUrl!));if(!replicaId)replicaId=existing?.replicaId;if(!replicaId){const created=await initializeReplica({serverUrl:mcpUrl!,tokenFile:text(flags,'token-file')!});replicaId=created.replicaId;}await enrollWorkspace(replicaId,required(text(flags,'workspace'),'--workspace'));}
      const initialized = flags['dry-run'] ? { mode: mode==='replica'?'replica':mcpUrl ? 'remote-mcp' : 'local-preview' } : mcpUrl ? { mode: mode==='replica'?'replica':'remote-mcp', ...(replicaId?{replicaId}:{}) } : await v.init({ sqlite: !flags['no-sqlite'], ...(flags.postgres ? { postgres: true } : {}) });
      const allowed = activeDomains(mcpUrl || flags['dry-run'] ? seedRegistry() : (await readDomainRegistry(v)).registry).map(d => d.slug);
      const initOptions={projectDir:resolve(text(flags,'project-dir',process.cwd())!),hosts:hostList,...(mode?{mode}:{}),...(replicaId?{replicaId}:{}),...(flags['offline-buffer']?{offlineBuffer:true}:{}),...(flags['no-local-mcp']?{noLocalMcp:true}:{}),...(flags['file-sync-consent']?{fileSyncConsent:true}:{}),...(flags['no-profile-in-files']?{profileInFiles:false}:flags['profile-in-files']?{profileInFiles:true}:{}),...(text(flags,'domain')?{domains:parseDomains(text(flags,'domain')!,allowed)}:{}),...(flags['trust-codex-hooks']?{trustCodexHooks:true}:{}),...(flags['approve-engram-tools']?{approveEngramTools:true}:{}),...(list(flags,'notes-include')?{notesInclude:list(flags,'notes-include')!}:{}),...(text(flags,'workspace')?{workspaceId:text(flags,'workspace')!}:{}),...(text(flags,'settings-path')?{settingsPath:text(flags,'settings-path')!}:{}),...(text(flags,'principal')?{principalId:text(flags,'principal')!}:{}),...(mcpUrl?{mcpUrl,tokenEnv:text(flags,'token-env','ENGRAM_MCP_TOKEN')!}:{}),...(text(flags,'registration')?{registrationId:text(flags,'registration')!}:{}),...(flags.consent?{consent:true}:{})};
      if(flags['dry-run'])return previewProjectInit(mcpUrl?undefined:client,initOptions);
      const setup = await initializeProject(mcpUrl ? undefined : client, initOptions);
      return { initialized, project: setup };
    }
    case 'notes': {
      if (sub !== 'sync') throw new MDBError('INVALID_ARGUMENT', 'usage: notes sync [--project-dir PATH] [--report] [--hook --project-root PATH]');
      const dir = resolve(text(flags, 'project-root') ?? text(flags, 'project-dir', process.cwd())!);
      const quiet = !!flags.hook; // a hook is silent and fail-open
      try {
        const binding = await readBinding(dir); if (flags.report) return syncReport(dir, binding);
        if (!(await isTrusted(dir, binding))) { if (quiet) return ''; throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'This project binding is not trusted on this machine; run `mdb init --project` here first'); }
        const input = quiet ? await readStdin() : ''; if (quiet && text(flags, 'project-root') && !(await insideProject(input, dir))) return '';
        const sink = binding.serverUrl ? remoteSink(binding) : localSink(new Engram(required(text(flags, 'root'), '--root (local mode)')), binding.workspaceId);
        const ctx = { projectDir: dir, binding, sink }; const paths = quiet ? pathsFromHookPayload(input) : undefined;
        if (paths) { const outcomes = []; for (const p of paths) outcomes.push(await syncFile(ctx, p)); return quiet ? '' : { outcomes }; }
        const result = await reconcile(ctx); return quiet ? '' : { ...result, report: await syncReport(dir, binding) };
      } catch (error) { if (quiet) return ''; throw error; }
    }
    case 'setup': {
      if (!flags.user) throw new MDBError('INVALID_ARGUMENT', 'usage: setup --user (--consent --hosts H --mcp-url URL --token-env NAME --registration REG --principal ACTOR [--workspace personal] [--exclude PATTERN,...]) | --show | --pause | --resume | --uninstall');
      if (flags.show) return userStatus(instructionOverrides(flags));
      if (flags.pause) return setUserPaused(true);
      if (flags.resume) return setUserPaused(false);
      if (flags.uninstall) { const removed = await uninstallUser(instructionOverrides(flags)); const shim = await manageShim({ action: 'remove' }); return { ...removed, shim }; }
      const hostList = required(text(flags, 'hosts'), '--hosts').split(',').map(item => item.trim()).filter(Boolean) as Host[];
      for (const item of hostList) if (item !== 'claude-code' && item !== 'codex') throw new MDBError('INVALID_ARGUMENT', '--hosts must name claude-code and/or codex');
      return setupUser({ hosts: hostList, mcpUrl: required(text(flags, 'mcp-url'), '--mcp-url'), tokenEnv: text(flags, 'token-env', 'ENGRAM_MCP_TOKEN')!, registrationId: required(text(flags, 'registration'), '--registration'), principalId: required(text(flags, 'principal'), '--principal'), ...(text(flags, 'workspace') ? { workspaceId: text(flags, 'workspace')! } : {}), ...(list(flags, 'exclude') ? { exclude: list(flags, 'exclude')! } : {}), ...(list(flags, 'include') ? { include: list(flags, 'include')! } : {}), ...instructionOverrides(flags), noInstructions: !!flags['no-instructions'], consent: !!flags.consent });
    }
    case 'instructions': {
      const action = required(sub, 'install|refresh|status|remove');
      if (!['install', 'refresh', 'status', 'remove'].includes(action)) throw new MDBError('INVALID_ARGUMENT', 'usage: instructions install|refresh|status|remove --host claude-code|codex|both [--dry-run] [--json]');
      const host = required(text(flags, 'host'), '--host') as InstructionHost;
      if (!['claude-code', 'codex', 'both'].includes(host)) throw new MDBError('INVALID_ARGUMENT', '--host must be claude-code, codex, or both');
      const overrides = instructionOverrides(flags);
      return manageInstructions(action as 'install' | 'refresh' | 'status' | 'remove', host, { dryRun: !!flags['dry-run'], paths: { ...(overrides.claudeInstructionsPath ? { 'claude-code': overrides.claudeInstructionsPath } : {}), ...(overrides.codexInstructionsPath ? { codex: overrides.codexInstructionsPath } : {}) } });
    }
    case 'doctor': if (flags.project) return projectDoctor(resolve(text(flags, 'project-dir', process.cwd())!), { vaultRoot: root, ...(flags['no-probe'] ? { probeRemote: false } : {}) }); return v.doctor();
    case 'project': {
      if (sub === 'unbind') {
        const dir = resolve(text(flags, 'root') ?? text(flags, 'project-dir', process.cwd())!);
        const result = await unbindProject(dir, { dryRun: !!flags['dry-run'], vaultRoot: root });
        if (result.conflicts.length) throw new MDBError('CONFLICT', `Project unbind refused because these init-managed files changed: ${result.conflicts.join(', ')}`);
        return result;
      }
      if (sub === 'trust-codex-hooks') { const dir = resolve(text(flags, 'project-dir', process.cwd())!); const result = await trustEngramCodexHooks(dir, { confirm: !!flags.yes, vaultRoot: root }); return flags.yes ? result : { ...result, note: 'Nothing was changed. These are the exact hook commands Codex would then run in this project; rerun with --yes to record trust for them (only these) in your Codex config.' }; }
      if (sub === 'domains' && third === 'set') { const dir = resolve(text(flags, 'project-dir', process.cwd())!); const binding = await readBinding(dir); const allowed = activeDomains((await readDomainRegistry(v)).registry).map(d => d.slug); const domains = parseDomains(required(text(flags, 'domains'), '--domains'), allowed); const updated = { ...binding, domains }; const { writeBinding } = await import('../core/project-binding.js'); const { isTrusted, trustProject } = await import('../core/project-trust.js'); const wasTrusted = await isTrusted(dir, binding); await writeBinding(dir, updated); /* an owner edit of a binding this machine already trusts keeps it trusted; an untrusted binding is never trusted by editing it */ if (wasTrusted) await trustProject(dir, updated); const refreshed = await refreshContext(dir, flags.remote ? {} : { client }); return { projectDir: dir, domains, refreshed }; }
      if (sub === 'relevance') {
        const workspaceId = required(text(flags, 'workspace'), '--workspace');
        if (third === 'refresh') return refreshRelevance(client, workspaceId, await configuredProvider(root), await v.config());
        if (third === 'clear') return clearRanking(client, workspaceId);
        if (third === 'show' || !third) return { workspaceId, status: await relevanceStatus(client, workspaceId), ranking: (await readRanking(client, workspaceId)) ?? null };
        throw new MDBError('INVALID_ARGUMENT', 'usage: project relevance refresh|show|clear --workspace ID');
      }
      if (sub !== 'refresh-context') throw new MDBError('INVALID_ARGUMENT', 'usage: project domains set --domains a,b [--project-dir PATH] | refresh-context | relevance refresh|show|clear | trust-codex-hooks [--yes] [--project-dir PATH]');
      return refreshContext(resolve(text(flags, 'project-dir', process.cwd())!), flags.remote ? {} : { client });
    }
    case 'verify': return v.verify();
    case 'recover': return v.recover();
    case 'reconcile': return v.reconcile();
    case 'workspace':
      if (sub === 'daily') { const a = client.adaptive; const ws = required(text(flags, 'workspace'), '--workspace'); if (third === 'show') return a.dailyShow(ws, required(text(flags, 'date'), '--date')); return a.dailyList(ws, { ...(text(flags, 'from') ? { from: text(flags, 'from')! } : {}), ...(text(flags, 'to') ? { to: text(flags, 'to')! } : {}) }); }
      if (sub === 'changes') return client.adaptive.changesSince(required(text(flags, 'workspace'), '--workspace'), required(text(flags, 'since'), '--since'));
      if (sub === 'create') return v.createWorkspace(required(third, 'workspace ID'), text(flags, 'description', ''));
      if (sub === 'describe') { const id = required(third, 'workspace name'); return await v.setWorkspaceDescription(id, required(text(flags, 'description'), '--description')); }
      if (sub === 'reactivate') { const id = required(third, 'workspace name'); const workspace = await v.getWorkspace(id); if (!workspace.retired) throw new MDBError('INVALID_ARGUMENT', `Workspace ${id} is not retired; nothing to reactivate`); return v.setWorkspaceRetired(id, false); }
      if (sub === 'list') return v.listWorkspaces();
      if (sub === 'info') return (await v.listWorkspaces()).find(w => w.id === required(third, 'workspace ID')) ?? null;
      if (sub === 'grant') { const permissions = required(text(flags, 'permissions'), '--permissions').split(','); if (permissions.some(p => !['read', 'write', 'promote'].includes(p))) throw new MDBError('INVALID_ARGUMENT', 'Invalid grant permission'); return v.grant(required(third, 'workspace ID'), required(fourth, 'actor ID'), permissions as ('read' | 'write' | 'promote')[]); }
      if (sub === 'revoke') return v.revoke(required(third, 'workspace ID'), required(fourth, 'actor ID'));
      break;
    case 'collection':
      if (sub === 'create') return v.createCollection(required(text(flags, 'workspace'), '--workspace'), required(third, 'collection ID'), text(flags, 'description', ''));
      if (sub === 'list') return v.listCollections(required(text(flags, 'workspace'), '--workspace'));
      if (sub === 'info') return (await v.listCollections(required(text(flags, 'workspace'), '--workspace'))).find(c => c.id === required(third, 'collection ID')) ?? null;
      break;
    case 'put': return v.put({ scope: parseScope(flags), kind: text(flags, 'kind', 'note')!, title: required(text(flags, 'title'), '--title'), body: await body(flags), tags: text(flags, 'tags')?.split(','), idempotencyKey: text(flags, 'idempotency-key') } satisfies PutInput);
    case 'get': return v.get(id(), text(flags, 'revision'));
    case 'patch': { const input: PatchInput = { objectId: id(), expectedRevisionId: revision() }; if (flags.body !== undefined || flags.file !== undefined) input.body = await body(flags); if (flags.title) input.title = text(flags, 'title'); if (flags.tags) input.tags = text(flags, 'tags')!.split(','); if (flags.status) input.status = text(flags, 'status'); return v.patch(input); }
    case 'delete': return v.delete(id(), revision());
    case 'history': return v.history(id());
    case 'diff': return v.diff(id(), required(third, 'from revision'), required(fourth, 'to revision'));
    case 'restore': return v.restore(id(), required(third, 'revision to restore'), revision());
    case 'ingest': return v.ingest(resolve(id()), parseScope(flags));
    case 'grep': case 'search': return await client.query(search());
    case 'context': return client.context({ ...search(), budgetTokens: number(flags, 'budget-tokens') });
    case 'links': return client.search.links(id());
    case 'backlinks': return client.search.backlinks(id());
    case 'related': return client.search.related(id(), number(flags, 'depth'));
    case 'promote': if (!flags.review) throw new MDBError('INVALID_ARGUMENT', '--review is required'); return v.promote(id(), { type: 'global', area: required(text(flags, 'to'), '--to') as 'shared' | 'wiki' | 'discoveries' }, await body(flags));
    case 'session':
      if (sub === 'start') return engine.sessionStart({ scope: parseScope(flags), source: text(flags, 'source') });
      if (sub === 'observe') return engine.observe({ sessionId: required(text(flags, 'session'), '--session'), body: await body(flags), source: text(flags, 'source') });
      if (sub === 'end') return engine.sessionEnd({ sessionId: required(text(flags, 'session'), '--session'), ...(flags.body || flags.file ? { body: await body(flags) } : {}) });
      break;
    // Await here so a rejected chat operation settles before the shared activity
    // cleanup runs; returning the promise lets a rejection become temporarily
    // unhandled while the async finally block is still pending.
    case 'chat': return await chatCommand(client, sub, third, flags);
    case 'model': {
      if (!sub || sub === 'show') return showModel(await v.config());
      if (sub === 'test') return testModel(await configuredProvider(root), await v.config());
      if (sub !== 'set') throw new MDBError('INVALID_INPUT', 'Usage: mdb model show | set | test');
      const bool = (name: string): boolean | undefined => flags[name] === undefined ? undefined : flags[name] === true || flags[name] === 'true';
      const localAgent = flags['local-agent'] === undefined ? undefined : flags['local-agent'] === true ? 'auto' : String(flags['local-agent']);
      return setModel(v, { provider: text(flags, 'provider'), localAgent: localAgent as 'claude' | 'codex' | 'auto' | undefined, api: text(flags, 'api'), modelName: text(flags, 'model'), baseUrl: text(flags, 'base-url'), apiKeyEnv: text(flags, 'api-key-env'), apiKeyRef: text(flags, 'api-key-ref'), command: text(flags, 'command'), allowNetwork: bool('allow-network'), allowPrivateContentToRemote: bool('allow-private-to-remote'), redactPiiForLocal: bool('redact-pii-for-local'), timeoutMs: number(flags, 'timeout-ms'), maxOutputTokens: number(flags, 'max-output-tokens'), maxInputTokens: number(flags, 'max-input-tokens'), locality: text(flags, 'locality') as 'local' | 'remote' | undefined, check: flags['no-check'] ? false : true });
    }
    case 'profile':
      if (sub === 'domains') {
        const action = third;
        const { registry, revisionId: registryRevision } = await readDomainRegistry(v);
        const domainSlugs = activeDomains(registry).map(d => d.slug);
        const docs = (await v.listDocuments({ scopes: [{ type: 'global', area: 'profile' }] })).filter(d => d.kind === 'user_insight' && d.status === 'accepted' && ['preference', 'working_style'].includes(String(d.metadata.category)));
        if (action === 'registry' || action === 'list-domains') return { revisionId: registryRevision, autoApply: registry.autoApply, minEvidence: (await v.config()).profile?.domains?.minEvidence ?? 2, pendingDomainCandidates: registry.pendingDomainCandidates ?? [], domains: registry.domains };
        if (action === 'add') {
          const proposal = { slug: required(text(flags, 'slug'), '--slug'), label: required(text(flags, 'label'), '--label'), description: required(text(flags, 'description'), '--description'), keywords: (text(flags, 'keywords') ?? '').split(',').map(x => x.trim()).filter(Boolean) };
          const evidence = await verifyDomainEvidence(v, [required(text(flags, 'evidence'), '--evidence')]);
          const candidate = sanitizeDomainProposal(proposal, evidence, registry, new Date().toISOString(), undefined, { maxActive: (await v.config()).profile?.domains?.maxActive, maxPerDreamCycle: (await v.config()).profile?.domains?.maxPerDreamCycle });
          if (!candidate.record) throw new MDBError('INVALID_INPUT', candidate.reason ?? `Domain already exists; merge into ${candidate.mergeInto ?? 'an active domain'}`);
          registry.domains.push({ ...candidate.record, origin: 'owner' });
          const saved = await writeDomainRegistry(v, registry, registryRevision);
          return { domain: candidate.record.slug, revisionId: saved.revisionId };
        }
        if (action === 'auto-apply') {
          if (flags.yes !== true) return { dryRun: true, current: registry.autoApply, proposed: text(flags, 'enabled') === 'false' ? false : true, note: 'Pass --yes to save the registry revision.' };
          registry.autoApply = text(flags, 'enabled') !== 'false'; await setDomainAutoApply(v, registry.autoApply);
          const saved = await writeDomainRegistry(v, registry, registryRevision); return { autoApply: registry.autoApply, revisionId: saved.revisionId };
        }
        if (action === 'list') return docs.map(d => ({ id: d.id, revisionId: d.revisionId, claim: d.body, domains: d.metadata.domains ?? ['general'] }));
        if (action === 'suggest' && flags.discover) {
          const provider = await configuredProvider(root);
          if (!provider) return { status: 'unavailable', note: 'domain discovery unavailable (no model)' };
          const config = await v.config();
          const { modelConsent } = await import('../models/consent.js');
          if (!modelConsent(config.model, true, provider.locality ?? config.model.locality).consentGiven) return { status: 'unavailable', note: 'domain discovery unavailable (model consent required)' };
          const result = await discoverPreferenceDomains(v, async ({ registry: active, items }) => (await provider.generate({ job: 'profile-domain-classification', documents: [], goals: '', instruction: `${DOMAIN_CLASSIFICATION_PROMPT}\nActive domains: ${JSON.stringify(active.domains.filter(d => d.status === 'active').map(({ slug, label, description, keywords }) => ({ slug, label, description, keywords })))}\nItems: ${JSON.stringify(items)}` })).body, { dryRun: !flags.yes, recheck: flags.recheck === true });
          return { ...result, dryRun: !flags.yes, note: flags.yes ? undefined : 'Preview only; pass --yes to apply classifications.' };
        }
        if (action === 'suggest' || action === 'apply') { const suggestions = docs.map(d => ({ id: d.id, revisionId: d.revisionId, claim: d.body, current: d.metadata.domains ?? ['general'], proposed: suggestDomains(d.body, registry) })); if (action === 'suggest' || !flags.yes) return { dryRun: true, suggestions, discoveredDomains: [], note: 'Deterministic tag suggestions only. Use suggest --discover for model-driven domain discovery.' }; const updated = []; for (const d of docs) if (d.metadata.tagSource !== 'owner') { const domains = suggestDomains(d.body, registry); const discovered = domains.filter(slug => registry.domains.some(domain => domain.slug === slug && domain.origin === 'discovered')); updated.push(await v.patch({ objectId: d.id, expectedRevisionId: d.revisionId, metadataPatch: discovered.length ? { proposedDomains: discovered } : { domains, tagSource: 'classifier' } })); } return { dryRun: false, updated: updated.map(d => ({ id: d.id, revisionId: d.revisionId })) }; }
        if (action === 'set') { const id = required(fourth, 'insight ID'); const domains = parseDomains(required(text(flags, 'domains'), '--domains'), domainSlugs); const d = await v.get(id); if (d.kind !== 'user_insight' || d.status !== 'accepted' || !['preference', 'working_style'].includes(String(d.metadata.category))) throw new MDBError('INVALID_INPUT', 'Domains can only be set on accepted preference or working_style insights'); const updated = await v.patch({ objectId: d.id, expectedRevisionId: d.revisionId, metadataPatch: { domains, tagSource: 'owner' } }); return { id: updated.id, revisionId: updated.revisionId, domains }; }
        if (action === 'rename' || action === 'retire' || action === 'merge') {
          const slug = required(fourth, 'domain slug'), record = registry.domains.find(d => d.slug === slug && d.status === 'active'); if (!record || slug === 'general') throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Active non-general domain not found');
          if (action === 'rename') { record.label = required(text(flags, 'label'), '--label').slice(0, 40); record.origin = 'owner'; }
          if ((action === 'retire' || action === 'merge') && !flags.retag) throw new MDBError('INVALID_INPUT', `${action} requires --retag to revise affected items`);
          if (action === 'retire') { record.status = 'retired'; for (const insight of docs) { if (insight.metadata.tagSource === 'owner' || !Array.isArray(insight.metadata.domains) || !insight.metadata.domains.includes(slug)) continue; await v.patch({ objectId: insight.id, expectedRevisionId: insight.revisionId, metadataPatch: { domains: ['general'], tagSource: 'classifier' } }); } }
          if (action === 'merge') { const target = required(text(flags, 'into'), '--into'); if (!domainSlugs.includes(target) || target === slug) throw new MDBError('INVALID_INPUT', `--into must be an active domain: ${domainSlugs.join(', ')}`); record.status = 'merged'; record.mergedInto = target; for (const insight of docs) { if (insight.metadata.tagSource === 'owner' || !Array.isArray(insight.metadata.domains) || !insight.metadata.domains.includes(slug)) continue; const domains = [...new Set((insight.metadata.domains as string[]).map(d => d === slug ? target : d))].slice(0, 3); await v.patch({ objectId: insight.id, expectedRevisionId: insight.revisionId, metadataPatch: { domains, tagSource: 'classifier' } }); } }
          const saved = await writeDomainRegistry(v, registry, registryRevision); return { domain: slug, revisionId: saved.revisionId };
        }
        throw new MDBError('INVALID_ARGUMENT', 'usage: profile domains list|suggest [--discover [--recheck]] [--yes] | apply [--yes] | set ID --domains a,b | registry | add | rename|merge|retire SLUG');
      }
      if (sub === 'show') return (await v.listDocuments({ scopes: [{ type: 'global', area: 'profile' }] }));
      if (sub === 'propose') return engine.enqueue('profile', { ...jsonInput(flags), scope: parseScope(flags) });
      if (sub === 'approve' || sub === 'reject') return engine.review(required(third, 'proposal ID'), sub === 'approve', text(flags, 'reason'), { confirmSensitive: !!flags['confirm-sensitive'], confirmHypothesis: !!flags['confirm-hypothesis'] });
      if (sub === 'correct') return engine.correctInsight({ scope: flags.scope || flags.workspace ? parseScope(flags) : { type: 'global', area: 'profile' }, preferenceKey: required(text(flags, 'key'), '--key'), claim: required(text(flags, 'claim'), '--claim'), category: required(text(flags, 'category'), '--category') as InsightCategory, ...(text(flags, 'reason') ? { reason: text(flags, 'reason')! } : {}), ...(text(flags, 'source') ? { source: { uri: text(flags, 'source')!, revisionId: required(text(flags, 'revision'), '--revision'), ...(text(flags, 'span') ? { span: text(flags, 'span')! } : {}) } } : {}), ...(flags.sensitive ? { sensitive: true } : {}) });
      if (sub === 'project') return engine.projectProfile();
      if (sub === 'reconcile') return engine.reconcileProfile();
      if (sub === 'proposals') return engine.proposals();
      break;
    case 'intelligence':
      if (sub === 'approve' || sub === 'reject') return engine.review(required(third, 'proposal ID'), sub === 'approve', text(flags, 'reason'));
      if (sub === 'proposals') return engine.proposals().then(proposals => proposals.filter(p => !text(flags, 'status') || p.status === text(flags, 'status')));
      if (sub === 'run' && text(flags, 'snapshot')) {
        if (text(flags, 'snapshot') !== 'now') throw new MDBError('INVALID_ARGUMENT', '--snapshot must be now'); if ((text(flags, 'stage') ?? 'daily') !== 'daily') throw new MDBError('INVALID_ARGUMENT', '--stage must be daily');
        return summarizeRun(await client.adaptive.runCycle({ kind: 'manual', ...(text(flags, 'key') ? { idempotencyKey: text(flags, 'key')! } : {}), signal: abort.signal }));
      }
      if (sub === 'schedule') {
        const a = client.adaptive; const action = third ?? 'status';
        if (action === 'status') return a.status();
        if (action === 'pause') return a.pause(); if (action === 'resume') return a.resume();
        if (action === 'events') return a.events(number(flags, 'limit') ?? 50);
        if (action === 'worker') { const summary = await a.worker({ intervalMs: (number(flags, 'interval-s') ?? 300) * 1000, signal: abort.signal, ...(number(flags, 'max-ticks') ? { maxTicks: number(flags, 'max-ticks')! } : {}), onTick: t => process.stderr.write(`${JSON.stringify(t)}\n`) }); return summary; }
        if (action === 'service') { if (fourth !== 'launchd' && fourth !== 'systemd') throw new MDBError('INVALID_ARGUMENT', 'schedule service needs launchd or systemd'); const kind = fourth; const def = a.serviceDefinition(kind, { node: process.execPath, script: process.argv[1] ?? 'mdb', root, intervalSeconds: number(flags, 'interval-s') ?? 300, ...(text(flags, 'label') ? { label: text(flags, 'label')! } : {}), ...(text(flags, 'log') ? { logPath: resolve(text(flags, 'log')!) } : {}) }); return { note: 'Printed only; nothing was installed or started.', filename: def.filename, install: def.install, content: def.content }; }
        if (action === 'tick') { const r = await a.tick(undefined, { signal: abort.signal }); return { decision: r.decision, ...(r.run ? summarizeRun(r.run) as object : {}) }; }
        if (action === 'configure') {
          const patch: Record<string, unknown> = {}; if (flags.enable) patch.enabled = true; if (flags.disable) patch.enabled = false;
          if (text(flags, 'timezone')) patch.timezone = text(flags, 'timezone'); if (text(flags, 'time')) patch.targetLocalTime = text(flags, 'time'); if (text(flags, 'quiet-start')) patch.quietStart = text(flags, 'quiet-start'); if (text(flags, 'quiet-end')) patch.quietEnd = text(flags, 'quiet-end');
          if (text(flags, 'micro')) { const m = text(flags, 'micro'); if (m !== 'on' && m !== 'off') throw new MDBError('INVALID_ARGUMENT', '--micro must be on or off'); patch.micro = { ...(await a.store.config()).micro, enabled: m === 'on', ...(number(flags, 'micro-debounce-minutes') ? { debounceMinutes: number(flags, 'micro-debounce-minutes')! } : {}), ...(number(flags, 'micro-max-per-day') ? { maxPerDay: number(flags, 'micro-max-per-day')! } : {}) }; }
          if (text(flags, 'mode')) patch.mode = text(flags, 'mode'); if (text(flags, 'auto-accept')) patch.autoAccept = text(flags, 'auto-accept'); if (text(flags, 'inactivity-minutes')) patch.inactivityMinutes = Number(text(flags, 'inactivity-minutes'));
          if (list(flags, 'include')) patch.workspaces = { include: list(flags, 'include')!, exclude: list(flags, 'exclude') ?? [] }; else if (list(flags, 'exclude')) patch.workspaces = { include: (await a.store.config()).workspaces.include, exclude: list(flags, 'exclude')! };
          return a.configure(patch as never);
        }
        throw new MDBError('INVALID_ARGUMENT', 'schedule action must be status, configure, pause, resume, tick, worker, service or events');
      }
      if (sub === 'cycles') { const a = client.adaptive; if (third === 'show') { const found = await a.cycle(required(fourth, 'cycle ID')); if (!found) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Cycle not found'); return found; } return (await a.cycles()).map(c => ({ id: c.id, kind: c.kind, localDate: c.localDate, state: c.state, watermark: c.watermark, workspaces: Object.keys(c.workspaces).length, dream: c.dream.status, updatedAt: c.updatedAt, ...(c.error ? { error: `${c.error.category}: ${c.error.message}` } : {}) })); }
      if (sub === 'run') return engine.run({ job: text(flags, 'job') as JobKind | undefined, limit: number(flags, 'limit'), signal: abort.signal }); if (sub === 'proposals') return engine.proposals(); break;
    case 'dream':
      if (sub === 'run') { await engine.enqueue('dream', { mode: (text(flags, 'mode') ?? 'micro') as DreamMode, ...(flags.background ? { background: true } : {}), ...(flags.scope || flags.workspace ? { scope: parseScope(flags) } : {}) }); return engine.run({ job: 'dream', limit: number(flags, 'limit'), signal: abort.signal }); }
      if (sub === 'feedback') return recordFeedback(client.vault, required(third, 'discovery ID'), { outcome: required(text(flags, 'outcome'), '--outcome') as DiscoveryOutcome, note: required(text(flags, 'note'), '--note'), ...(text(flags, 'by') ? { validatedBy: text(flags, 'by') as 'user' | 'experiment' } : {}), ...(list(flags, 'evidence') ? { evidence: list(flags, 'evidence')!.map(item => { const [uri, revisionId] = item.split('@'); return { uri: required(uri, 'evidence uri'), revisionId: required(revisionId, 'evidence revision') }; }) } : {}), ...(list(flags, 'reused-by') ? { reusedBy: list(flags, 'reused-by')! } : {}), ...(text(flags, 'origin') ? { origin: origin(flags) } : {}) });
      if (sub === 'rate') { const r = await rateDiscovery(client.vault, required(third, 'discovery ID'), { label: required(text(flags, 'label'), '--label') as RankingLabel, note: required(text(flags, 'note'), '--note'), ...(text(flags, 'origin') ? { origin: origin(flags) } : {}) }); await client.adaptive.store.appendEvent({ type: 'feedback_applied', label: required(text(flags, 'label'), '--label'), family: familyOf(r.document) }); return { id: r.document.id, revisionId: r.document.revisionId, feedbackVersion: r.version }; }
      if (sub === 'learning') { if (third === 'reset') return { resetAtVersion: await resetLearning(client.vault, required(text(flags, 'note'), '--note')) }; if (!third || third === 'status') return learnedParams(client.vault, ...(number(flags, 'as-of-version') ? [{ asOfVersion: number(flags, 'as-of-version')! }] : [])); throw new MDBError('INVALID_ARGUMENT', 'dream learning status|reset'); }
      if (sub === 'status') return { stats: await readStats(client.vault), stale: await staleDiscoveries(client.vault), jobs: (await engine.jobs()).filter(j => j.kind === 'dream').map(j => ({ id: j.id, status: j.status, mode: j.input.mode ?? 'micro', error: j.error, trace: j.trace })) };
      if (sub === 'list') { const docs = (await client.listDocuments()).filter(d => d.kind === 'discovery' && (!text(flags, 'status') || d.status === text(flags, 'status'))); return docs.map(d => ({ id: d.id, title: d.title, status: d.status, mode: d.metadata.mode, subtype: d.metadata.subtype, novelty: d.metadata.novelty, critic: d.metadata.critic })); }
      break;
    case 'memory': return memoryCommand(client, root, sub, third, fourth, flags);
    case 'insight': if (sub === 'search') return client.memory.insights({ ...(third ?? text(flags, 'query') ? { query: third ?? text(flags, 'query')! } : {}), ...(text(flags, 'category') ? { category: text(flags, 'category')! } : {}), ...(text(flags, 'status') ? { status: text(flags, 'status')! } : {}), ...(text(flags, 'evidence-class') ? { evidenceClass: text(flags, 'evidence-class')! } : {}), ...(number(flags, 'limit') ? { limit: number(flags, 'limit')! } : {}) }); break;
    case 'capabilities': return client.capabilities();
    case 'task': case 'note': case 'handoff': { // typed work records on a local vault (the built-in server's tools, no network); with a server target they were handled above
      if (!usesServer(command, sub)) throw new MDBError('INVALID_ARGUMENT', `usage: ${command} ${command === 'handoff' ? 'write' : 'upsert'} ...`);
      const mapped = await mapCommand(command, args, flags); if (mapped === 'list') break;
      const server = await import('../mcp/index.js').catch(() => undefined); if (!server) throw new MDBError('CAPABILITY_UNAVAILABLE', 'This installation has no built-in server: pass --server URL to use a remote one');
      const bound = await findTrustedBinding(process.cwd()).catch(() => undefined); const workspace = text(flags, 'workspace') ?? (bound?.trusted && !bound.binding.serverUrl ? bound.binding.workspaceId : undefined);
      const tool = server.withDefaultWorkspace(server.toolsFor(client), workspace).find(t => t.name === mapped.tool); if (!tool) throw new MDBError('NOT_FOUND', `No tool ${mapped.tool}`);
      return tool.execute(mapped.input);
    }
    case 'credential':
      if (sub === 'permissions-template') {
        if (!flags.agent) throw new MDBError('INVALID_ARGUMENT', 'Use `mdb credential permissions-template --agent`');
        const workspaces = list(flags, 'workspace');
        if (workspaces?.some(id => !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id))) throw new MDBError('INVALID_ARGUMENT', 'Workspace ids must be valid ids');
        const permissions = [...(workspaces?.length ? workspaces.flatMap(id => [`workspace:${id}:read`, `workspace:${id}:write`]) : ['workspace:<ID>:read', 'workspace:<ID>:write']), 'global:profile:read', 'global:shared:read', 'global:wiki:read', 'global:wiki:write'];
        return `Recommended owner-agent permissions (grant each workspace separately in the vault):\n${permissions.join(',')}\nOptional: workspace:create\nDo not grant: global:discoveries:read or unrelated global write permissions.\nWorkspace vault grants are also required. credential rotate issues a new id and token; update the consumer token file and restart its agents.`;
      }
      if (sub === 'create') return createHttpCredential(v, required(text(flags, 'actor'), '--actor'), required(text(flags, 'permissions'), '--permissions').split(',').map(value => value.trim()).filter(Boolean));
      if (sub === 'permissions') { await updateHttpCredentialPermissions(v, required(third, 'credential ID'), required(text(flags, 'permissions'), '--permissions').split(',').map(value => value.trim()).filter(Boolean)); return { updated: true }; }
      if (sub === 'rotate') return rotateHttpCredential(v, required(third, 'credential ID'), text(flags, 'permissions')?.split(',').map(value => value.trim()).filter(Boolean));
      if (sub === 'revoke') return { revoked: await revokeHttpCredential(v, required(third, 'credential ID')) };
      if (sub === 'audit') return credentialAudit(v);
      break;
    case 'jobs': {
      if (sub === 'status') return engine.jobs();
      if (sub === 'retry' || sub === 'dismiss') {
        if (!v.actor.permissions.includes('*')) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Only the vault owner may retry or dismiss jobs');
        const suppliedId = required(third, 'job ID');
        if (suppliedId.length < 6) throw new MDBError('INVALID_ARGUMENT', 'Job ID prefixes must contain at least 6 characters');
        const visible = await engine.jobs();
        const matches = visible.filter(job => job.id === suppliedId || job.id.startsWith(suppliedId));
        if (!matches.length) throw new MDBError('NOT_FOUND', `No job matches ID or prefix ${suppliedId}`);
        if (matches.length > 1) throw new MDBError('CONFLICT', `Job ID prefix ${suppliedId} is ambiguous`);
        const job = matches[0]!;
        if (sub === 'dismiss') {
          if (flags.run === true) throw new MDBError('INVALID_ARGUMENT', 'jobs dismiss does not accept --run');
          const dismissed = await engine.dismissJob(job.id, text(flags, 'note'));
          if (!dismissed) throw new MDBError('NOT_FOUND', `Job ${job.id} does not exist`);
          return dismissed;
        }
        if (job.status === 'complete') throw new MDBError('INVALID_INPUT', `Job ${job.id} is already complete and cannot be retried`);
        if (job.status === 'dismissed') throw new MDBError('INVALID_INPUT', `Job ${job.id} was dismissed and cannot be retried`);
        if (flags.run === true && job.input.snapshot) throw new MDBError('INVALID_INPUT', `Job ${job.id} is bound to a sealed cycle snapshot and can only run inside its adaptive cycle; use \`mdb jobs retry ${job.id.slice(0, 8)}\` without --run to re-queue it, or \`mdb jobs dismiss\``);
        if (flags.run === true && !provider) throw new MDBError('CAPABILITY_UNAVAILABLE', 'A configured model provider is required for jobs retry --run');
        if (!await engine.retryNow(job.id)) throw new MDBError('INVALID_INPUT', `Job ${job.id} cannot be retried while ${job.status}`);
        if (flags.run !== true) return { id: job.id, status: 'pending', requeued: true };
        const [result] = await engine.run({ job: job.kind, jobId: job.id });
        const final = result ?? (await engine.jobs()).find(item => item.id === job.id);
        const trace = final?.trace && typeof final.trace === 'object' ? final.trace as { skipped?: Array<{ reason?: string }> } : undefined;
        const proposals = (await engine.proposals()).filter(item => item.input.metadata?.jobId === job.id).length;
        return { id: job.id, status: final?.status ?? 'unknown', terminal: final?.telemetry?.terminal ?? null, proposals, skippedReasons: (trace?.skipped ?? []).map(item => item.reason).filter((reason): reason is string => typeof reason === 'string') };
      }
      break;
    }
    case 'embed': // optional semantic index: lives in the SQLite index, needs an embedding provider; keyword and grep never depend on it
      if (sub === 'model') {
        const modelCommand = third; const builtin = await import('../search-semantic/builtin-model.js');
        if (modelCommand === 'preview') return builtin.previewBuiltinModel();
        if (modelCommand === 'status' || !modelCommand) return builtin.builtinModelStatus();
        if (modelCommand === 'download') {
          const preview = await builtin.previewBuiltinModel(); if (!flags.yes) throw new MDBError('INVALID_ARGUMENT', `Review ${preview.totalBytes} bytes from ${preview.repo} @ ${preview.revision}, then rerun with --yes to download explicitly`);
          return { destination: await builtin.startDownload({ onProgress: event => process.stderr.write(`\r${event.file}: ${event.bytes}/${event.totalBytes} bytes`) }) };
        }
        if (modelCommand === 'remove') { if (!flags.yes) throw new MDBError('INVALID_ARGUMENT', 'Review mdb embed model preview, then pass --yes to remove the cached model'); await builtin.removeBuiltinModel(); return { removed: true }; }
        if (modelCommand === 'test') { const config = (await client.config()).embedding; if (!config?.provider) throw new MDBError('CAPABILITY_UNAVAILABLE', 'Configure an embedding provider first'); return (await import('../search-semantic/embedder.js')).testEmbedding(config); }
        throw new MDBError('INVALID_ARGUMENT', 'usage: mdb embed model preview|download|status|remove|test [--yes]');
      }
      if (!sub || sub === 'status') return client.search.vectors.status();
      if (sub === 'sync') return client.search.embedSync({ signal: abort.signal, ...(number(flags, 'max-objects') ? { maxObjects: number(flags, 'max-objects')! } : {}) });
      if (sub === 'clear') return client.search.embedClear();
      break;
    case 'index':
      if (sub === 'status') return client.search.health();
      if (sub === 'rebuild') { await client.search.rebuild(flags.scope || flags.workspace ? parseScope(flags) : undefined); return { rebuilt: true }; }
      if (sub === 'sync') return client.search.sync();
      if (sub === 'verify') return v.verify();
      break;
    case 'wiki':
      if (sub === 'import') {
        const verifyImport = third === 'verify';
        if (third && !verifyImport) throw new MDBError('INVALID_ARGUMENT', 'usage: wiki import [--target wiki --namespace SLUG | --workspace ID] --from DIR');
        const target = text(flags, 'target') ?? (text(flags, 'workspace') ? 'workspace' : 'wiki');
        if (!['wiki', 'workspace'].includes(target)) throw new MDBError('INVALID_ARGUMENT', '--target must be wiki or workspace');
        return wikiImport(v, { from: required(text(flags, 'from'), '--from'), target: target as 'wiki'|'workspace', ...(text(flags, 'raw') ? { raw: text(flags, 'raw')! } : {}), ...(text(flags, 'workspace') ? { workspace: text(flags, 'workspace')! } : {}), ...(text(flags, 'namespace') ? { namespace: text(flags, 'namespace')! } : {}), ...(text(flags, 'wiki-collection') ? { wikiCollection: text(flags, 'wiki-collection')! } : {}), ...(text(flags, 'sources-collection') ? { sourcesCollection: text(flags, 'sources-collection')! } : {}), ...(text(flags, 'label') ? { label: text(flags, 'label')! } : {}), ...(number(flags, 'max-bytes') !== undefined ? { maxBytes: number(flags, 'max-bytes')! } : {}), dryRun: !!flags['dry-run'], verify: verifyImport, progress: message => process.stderr.write(`${message}\n`) });
      }
      if (sub === 'retire-workspace') return wikiRetireWorkspace(v, { workspace: required(text(flags, 'workspace') ?? (typeof flags.restore === 'string' ? flags.restore : undefined), '--workspace or --restore NAME'), intoWikiVerified: flags['into-wiki-verified'] === true, restore: flags.restore === true || typeof flags.restore === 'string', allowLeftovers: flags['allow-leftovers'] === true, dryRun: flags['dry-run'] === true });
      if (sub === 'proposals') return (await engine.proposals()).filter(p => p.input.kind === 'wiki_change' && (!text(flags, 'status') || p.status === text(flags, 'status')));
      if (sub === 'propose') {
        const action = third; if (!['retire', 'restore', 'rename', 'merge'].includes(action ?? '')) throw new MDBError('INVALID_ARGUMENT', 'wiki propose requires retire, restore, rename, or merge');
        const splitRef = (value: string, label: string) => { const match = /^(.*):(rev_[A-Za-z0-9_-]+)(?::(.*))?$/.exec(value); if (!match?.[1]) throw new MDBError('INVALID_ARGUMENT', `${label} must be URI:REVISION[:SPAN]`); return { uri: match[1], revisionId: match[2]!, ...(match[3] ? { span: match[3] } : {}) }; };
        return engine.proposeWikiChange({ action: action as 'retire'|'restore'|'rename'|'merge', targetPageId: required(text(flags, action === 'merge' ? 'target' : 'page'), action === 'merge' ? '--target' : '--page'), targetRevisionId: required(text(flags, 'revision'), '--revision'), reason: text(flags, 'reason') ?? '', ...(action === 'restore' ? { restoreRevisionId: required(text(flags, 'to-revision'), '--to-revision') } : {}), ...(action === 'rename' ? { newTitle: required(text(flags, 'title'), '--title') } : {}), ...(action === 'merge' ? { mergeSources: (list(flags, 'source') ?? []).map(value => { const [pageId, revisionId, ...extra] = value.split(':'); if (!pageId || !revisionId || extra.length) throw new MDBError('INVALID_ARGUMENT', '--source must be ID:REVISION'); return { pageId, revisionId }; }), title: required(text(flags, 'title'), '--title'), body: await body(flags), evidence: (list(flags, 'evidence') ?? []).map(value => splitRef(value, '--evidence')) } : {}) });
      }
      if (sub === 'lint') {
        const scopes = text(flags, 'scope')?.split(',').filter(Boolean).map(value => {
          const scopeFlags: Flags = { scope: value }; return parseScope(scopeFlags);
        });
        const checks = text(flags, 'check')?.split(',').filter(Boolean);
        const lintOptions = { ...(scopes ? { scopes } : {}), ...(checks ? { checks: checks as never } : {}), ...(text(flags, 'min-severity') ? { minSeverity: text(flags, 'min-severity') as never } : {}), ...(number(flags, 'limit') !== undefined ? { limit: number(flags, 'limit')! } : {}) };
        return flags.propose ? engine.proposeFromLint({ issues: (await client.wikiLint(lintOptions)).issues, dryRun: flags['dry-run'] === true, limit: number(flags, 'proposal-limit') }) : client.wikiLint(lintOptions);
      }
      break;
    case 'storage': {
      const { storageStatus, cleanupPreview } = await import('../core/storage-lifecycle.js');
      if (sub === 'status' || !sub) return storageStatus();
      if (sub === 'breakdown') return storageStatus();
      if (sub === 'cleanup') {
        if (!flags['dry-run']) throw new MDBError('INVALID_ARGUMENT', 'storage cleanup is report-only; pass --dry-run to preview eligible orphan markers');
        const preview = await cleanupPreview(); const status = await storageStatus();
        return { ...preview, pressure: status.pressure };
      }
      throw new MDBError('INVALID_ARGUMENT', 'usage: mdb storage status|breakdown|cleanup --dry-run');
    }
    case 'skills':
      if (sub === 'list') return client.skills();
      if (sub === 'show') return client.skill(required(third, 'skill name'));
      if (sub === 'run') return client.runSkill(required(third, 'skill name'), jsonInput(flags));
      break;
    case 'backup': if (sub === 'restore') { const restored = await Vault.restoreBackup(required(third, 'source'), required(fourth, 'destination')); const { bumpEpoch } = await import('../replication/feed.js'); const epoch = await bumpEpoch(); return { root: restored.root, serverEpoch: epoch, replicasMustResync: true }; } return v.backup(resolve(id()));
  }
  throw new MDBError('INVALID_ARGUMENT', 'Unknown command. Run mdb help.');
  } finally { process.removeListener('SIGINT', interrupt); try { if (command!=='replica'&&!selectedReplica && !(command === 'init' && flags['dry-run']) && !(command === 'project' && sub === 'unbind') && !['init', 'help', 'intelligence'].includes(command) && !isReadOnlyCommand(command, sub, third, flags) && process.env.MDB_BACKGROUND_PIPELINE !== '1') await touchActivity(root); } finally { await client.close(); } }
}
export async function main(argv = process.argv.slice(2)): Promise<void> {
  const unix = detectUnix(argv); if (unix) { process.exitCode = await unixMain(unix.command, unix.rest, unix.root); process.stdin.destroy(); return; } // Unix-style text tools: own option parsing and exit codes (docs/unix.md)
  const json = argv.includes('--json');
  try { const result = await execute(argv); if (result === STREAMED) return; process.stdout.write(typeof result === 'string' && !json ? result : `${JSON.stringify(result ?? null, null, json ? undefined : 2)}\n`); }
  catch (error) { const code = error instanceof MDBError ? error.code : error instanceof SyntaxError ? 'INVALID_ARGUMENT' : 'INTERNAL_ERROR'; const message = (error as Error).message; process.stderr.write(json ? `${JSON.stringify({ error: { code, message } })}\n` : `${code}: ${message}\n`); process.exitCode = 1; }
}
