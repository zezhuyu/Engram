import '../helpers/isolate-user-state.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Engram, projectKeyOf, type ActorContext } from '../../packages/sdk/index.js';
import { MDBError, OWNER } from '../../packages/core/types.js';
import { createRegistration } from '../../packages/memory/capture.js';
import { ChatProjectRegistry } from '../../packages/chat/projects.js';

async function setup(t: { after(fn: () => void | Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'engram-agent-projects-'));
  const home = await mkdtemp(path.join(tmpdir(), 'engram-agent-projects-home-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); });
  const owner = new Engram(root, OWNER); await owner.init({ sqlite: false });
  await owner.createWorkspace('alpha', 'Alpha'); await owner.createWorkspace('beta', 'Beta');
  await owner.agentProjects.ensureRegistry();
  return { root, home, owner };
}

test('project keys are stable lowercase slugs with bounded ASCII identity', () => {
  assert.equal(projectKeyOf('My Project / Café'), 'my-project-cafe');
  assert.equal(projectKeyOf('Code__Repo-1'), 'code__repo-1');
  assert.ok(projectKeyOf(`${'a'.repeat(70)}x`).length <= 60);
  assert.throws(() => projectKeyOf('🔥'), (error: unknown) => error instanceof MDBError && error.code === 'INVALID_INPUT');
});

test('observe creates one pending Vault record, tracks aliases and hosts, and resolves unknown keys', async t => {
  const { owner } = await setup(t);
  const first = await owner.agentProjects.observe(projectKeyOf('My Project'), { displayName: 'My Project', host: 'codex', cwdHash: 'hash-one' });
  const firstRevision = (await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal', collectionId: 'agent-projects' }] }))[0]!.revisionId;
  const second = await owner.agentProjects.observe('my-project', { displayName: 'Other spelling', host: 'claude-code', cwdHash: 'hash-two' });
  assert.equal(first.state, 'pending'); assert.equal(second.key, first.key);
  const secondRevision = (await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal', collectionId: 'agent-projects' }] }))[0]!.revisionId;
  assert.notEqual(firstRevision, secondRevision);
  assert.equal(second.counts.observations, 2); assert.deepEqual(second.aliases, ['hash-one', 'hash-two']);
  assert.deepEqual(second.hosts, ['codex', 'claude-code']);
  const stableRevision = secondRevision;
  const repeated = await owner.agentProjects.observe('my-project', { displayName: 'Other spelling', host: 'claude-code', cwdHash: 'hash-two' });
  assert.equal(repeated.counts.observations, 2);
  assert.equal((await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal', collectionId: 'agent-projects' }] }))[0]!.revisionId, stableRevision);
  assert.deepEqual(await owner.agentProjects.resolve('missing'), { state: 'unknown' });
  assert.deepEqual(await owner.agentProjects.resolve(first.key), { state: 'pending' });
  assert.equal((await owner.agentProjects.list()).length, 1);
  await owner.close();
});

test('link, remap, unlink and ignore are owner-only, versioned decisions with capture grants', async t => {
  const { root, owner } = await setup(t);
  await owner.grant('personal', 'capture-agent', ['read', 'write']);
  await owner.grant('personal', 'chat-agent', ['read', 'write']);
  await createRegistration(owner.vault, { host: 'codex', principalId: 'capture-agent', workspaceId: 'personal', consent: true });
  const chats = new ChatProjectRegistry(owner.vault);
  await chats.registerSourceAccount({ provider: 'chatgpt', sourceAccountId: 'chat-account' });
  await createRegistration(owner.vault, { host: 'engram-chat-client', principalId: 'chat-agent', workspaceId: 'personal', chatSource: { provider: 'chatgpt', sourceAccountId: 'chat-account' }, consent: true });
  const observed = await owner.agentProjects.observe('repo', { displayName: 'Repo', host: 'codex' });
  const linked = await owner.agentProjects.link('repo', 'alpha');
  assert.equal(linked.state, 'linked'); assert.equal(linked.workspaceId, 'alpha');
  assert.deepEqual(await owner.agentProjects.resolve('repo'), { state: 'linked', workspaceId: 'alpha' });
  assert.deepEqual((await owner.vault.getWorkspace('alpha')).grants['capture-agent'], ['read', 'write']);
  assert.equal((await owner.vault.getWorkspace('alpha')).grants['chat-agent'], undefined);
  const remapped = await owner.agentProjects.remap('repo', 'beta');
  assert.equal(remapped.workspaceId, 'beta'); assert.equal(remapped.history.length, observed.history.length + 2);
  const unlinked = await owner.agentProjects.unlink('repo');
  assert.equal(unlinked.state, 'pending'); assert.equal(unlinked.workspaceId, undefined);
  const ignored = await owner.agentProjects.ignore('repo'); assert.equal(ignored.state, 'ignored');
  assert.equal((await owner.agentProjects.resolve('repo')).state, 'ignored');
  const actor: ActorContext = { actorId: 'capture-agent', permissions: ['workspace:personal:read', 'workspace:personal:write'] };
  const client = new Engram(root, actor);
  await assert.rejects(client.agentProjects.link('repo', 'alpha'), (error: unknown) => error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN');
  await assert.rejects(client.agentProjects.ignore('repo'), (error: unknown) => error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN');
  await client.close(); await owner.close();
});

test('link refuses nonexistent or unreadable destinations without changing project state', async t => {
  const { root, owner } = await setup(t);
  await owner.agentProjects.observe('repo', { displayName: 'Repo' });
  await assert.rejects(owner.agentProjects.link('repo', 'does-not-exist'), (error: unknown) => error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN');
  await owner.vault.setWorkspaceRetired('beta', true);
  await assert.rejects(owner.agentProjects.link('repo', 'beta'), (error: unknown) => error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN');
  await owner.createWorkspace('restricted', 'Restricted');
  const actor: ActorContext = { actorId: 'limited', permissions: ['workspace:personal:read', 'workspace:personal:write'] };
  const limited = new Engram(root, actor);
  await assert.rejects(limited.agentProjects.link('repo', 'restricted'), (error: unknown) => error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN');
  assert.equal((await owner.agentProjects.resolve('repo')).state, 'pending');
  await limited.close(); await owner.close();
});

test('CLI can pre-register an observed project and manage its mapping in an isolated user environment', async t => {
  const { root, home, owner } = await setup(t); await owner.close();
  const run = (...args: string[]) => spawnSync(process.execPath, [path.resolve('bin/mdb.js'), 'memory', 'project', ...args, '--root', root, '--json'], {
    cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), ENGRAM_USER_CONFIG: path.join(home, 'engram-user.json'), ENGRAM_TRUST_FILE: path.join(home, 'trusted.json'), ENGRAM_CACHE_DIR: path.join(home, 'cache') }, timeout: 60_000
  });
  const observed = run('observe', 'CLI Sample', '--host', 'codex', '--cwd-hash', 'cwd-123');
  assert.equal(observed.status, 0, observed.stderr); assert.equal(JSON.parse(observed.stdout).key, 'cli-sample');
  const preRegistered = run('list'); assert.equal(JSON.parse(preRegistered.stdout).length, 1);
  const linked = run('link', 'cli-sample', '--workspace', 'alpha'); assert.equal(linked.status, 0, linked.stderr); assert.equal(JSON.parse(linked.stdout).workspaceId, 'alpha');
  const remapped = run('remap', 'cli-sample', '--workspace', 'beta'); assert.equal(remapped.status, 0, remapped.stderr); assert.equal(JSON.parse(remapped.stdout).workspaceId, 'beta');
  assert.equal(run('ignore', 'cli-sample').status, 0); assert.equal(JSON.parse(run('list').stdout)[0].state, 'ignored');
});
