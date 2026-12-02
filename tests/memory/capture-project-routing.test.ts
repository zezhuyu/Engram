import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { disposableVault } from '../helpers/disposable-vault.js';
import { createAdapter, eventFromHostPayload, ingestRecord, readRegistration, drainSpool, enqueueEvent, spoolStats, createRegistration, recordExplicit } from '../../packages/memory/index.js';
import { AgentProjectRegistry } from '../../packages/memory/agent-projects.js';
import { Vault } from '../../packages/core/vault.js';

type T = { after(fn: () => void | Promise<void>): void };
async function setup(t: T) {
  const { root, vault } = await disposableVault(t);
  await vault.createWorkspace('source', ''); await vault.createWorkspace('target', '');
  await new AgentProjectRegistry(vault).ensureRegistry();
  await vault.grant('personal', 'agent-routing', ['read', 'write']);
  // Never let a test install hooks into the real home (~/.codex/hooks.json): use an isolated settings file.
  const settingsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'engram-routing-hooks-')); t.after(() => fs.rm(settingsDir, { recursive: true, force: true }));
  const adapter = createAdapter('codex', { root, settingsPath: path.join(settingsDir, 'hooks.json') });
  const installed = await adapter.install({ consent: true, principalId: 'agent-routing', workspaceId: 'personal' });
  const registration = (await readRegistration(root, installed.registrationId!))!;
  return { root, vault, registration };
}
function event(registration: Awaited<ReturnType<typeof setup>>['registration'], id: string, cwd?: string) {
  return eventFromHostPayload(registration, { hook_event_name: 'UserPromptSubmit', session_id: 'route-session', prompt: `capture-${id}`, prompt_id: id, ...(cwd ? { cwd } : {}) })!;
}
const documents = (vault: Vault, workspaceId?: string) => vault.listDocuments({ ...(workspaceId ? { scopes: [{ type: 'workspace' as const, workspaceId }] } : {}) });

test('unknown agent project is observed pending and event is tagged in Personal; projectless capture stays Personal', async t => {
  const s = await setup(t);
  const pending = event(s.registration, 'pending', '/work/alpha');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: pending })).status, 'ingested');
  const personal = (await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === pending.eventId)!;
  assert.equal(personal.metadata.projectKey, 'alpha'); assert.equal(personal.metadata.routingState, 'pending');
  assert.equal((await new AgentProjectRegistry(s.vault).resolve('alpha')).state, 'pending');
  const noProject = event(s.registration, 'no-cwd');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: noProject })).status, 'ingested');
  const original = (await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === noProject.eventId)!;
  assert.equal(original.metadata.projectKey, undefined); assert.equal(original.metadata.routingState, undefined);
});

test('project metadata never overrides a registration pinned to a non-personal workspace', async t => {
  const s = await setup(t);
  const projectRegistration = await createRegistration(s.vault, { host: 'codex', principalId: 'project-bound', workspaceId: 'source', consent: true });
  const projectEvent = eventFromHostPayload(projectRegistration, { hook_event_name: 'UserPromptSubmit', session_id: 'bound-session', prompt: 'bound event', prompt_id: 'bound-event', cwd: '/work/unreviewed' })!;
  assert.equal((await ingestRecord(s.root, { registrationId: projectRegistration.id, event: projectEvent })).status, 'ingested');
  const saved = (await documents(s.vault, 'source')).find(doc => doc.metadata.eventId === projectEvent.eventId)!;
  assert.equal(saved.metadata.projectKey, undefined);
  assert.equal(saved.metadata.routingState, undefined);
  assert.equal((await new AgentProjectRegistry(s.vault).resolve('unreviewed')).state, 'unknown');
});

test('a principal that loses its pinned workspace grant follows the existing Vault write rejection path', async t => {
  const s = await setup(t);
  await s.vault.revoke('personal', 'agent-routing');
  const noGrant = event(s.registration, 'lost-write', '/work/lost-write');
  const result = await ingestRecord(s.root, { registrationId: s.registration.id, event: noGrant });
  assert.equal(result.status, 'rejected');
  assert.equal((await documents(s.vault)).some(doc => doc.metadata.eventId === noGrant.eventId), false);
});

test('registry cache avoids per-event listings and expires so an external remap becomes visible', async t => {
  const s = await setup(t);
  let tick = new Date('2026-01-01T00:00:00.000Z');
  const registry = new AgentProjectRegistry(s.vault, () => tick);
  await registry.observe('cached', { displayName: 'cached', host: 'codex' });
  let documentLists = 0;
  const originalList = s.vault.listDocuments.bind(s.vault);
  s.vault.listDocuments = (async (...args: Parameters<typeof s.vault.listDocuments>) => { documentLists++; return originalList(...args); }) as typeof s.vault.listDocuments;
  for (let i = 0; i < 8; i++) {
    await registry.ensureRegistry();
    await registry.observe('cached', { displayName: 'cached', host: 'codex' });
    await registry.resolve('cached');
  }
  assert.equal(documentLists, 0, 'positive project cache bypasses registry document listings');

  await registry.link('cached', 'target');
  await registry.resolve('cached');
  const docs = await originalList({ scopes: [{ type: 'workspace', workspaceId: 'personal', collectionId: 'agent-projects' }] });
  const doc = docs.find(item => item.metadata.projectKey === 'cached')!;
  const body = JSON.parse(doc.body) as { workspaceId: string; history: unknown[]; updatedAt: string };
  body.workspaceId = 'source'; body.history.push({ state: 'linked', workspaceId: 'source', at: tick.toISOString(), actorId: 'owner' });
  await s.vault.patch({ objectId: doc.id, expectedRevisionId: doc.revisionId, body: JSON.stringify(body), metadataPatch: { workspaceId: 'source' } });
  assert.deepEqual(await registry.resolve('cached'), { state: 'linked', workspaceId: 'target' }, 'cache remains bounded but stable inside its TTL');
  tick = new Date(tick.getTime() + 5_001);
  assert.deepEqual(await registry.resolve('cached'), { state: 'linked', workspaceId: 'source' });
});

test('linked routing and remap affect only future captures; replay remains a no-op', async t => {
  const s = await setup(t), registry = new AgentProjectRegistry(s.vault);
  await registry.observe('alpha', { displayName: 'alpha', host: 'codex' }); await registry.link('alpha', 'target');
  const first = event(s.registration, 'linked-one', '/work/alpha');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: first })).status, 'ingested');
  assert.equal((await documents(s.vault, 'target')).filter(doc => doc.metadata.eventId === first.eventId).length, 1);
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: first })).status, 'duplicate');
  await registry.remap('alpha', 'source');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: first })).status, 'duplicate', 'replaying after remap does not create a second copy');
  assert.equal((await documents(s.vault, 'source')).filter(doc => doc.metadata.eventId === first.eventId).length, 0);
  const second = event(s.registration, 'linked-two', '/work/alpha');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: second })).status, 'ingested');
  assert.equal((await documents(s.vault, 'source')).filter(doc => doc.metadata.eventId === second.eventId).length, 1);
  assert.equal((await documents(s.vault, 'target')).filter(doc => doc.metadata.eventId === second.eventId).length, 0);
});

test('hostile workspace metadata is ignored and ACL-denied linked destination falls back to pending Personal', async t => {
  const s = await setup(t), registry = new AgentProjectRegistry(s.vault);
  await registry.observe('alpha', { displayName: 'alpha', host: 'codex' }); await registry.link('alpha', 'target');
  await s.vault.grant('target', 'agent-routing', ['read']);
  const hostile = eventFromHostPayload(s.registration, { hook_event_name: 'UserPromptSubmit', session_id: 'route-session', prompt: 'capture-acl-fallback', prompt_id: 'acl-fallback', cwd: '/work/alpha', workspaceId: 'target' })!;
  assert.equal(hostile.workspaceId, 'personal');
  const result = await ingestRecord(s.root, { registrationId: s.registration.id, event: hostile });
  assert.equal(result.status, 'ingested'); assert.equal(result.routingFallback, true);
  const personal = (await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === hostile.eventId)!;
  assert.equal(personal.metadata.routingState, 'pending'); assert.equal(personal.metadata.projectKey, 'alpha');
  assert.equal((await documents(s.vault, 'target')).some(doc => doc.metadata.eventId === hostile.eventId), false);
});

test('ignored routing is tagged and drain reports a fallback when linked ACL disappears', async t => {
  const s = await setup(t), registry = new AgentProjectRegistry(s.vault);
  await registry.observe('ignored', { displayName: 'ignored', host: 'codex' }); await registry.ignore('ignored');
  const ignored = event(s.registration, 'ignored', '/work/ignored');
  assert.equal((await ingestRecord(s.root, { registrationId: s.registration.id, event: ignored })).status, 'ingested');
  assert.equal((await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === ignored.eventId)?.metadata.routingState, 'ignored');
  await registry.observe('denied', { displayName: 'denied', host: 'codex' }); await registry.link('denied', 'target');
  await s.vault.grant('target', 'agent-routing', ['read']);
  await enqueueEvent(s.root, { registrationId: s.registration.id, event: event(s.registration, 'drain-fallback', '/work/denied') });
  const result = await drainSpool(s.root);
  assert.equal(result.routingFallbacks, 1); assert.equal((await spoolStats(s.root)).queued, 0);
});

test('registry errors and retired linked workspaces retain events in pending Personal', async t => {
  const s = await setup(t), registry = new AgentProjectRegistry(s.vault);
  const originalObserve = AgentProjectRegistry.prototype.observe;
  try {
    AgentProjectRegistry.prototype.observe = async function () { throw new Error('simulated registry outage'); };
    const failedRegistryEvent = event(s.registration, 'registry-outage', '/work/registry-outage');
    const failedResult = await ingestRecord(s.root, { registrationId: s.registration.id, event: failedRegistryEvent });
    assert.equal(failedResult.status, 'ingested');
    assert.equal(failedResult.routingFallback, true);
    const fallback = (await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === failedRegistryEvent.eventId)!;
    assert.equal(fallback.metadata.routingState, 'pending');
    assert.equal(fallback.metadata.projectKey, 'registry-outage');
  } finally { AgentProjectRegistry.prototype.observe = originalObserve; }

  await registry.observe('retired', { displayName: 'retired', host: 'codex' });
  await registry.link('retired', 'target');
  await s.vault.setWorkspaceRetired('target', true);
  const retired = event(s.registration, 'retired-target', '/work/retired');
  const retiredResult = await ingestRecord(s.root, { registrationId: s.registration.id, event: retired });
  assert.equal(retiredResult.status, 'ingested'); assert.equal(retiredResult.routingFallback, true);
  assert.equal((await documents(s.vault, 'personal')).find(doc => doc.metadata.eventId === retired.eventId)?.metadata.routingState, 'pending');
});

test('explicit notes keep their registration scope and do not create project registry entries', async t => {
  const s = await setup(t);
  const explicitRegistration = await createRegistration(s.vault, { host: 'codex', principalId: 'explicit-agent', workspaceId: 'source', capture: ['note.created'], consent: true });
  await recordExplicit(s.root, explicitRegistration.id, { type: 'note.created', sessionId: 'explicit-session', text: 'Saved deliberately.' });
  assert.equal((await drainSpool(s.root)).ingested, 1);
  const note = (await documents(s.vault, 'source')).find(doc => doc.kind === 'note' && doc.body === 'Saved deliberately.')!;
  assert.equal(note.metadata.projectKey, undefined); assert.equal(note.metadata.routingState, undefined);
  assert.equal((await new AgentProjectRegistry(s.vault).list()).length, 0);
});
