import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readDashboardStatus, summarizeIndex } from '../../packages/dashboard/status.js';
import { disposableVault } from './helpers.js';
import { IntelligenceEngine } from '../../packages/intelligence/index.js';

test('dashboard status summarizes an empty vault and excludes document content and secrets', async t => {
  const v = await disposableVault(); t.after(v.cleanup);
  const priorProvider = process.env.ENGRAM_MODEL_PROVIDER; process.env.ENGRAM_MODEL_PROVIDER = '';
  t.after(() => { if (priorProvider === undefined) delete process.env.ENGRAM_MODEL_PROVIDER; else process.env.ENGRAM_MODEL_PROVIDER = priorProvider; });
  await v.engram.vault.setConfig(config => { config.model.provider = null; });
  await v.engram.createWorkspace('dashboard-test');
  await v.engram.put({ scope: { type: 'workspace', workspaceId: 'dashboard-test' }, kind: 'note', title: 'DASHBOARD_TITLE_SENTINEL', body: 'DASHBOARD_BODY_SENTINEL' });
  process.env.DASH_FAKE_SECRET = 'DASH_SECRET_SENTINEL';
  try {
    const started = performance.now(), status = await readDashboardStatus(v.engram);
    assert.ok(performance.now() - started < 300, 'first aggregate response stays within the 300 ms status budget');
    const response = JSON.stringify(status);
    for (const secret of ['DASHBOARD_TITLE_SENTINEL', 'DASHBOARD_BODY_SENTINEL', 'DASH_SECRET_SENTINEL']) assert.equal(response.includes(secret), false, `response disclosed ${secret}`);
    // The owner sees the absolute vault path (and only that path) in the header; nothing else under the root is disclosed.
    assert.equal(status.vaultPath, v.root);
    assert.equal(response.split(v.root).length - 1, 1, 'the vault path appears exactly once, as vaultPath');
    assert.equal(response.includes('unavailable') || response.includes('doctor'), true);
    assert.equal((status.provider as { configured: boolean }).configured, false);
  } finally { delete process.env.DASH_FAKE_SECRET; }
});

test('torn journal degrades dashboard status by section without a server error', async t => {
  const v = await disposableVault(); t.after(v.cleanup);
  await mkdir(path.join(v.root, '.mdb/events'), { recursive: true });
  await writeFile(path.join(v.root, '.mdb/events/commits.jsonl'), '{"torn":');
  const status = await readDashboardStatus(v.engram);
  assert.equal(typeof status.generatedAt, 'string');
  assert.ok(status.doctor);
  assert.ok(status.jobs);
});

test('index errors are reduced to content-free health state', () => {
  const summary = JSON.stringify(summarizeIndex({ backend: 'sqlite', available: false, databases: { workspace: { ok: false, error: '/outside/private/index.sqlite: access denied' } } }));
  assert.equal(summary.includes('/outside/private'), false);
  assert.equal(summary.includes('access denied'), false);
  assert.equal(summary.includes('workspace'), true);
});

test('dashboard status exposes dismissed job counts separately', async t => {
  const v = await disposableVault(); t.after(v.cleanup);
  const engine = new IntelligenceEngine(v.engram.vault);
  const job = await engine.enqueue('wiki', { scope: { type: 'global', area: 'wiki' } });
  assert.equal((await engine.run({ jobId: job.id }))[0]?.status, 'blocked');
  await engine.dismissJob(job.id, 'acknowledged');
  const summary = await readDashboardStatus(v.engram);
  assert.equal((summary.jobs as Record<string, number>).dismissed, 1);
  assert.equal((summary.jobs as Record<string, number>).dead_letter, 0);
});
