import '../helpers/isolate-user-state.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Engram, OWNER, projectKeyOf, type Document } from '../../packages/sdk/index.js';

async function setup(t: { after(fn: () => void | Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'engram-agent-project-move-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const owner = new Engram(root, OWNER); await owner.init({ sqlite: false });
  await owner.createWorkspace('project-workspace', 'Project workspace');
  await owner.agentProjects.ensureRegistry();
  await owner.agentProjects.observe('sample-project', { displayName: 'Sample Project' });
  await owner.agentProjects.link('sample-project', 'project-workspace');
  return { owner, root };
}

async function event(owner: Engram, input: { kind?: 'observation' | 'session'; title: string; body?: string; metadata?: Record<string, unknown>; createdAt?: string }) {
  return owner.put({
    scope: { type: 'workspace', workspaceId: 'personal' }, kind: input.kind ?? 'observation', title: input.title, body: input.body ?? input.title,
    tags: ['memory', 'test'], metadata: { ...(input.metadata ?? {}), ...(input.createdAt ? { eventTime: input.createdAt } : {}) }
  });
}

async function personalDocs(owner: Engram): Promise<Document[]> {
  return owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'personal' }] });
}

test('dry run reports planned events without changing either workspace', async t => {
  const { owner } = await setup(t);
  const source = await event(owner, { title: 'dry-run-secret', metadata: { projectKey: 'sample-project' } });
  const before = await personalDocs(owner), destinationBefore = await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'project-workspace' }] });
  assert.deepEqual(await owner.agentProjects.moveProjectEvents('sample-project'), { planned: 1, moved: 0, skippedAlreadyMoved: 0, skippedUnreadable: 0, errors: [] });
  assert.equal((await owner.vault.get(source.id)).revisionId, source.revisionId);
  assert.deepEqual((await personalDocs(owner)).map(d => [d.id, d.revisionId]), before.map(d => [d.id, d.revisionId]));
  assert.deepEqual(await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'project-workspace' }] }), destinationBefore);
  await owner.close();
});

test('apply copies provenance and timestamps, tombstones source, retains history, and is idempotent', async t => {
  const { owner } = await setup(t);
  const source = await event(owner, { title: 'migration-proof', body: 'unique searchable migration text', metadata: { projectKey: 'sample-project' }, createdAt: '2020-01-02T03:04:05.000Z' });
  const result = await owner.agentProjects.moveProjectEvents('sample-project', { apply: true });
  assert.deepEqual(result, { planned: 1, moved: 1, skippedAlreadyMoved: 0, skippedUnreadable: 0, errors: [] });
  const copy = (await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'project-workspace' }] })).find(d => d.metadata.movedFrom);
  assert.ok(copy); assert.equal(copy.title, source.title); assert.equal(copy.body, source.body); assert.deepEqual(copy.tags, source.tags);
  assert.deepEqual(copy.metadata.movedFrom, { uri: source.uri, revisionId: source.revisionId });
  assert.deepEqual(copy.metadata.movedOriginalTimestamps, { createdAt: source.createdAt, updatedAt: source.updatedAt });
  assert.ok(copy.evidence.some(e => e.uri === source.uri && e.revisionId === source.revisionId));
  assert.ok(copy.links.some(link => link.type === 'moved_from' && link.target === source.uri && link.revisionId === source.revisionId));
  const history = await owner.vault.history(source.id);
  assert.equal(history.length, 2); assert.equal(history.at(-1)?.status, 'deleted');
  const again = await owner.agentProjects.moveProjectEvents('sample-project', { apply: true });
  assert.equal(again.moved, 0); assert.equal(again.skippedAlreadyMoved, 1); assert.equal(again.errors.length, 0);
  const destination = await owner.query({ query: 'unique searchable migration text', mode: 'keyword', scopes: [{ type: 'workspace', workspaceId: 'project-workspace' }] });
  const personal = await owner.query({ query: 'unique searchable migration text', mode: 'keyword', scopes: [{ type: 'workspace', workspaceId: 'personal' }] });
  assert.ok(destination.hits.some(hit => hit.objectId === copy.id)); assert.equal(personal.hits.some(hit => hit.objectId === source.id), false);
  await owner.close();
});

test('legacy project slug matches and linked sessions move with their observations', async t => {
  const { owner } = await setup(t);
  const session = await event(owner, { kind: 'session', title: 'legacy-session', metadata: { hostSessionId: 'host-session-1' } });
  const legacy = await event(owner, { title: 'legacy-observation', metadata: { project: 'Sample Project', hostSessionId: 'host-session-1' } });
  const unrelated = await event(owner, { title: 'other-project', metadata: { project: 'other-project' } });
  const result = await owner.agentProjects.moveProjectEvents('sample-project', { apply: true });
  assert.equal(result.planned, 2); assert.equal(result.moved, 2); assert.equal(result.errors.length, 0);
  assert.equal((await owner.vault.get(session.id)).status, 'deleted'); assert.equal((await owner.vault.get(legacy.id)).status, 'deleted');
  assert.equal((await owner.vault.get(unrelated.id)).status, 'active');
  await owner.close();
});

test('non-owner cannot trigger a backfill, and the source stays active', async t => {
  const { owner, root } = await setup(t);
  const source = await event(owner, { title: 'private-project-event', metadata: { projectKey: 'sample-project' } });
  const limited = new Engram(root, { actorId: 'no-personal', permissions: ['workspace:project-workspace:read', 'workspace:project-workspace:write'] });
  await assert.rejects(limited.agentProjects.moveProjectEvents('sample-project'));
  assert.equal((await owner.vault.get(source.id)).status, 'active');
  await limited.close(); await owner.close();
});

test('partial delete failure leaves the source intact and the next apply resumes from its verified copy', async t => {
  const { owner } = await setup(t);
  const source = await event(owner, { title: 'resume-event', metadata: { projectKey: 'sample-project' } });
  const originalDelete = owner.vault.delete.bind(owner.vault); let failOnce = true;
  owner.vault.delete = async (...args: Parameters<typeof owner.vault.delete>) => {
    if (failOnce) { failOnce = false; throw new Error('simulated delete interruption'); }
    return originalDelete(...args);
  };
  const interrupted = await owner.agentProjects.moveProjectEvents('sample-project', { apply: true });
  assert.equal(interrupted.moved, 0); assert.equal(interrupted.errors.length, 1);
  assert.equal((await owner.vault.get(source.id)).status, 'active');
  const resumed = await owner.agentProjects.moveProjectEvents('sample-project', { apply: true });
  assert.equal(resumed.moved, 1); assert.equal(resumed.errors.length, 0);
  assert.equal((await owner.vault.get(source.id)).status, 'deleted');
  assert.equal((await owner.vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: 'project-workspace' }] })).filter(d => d.metadata.movedFrom).length, 1);
  await owner.close();
});

test('backfill requires a valid limit and a linked project', async t => {
  const { owner } = await setup(t);
  await assert.rejects(owner.agentProjects.moveProjectEvents('sample-project', { limit: 0 }));
  await owner.agentProjects.unlink('sample-project');
  await assert.rejects(owner.agentProjects.moveProjectEvents('sample-project'));
  assert.equal(projectKeyOf('Sample Project'), 'sample-project');
  await owner.close();
});

test('CLI backfill defaults to dry run, applies with --apply, and accepts --limit', async t => {
  const { owner, root } = await setup(t);
  const source = await event(owner, { title: 'cli-backfill', metadata: { projectKey: 'sample-project' } });
  await owner.close();
  const home = await mkdtemp(path.join(tmpdir(), 'engram-agent-project-cli-home-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const run = (...args: string[]) => spawnSync(process.execPath, [path.resolve('bin/mdb.js'), 'memory', 'project', 'backfill', 'sample-project', ...args, '--root', root, '--json'], {
    cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), ENGRAM_USER_CONFIG: path.join(home, 'engram-user.json'), ENGRAM_TRUST_FILE: path.join(home, 'trusted.json'), ENGRAM_CACHE_DIR: path.join(home, 'cache') }, timeout: 60_000
  });
  const preview = run(); assert.equal(preview.status, 0, preview.stderr); assert.equal(JSON.parse(preview.stdout).planned, 1);
  const apply = run('--apply', '--limit', '1'); assert.equal(apply.status, 0, apply.stderr); assert.equal(JSON.parse(apply.stdout).moved, 1);
  const check = new Engram(root, OWNER); assert.equal((await check.vault.get(source.id)).status, 'deleted'); await check.close();
});
