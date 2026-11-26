import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { assetsFor } from '../../packages/dashboard/ui/assets.js';
import { createDashboardServer } from '../../packages/dashboard/server.js';
import { compactScript, disposableVault } from './helpers.js';

test('the health pill shows Disconnected after a failed refresh instead of the last good result, and recovers', () => {
  for (const mode of ['server', 'client'] as const) {
    const source = compactScript(assetsFor(mode)['/assets/app.js']!.body as string);
    const start = source.indexOf('let linkDown=false'), end = source.indexOf('\nfunction dataTable(', start);
    assert.ok(start >= 0 && end > start, `${mode}: setHealth is available`);
    const node = (tag: string, className = '', text = '') => ({ tag, className, textContent: text });
    const health: { className: string; title: string; children: Array<{ textContent: string }> ; replaceChildren(...items: Array<{ textContent: string }>): void } = { className: '', title: '', children: [], replaceChildren(...items) { this.children = items; } };
    const sandbox: Record<string, unknown> = { health, node, icons: { ok: '✓', attention: '!', problem: 'x', unknown: '?' }, statusTone: () => 'ok', status: { doctor: { state: 'ok' } } };
    const api = vm.runInNewContext(`${source.slice(start, end)};({set:v=>{linkDown=v},run:setHealth})`, sandbox) as { set(value: boolean): void; run(): void };
    const label = () => health.children.map(child => child.textContent).join('');
    api.run(); assert.match(label(), /OK/, `${mode}: healthy`);
    api.set(true); api.run(); assert.match(label(), /Disconnected/, `${mode}: a stale OK must not remain`); assert.match(health.className, /state-problem/);
    api.set(false); api.run(); assert.match(label(), /OK/, `${mode}: recovers`);
  }
  for (const mode of ['server', 'client'] as const) {
    const source = compactScript(assetsFor(mode)['/assets/app.js']!.body as string);
    assert.match(source, /linkDown=true/, `${mode}: a failed refresh marks the link down`);
    assert.match(source, /linkDown=false/, `${mode}: a good refresh clears it`);
  }
});

test('profile domain discovery is session-only, refuses without a model or consent, and never errors the dashboard', async t => {
  const vault = await disposableVault();
  const dashboard = await createDashboardServer({ engram: vault.engram, idleMs: 60_000 });
  t.after(async () => { await dashboard.close(); await vault.cleanup(); });
  const origin = `http://127.0.0.1:${dashboard.port}`, password = 'discovery-test-password-2026', json = { Origin: origin, 'Content-Type': 'application/json' };
  const setup = await fetch(origin + '/api/auth/setup', { method: 'POST', headers: json, body: JSON.stringify({ token: dashboard.token, password, confirm: password }) }); assert.equal(setup.status, 200);
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ password }) }); const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const post = (headers: Record<string, string>) => fetch(origin + '/api/profile/domains', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ operation: 'discover' }) });
  assert.equal((await post({})).status, 401, 'anonymous requests are refused');
  const reply = await post({ Cookie: cookie, Origin: origin, 'X-Engram-Dashboard': '1' });
  assert.equal(reply.status, 200, await reply.clone().text());
  const body = await reply.json() as { discovery: { status: string; reason?: string; classified?: number; calls?: number } };
  assert.ok(['unavailable', 'complete'].includes(body.discovery.status));
  if (body.discovery.status === 'unavailable') assert.ok(body.discovery.reason && body.discovery.reason.length > 10);
  else assert.equal(body.discovery.calls, 0, 'an empty profile makes no model call');
});

test('the client this-device page shows services as short readable lines, never raw JSON or launchctl output', () => {
  const source = compactScript(assetsFor('client')['/assets/app.js']!.body as string);
  const start = source.indexOf('function serviceLine('), end = source.indexOf('async function clientWorkspacesPage(', start);
  assert.ok(start >= 0 && end > start, 'serviceLine is available');
  const line = vm.runInNewContext(`${source.slice(start, end)};serviceLine`, {}) as (svc: unknown) => string;
  assert.equal(line({ installed: true, loaded: true, running: true, pid: 1034, lastExit: null, output: 'gui/501/x = {\n\tstate = running\n}' }), 'Running · PID 1034');
  assert.equal(line({ installed: true, loaded: true, running: true, pid: 1017, port: 4872, host: '127.0.0.1' }), 'Running · PID 1017 · 127.0.0.1:4872');
  assert.equal(line({ installed: true, loaded: true, running: false, lastExit: 1 }), 'Loaded, not running · last exit 1');
  assert.equal(line({ installed: true }), 'Installed, not loaded');
  assert.equal(line({}), 'Not installed');
  assert.equal(line(undefined), 'Not available');
  assert.ok(!/[{}]|launchctl|gui\//.test(line({ installed: true, loaded: true, running: true, pid: 1, output: 'gui/501/x = {' })));
});

test('every dashboard mode declares the globals the shared sign-in code assigns, so a successful sign-in never falls back to the login form', () => {
  for (const mode of ['server', 'client'] as const) {
    const source = compactScript(assetsFor(mode)['/assets/app.js']!.body as string);
    assert.match(source, /\blet [^;]*\blimitedRemote=false/, `${mode}: limitedRemote is declared`);
    assert.match(source, /limitedRemote=!!info\.limited/, `${mode}: shared init assigns it`);
  }
});

test('the client replica status is plain sentences, with no JSON, raw timestamps or field names', () => {
  const source = compactScript(assetsFor('client')['/assets/app.js']!.body as string);
  const start = source.indexOf('function wordsOf('), mid = source.indexOf('function safe(', start), end = source.indexOf('function formatDuration', 0);
  const helpers = source.slice(source.indexOf('function formatDuration('), source.indexOf('function wordsOf('));
  const readable = source.slice(start, source.indexOf('function fmt(', mid));
  const fmtFn = source.slice(source.indexOf('function fmt('), source.indexOf('\n', source.indexOf('function fmt(')));
  const relative = source.slice(source.indexOf('function relativeLabel('), source.indexOf('function relativeTimeNode('));
  const rowsStart = source.indexOf('function bytesLabel('), rowsEnd = source.indexOf('async function clientWorkspacesPage(', rowsStart);
  assert.ok(start > 0 && rowsStart > 0 && rowsEnd > rowsStart && end >= 0, 'helpers present');
  const rows = vm.runInNewContext(`${helpers};${readable};${fmtFn};${relative};${source.slice(rowsStart, rowsEnd)};replicaStatusRows`, {}) as (status: unknown) => Array<[string, string]>;
  const out = rows({ state: 'synced', daemonRunning: true, pid: 48487, pendingPush: 0, diverged: 0, deferred: 0, held: 0, epochState: 'ready', lastPullAt: null, lastPushAt: null, lastContactAt: new Date().toISOString(), profileSnapshotAt: new Date(Date.now() - 3_600_000).toISOString(), profileSnapshotAgeMs: 3_600_000, workspaceStatus: [], lastError: null, backoffMs: 0, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), quotas: { maxReplicaBytes: 2147483648, maxPendingOps: 10000, maxPendingBytes: 268435456, maxBlobBytes: 67108864, pendingOps: 0, pendingBytes: 0 }, blobs: { local: 0, remote: 0, tooLarge: 0 } });
  const map = new Map(out);
  assert.equal(map.get('Sync state'), 'Synced'); assert.equal(map.get('Sync service'), 'Running (process 48487)');
  assert.equal(map.get('Local storage limit'), '2 GB'); assert.equal(map.get('Largest file allowed'), '64 MB');
  assert.equal(map.get('Pending changes'), '0 of 10,000 · 0 B of 256 MB'); assert.equal(map.get('Workspaces'), 'None enrolled yet'); assert.equal(map.get('Last error'), 'None');
  assert.equal(map.get('Last download'), '—');
  assert.match(map.get('Last contact with server')!, /\(now\)|ago|\d/);
  for (const [, text] of out) assert.doesNotMatch(text, /[{}\[\]"]|T\d\d:\d\d:\d\d\.\d{3}Z/, text);
});
