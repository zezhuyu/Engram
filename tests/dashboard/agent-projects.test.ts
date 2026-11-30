import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import vm from 'node:vm';
import { Engram } from '../../packages/sdk/index.js';
import { createDashboardServer } from '../../packages/dashboard/server.js';
import { assets } from '../../packages/dashboard/ui/view-model.js';
import { disposableVault, compactScript } from './helpers.js';

async function call(port: number, token: string | undefined, path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() as any };
}

test('agent project dashboard API requires auth and owner access', async t => {
  const v = await disposableVault(), dashboard = await createDashboardServer({ engram: v.engram, idleMs: 60_000 });
  t.after(async () => { await dashboard.close(); await v.cleanup(); });
  assert.equal((await call(dashboard.port, undefined, '/api/agent-projects')).status, 401);
  const actor = new Engram(v.root, { actorId: 'project-viewer', permissions: [] });
  const limited = await createDashboardServer({ engram: actor, idleMs: 60_000 });
  t.after(async () => { await limited.close(); await actor.close(); });
  assert.equal((await call(limited.port, limited.token, '/api/agent-projects')).status, 403);
  assert.equal((await call(limited.port, limited.token, '/api/agent-projects/ignore', 'POST', { key: 'sample' })).status, 403);
  assert.equal((await call(dashboard.port, dashboard.token, '/api/agent-projects', 'GET', undefined, { Origin: 'http://attacker.invalid' })).status, 403);
});

test('agent project APIs link, remap, unlink, ignore and backfill with a bounded pending count', async t => {
  const v = await disposableVault(), dashboard = await createDashboardServer({ engram: v.engram, idleMs: 60_000 });
  t.after(async () => { await dashboard.close(); await v.cleanup(); });
  const registry = v.engram.agentProjects;
  await registry.ensureRegistry();
  await registry.observe('sample', { displayName: 'Sample Project', host: 'codex', cwdHash: 'cwd-1' });
  const observation = await v.engram.put({
    scope: { type: 'workspace', workspaceId: 'personal' }, kind: 'observation', title: 'Project event', body: 'event body',
    metadata: { projectKey: 'sample', routingState: 'pending', hostSessionId: 'session-1' }
  });
  await v.engram.put({ scope: { type: 'workspace', workspaceId: 'personal' }, kind: 'observation', title: 'Other event', body: 'not counted', metadata: { projectKey: 'other', routingState: 'pending' } });
  const initial = await call(dashboard.port, dashboard.token, '/api/agent-projects');
  assert.equal(initial.status, 200);
  const project = initial.body.projects.find((item: any) => item.key === 'sample');
  assert.equal(project.pendingEventCount, 1);
  assert.deepEqual(initial.body.projects.find((item: any) => item.key === 'other'), undefined);

  const linked = await call(dashboard.port, dashboard.token, '/api/agent-projects/link', 'POST', { key: 'sample', workspaceId: 'sample', createWorkspace: true });
  assert.equal(linked.status, 200); assert.equal(linked.body.project.workspaceId, 'sample');
  assert.ok((await v.engram.listWorkspaces()).some(workspace => workspace.id === 'sample'));
  const preview = await call(dashboard.port, dashboard.token, '/api/agent-projects/backfill', 'POST', { key: 'sample', apply: false });
  assert.equal(preview.status, 200); assert.equal(preview.body.result.planned, 1); assert.equal(await v.engram.get(observation.id).then(doc => doc.status), 'active');
  const applied = await call(dashboard.port, dashboard.token, '/api/agent-projects/backfill', 'POST', { key: 'sample', apply: true });
  assert.equal(applied.status, 200); assert.equal(applied.body.result.moved, 1); assert.equal((await v.engram.get(observation.id)).status, 'deleted');
  assert.equal((await v.engram.history(observation.id)).length, 2);

  const remapped = await call(dashboard.port, dashboard.token, '/api/agent-projects/remap', 'POST', { key: 'sample', workspaceId: 'target' });
  assert.equal(remapped.status, 404, 'remap requires an existing accessible workspace');
  await v.engram.createWorkspace('target', 'Target');
  const remapOk = await call(dashboard.port, dashboard.token, '/api/agent-projects/remap', 'POST', { key: 'sample', workspaceId: 'target' });
  assert.equal(remapOk.body.project.workspaceId, 'target');
  const unlinked = await call(dashboard.port, dashboard.token, '/api/agent-projects/unlink', 'POST', { key: 'sample' });
  assert.equal(unlinked.body.project.state, 'pending');
  const ignored = await call(dashboard.port, dashboard.token, '/api/agent-projects/ignore', 'POST', { key: 'sample' });
  assert.equal(ignored.body.project.state, 'ignored');
});

test('Projects screen renders mocked registry data with DOM text helpers', async () => {
  const script = compactScript(assets['/assets/app.js']!.body), start = script.indexOf('async function projectsPage(){'), end = script.indexOf('\nasync function wikiReviewPage()', start);
  assert.ok(start >= 0 && end > start, 'Projects page is part of the served server dashboard');
  class Element {
    children: Element[] = []; textContent = ''; className = ''; value = ''; href = ''; type = ''; onclick?: () => unknown;
    append(...items: Element[]) { this.children.push(...items); }
    replaceChildren(...items: Element[]) { this.children = items; }
    setAttribute() {}
    addEventListener() {}
    get innerText(): string { return this.textContent + this.children.map(child => child.innerText).join(' '); }
  }
  const content = new Element(), makeNode = (_tag: string, cls = '', text = '') => { const item = new Element(); item.className = cls; item.textContent = text; return item; };
  const context = {
    node: makeNode, panel: (title: string) => makeNode('section', 'panel', title), pageHeader: (title: string) => makeNode('header', '', title),
    document: { createElement: () => new Element() }, content, Date,
    notify() {}, confirm: () => true,
    api: async () => ({ projects: [{ key: 'safe-key', displayName: '<img src=x>', state: 'pending', suggestedWorkspaceId: 'safe-key', aliases: ['a'], hosts: ['codex'], pendingEventCount: 3, updatedAt: '2026-01-01T00:00:00Z' }], workspaces: [] })
  };
  const render = vm.runInNewContext(`${script.slice(start, end)}; projectsPage`, context) as () => Promise<void>;
  await render();
  assert.match(content.innerText, /<img src=x>/); assert.match(content.innerText, /3/); assert.match(content.innerText, /Accept/);
  assert.doesNotMatch(script, /innerHTML|outerHTML/);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('overview shows only the pending project count locally and skips that API remotely', async () => {
  const script = compactScript(assets['/assets/app.js']!.body), start = script.indexOf('async function overview(){'), end = script.indexOf('\nfunction runAction(', start);
  assert.ok(start >= 0 && end > start);
  class Element {
    children: Element[] = []; textContent = ''; className = ''; href = '';
    append(...items: Element[]) { this.children.push(...items); }
    addEventListener() {}
    get innerText(): string { return this.textContent + this.children.map(child => child.innerText).join(' '); }
  }
  const makeNode = (_tag: string, cls = '', text = '') => { const item = new Element(); item.className = cls; item.textContent = text; return item; };
  const render = async (limitedRemote: boolean) => {
    const requested: string[] = [], context = {
      node: makeNode, pageHeader: (title: string) => makeNode('header', '', title), runAction: () => new Element(), attentionBlock: () => new Element(), cardGrid: () => new Element(), dreamSummary: () => new Element(),
      limitedRemote, api: async (path: string) => { requested.push(path); return path === '/api/agent-projects' ? { projects: [{ key: 'private-folder-name', state: 'pending' }, { key: 'linked-folder', state: 'linked' }] } : {}; },
      go() {},
    };
    const overview = vm.runInNewContext(`${script.slice(start, end)}; overview`, context) as () => Promise<Element>;
    return { view: await overview(), requested };
  };
  const local = await render(false);
  assert.match(local.view.innerText, /1 project waiting for review/);
  assert.doesNotMatch(local.view.innerText, /private-folder-name|linked-folder/);
  assert.ok(local.requested.includes('/api/agent-projects'));
  const remote = await render(true);
  assert.doesNotMatch(remote.view.innerText, /project waiting for review|private-folder-name/);
  assert.ok(!remote.requested.includes('/api/agent-projects'));
});

const lan = Object.values(os.networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
test('agent project APIs remain local-only from LAN peers', { skip: lan ? false : 'no non-loopback interface' }, async t => {
  const v = await disposableVault(), dashboard = await createDashboardServer({ engram: v.engram, idleMs: 60_000, host: '0.0.0.0' });
  t.after(async () => { await dashboard.close(); await v.cleanup(); });
  const base = `http://${lan}:${dashboard.port}`, password = 'projects-local-only-password-2026';
  const headers = { Origin: base, 'Content-Type': 'application/json' };
  const setup = await fetch(base + '/api/auth/setup', { method: 'POST', headers, body: JSON.stringify({ token: dashboard.token, password, confirm: password }) });
  assert.ok(setup.status === 200 || setup.status === 409);
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  for (const [path, method, body] of [
    ['/api/agent-projects', 'GET', undefined], ['/api/agent-projects/link', 'POST', { key: 'sample' }],
    ['/api/agent-projects/remap', 'POST', { key: 'sample' }], ['/api/agent-projects/unlink', 'POST', { key: 'sample' }],
    ['/api/agent-projects/ignore', 'POST', { key: 'sample' }], ['/api/agent-projects/backfill', 'POST', { key: 'sample' }]
  ] as const) {
    const response = await fetch(base + path, { method, headers: { Cookie: cookie, 'X-Engram-Dashboard': '1', ...(body ? { Origin: base, 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    assert.equal(response.status, 403, `LAN ${method} ${path} is refused`);
    assert.equal((await response.json() as any).error.code, 'LOCAL_ONLY');
  }
});

test('a pending-count scan that exceeds its limits never turns the projects page into a 500', async t => {
  const v = await disposableVault(), dashboard = await createDashboardServer({ engram: v.engram, idleMs: 60_000 });
  t.after(async () => { await dashboard.close(); await v.cleanup(); });
  await v.engram.agentProjects.ensureRegistry();
  await v.engram.agentProjects.observe('big', { displayName: 'Big', host: 'codex' });
  const queries = v.engram.queries as unknown as { run: (...args: unknown[]) => Promise<unknown> };
  const original = queries.run.bind(queries); let fail = true;
  queries.run = async (...args: unknown[]) => { if (fail) throw Object.assign(new Error('Query exceeded its 2000 ms deadline'), { code: 'RESOURCE_LIMIT' }); return original(...args); };
  const first = await call(dashboard.port, dashboard.token, '/api/agent-projects');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.projects.find((item: any) => item.key === 'big').pendingEventCount, null, 'counts are reported as unavailable, not as zero');
  fail = false;
  const second = await call(dashboard.port, dashboard.token, '/api/agent-projects');
  assert.equal(second.status, 200);
  assert.equal(second.body.projects.find((item: any) => item.key === 'big').pendingEventCount, 0, 'counts return once a scan succeeds');
});
