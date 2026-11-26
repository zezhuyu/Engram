import test from 'node:test';
import assert from 'node:assert/strict';
import { disposableVault } from './helpers/disposable-vault.js';
import { IntelligenceEngine } from '../packages/intelligence/index.js';
import { execute, isReadOnlyCommand } from '../packages/cli/index.js';
import type { ModelProvider } from '../packages/core/types.js';

const scope = { type: 'global', area: 'wiki' } as const;
async function failedWiki(t: Parameters<typeof disposableVault>[0]) {
  const { root, vault } = await disposableVault(t);
  await vault.setConfig(config => { config.model.provider = null; });
  const source = await vault.put({ scope, kind: 'source', title: 'Source', body: 'A durable source fact.' });
  const provider: ModelProvider = { id: 'bad', locality: 'local', async generate() { return { kind: 'not-a-wiki-page', title: 'bad', body: 'bad', evidence: [] }; } };
  const engine = new IntelligenceEngine(vault, provider);
  const original = await engine.enqueue('wiki', { scope, objectIds: [source.id] });
  const [failed] = await engine.run({ jobId: original.id });
  assert.equal(failed?.status, 'dead_letter');
  return { root, vault, source, engine, original, failed: failed! };
}

test('retry requeues a dead letter without changing its stored request and resolves CLI prefixes', async t => {
  const f = await failedWiki(t);
  const input = structuredClone(f.failed.input);
  const result = await execute(['jobs', 'retry', f.failed.id.slice(0, 6), '--root', f.root]) as { id: string; status: string; requeued: boolean };
  assert.deepEqual(result, { id: f.failed.id, status: 'pending', requeued: true });
  const queued = (await f.engine.jobs()).find(job => job.id === f.failed.id)!;
  assert.equal(queued.status, 'pending'); assert.deepEqual(queued.input, input); assert.equal(queued.attempts, 0);
});

test('retry refuses unknown and completed jobs and rejects short or ambiguous prefixes', async t => {
  const f = await failedWiki(t);
  assert.equal(isReadOnlyCommand('jobs', 'status'), true);
  await assert.rejects(execute(['jobs', 'retry', 'missing-job', '--root', f.root]), /No job matches/);
  await assert.rejects(execute(['jobs', 'retry', f.failed.id, '--run', '--root', f.root]), /configured model provider/);
  assert.equal((await f.engine.jobs()).find(job => job.id === f.failed.id)?.status, 'dead_letter', '--run without a provider does not requeue the job');
  await assert.rejects(execute(['jobs', 'retry', f.failed.id, '--server', 'https://example.invalid']), /owner-CLI only/);
  await assert.rejects(execute(['jobs', 'retry', 'abc', '--root', f.root]), /at least 6/);
  const mutate = (f.engine as unknown as { mutate<T>(fn: (state: { jobs: Array<Record<string, unknown>> }) => T): Promise<T> }).mutate.bind(f.engine);
  await mutate(state => { state.jobs.push({ ...structuredClone(state.jobs[0]!), id: `${f.failed.id.slice(0, 6)}-duplicate` }); });
  await assert.rejects(execute(['jobs', 'retry', f.failed.id.slice(0, 6), '--root', f.root]), /ambiguous/);
  const done = await f.engine.enqueue('index', { scope });
  assert.equal((await f.engine.run({ jobId: done.id }))[0]?.status, 'complete');
  await assert.rejects(execute(['jobs', 'retry', done.id, '--root', f.root]), /already complete/);
});

test('retry --run executes just the selected job with a provider and records its outcome', async t => {
  const f = await failedWiki(t);
  const repaired = new IntelligenceEngine(f.vault, { id: 'good', locality: 'local', async generate() {
    return { kind: 'wiki_page', title: 'Supported page', body: 'A durable source fact.', evidence: [{ uri: f.source.uri, revisionId: f.source.revisionId, span: 'A durable source fact.' }] };
  } });
  assert.equal(await repaired.retryNow(f.failed.id), true);
  const [result] = await repaired.run({ job: 'wiki', jobId: f.failed.id });
  assert.equal(result?.status, 'complete'); assert.equal(result?.kind, 'wiki');
  assert.equal((await repaired.proposals()).filter(item => item.input.metadata?.jobId === f.failed.id).length, 1);
  assert.equal(isReadOnlyCommand('jobs', 'retry'), false);
  assert.equal(isReadOnlyCommand('jobs', 'retry', undefined, { run: true }), false);
});

test('dismiss is owner-only, idempotent, preserves error, and cannot be auto-retried or re-enqueued', async t => {
  const f = await failedWiki(t); const originalError = f.failed.error;
  const note = 'Reviewed and acknowledged';
  const first = await execute(['jobs', 'dismiss', f.failed.id.slice(0, 6), '--note', note, '--root', f.root]) as typeof f.failed;
  const second = (await f.engine.dismissJob(f.failed.id, 'Changed note'))!;
  assert.equal(first.status, 'dismissed'); assert.equal(second.status, 'dismissed');
  assert.equal(second.dismissalNote, note); assert.equal(second.dismissedBy, f.vault.actor.actorId);
  assert.ok(second.dismissedAt); assert.equal(second.error, originalError);
  assert.equal(await f.engine.retryNow(f.failed.id), false);
  assert.equal((await f.engine.enqueue('wiki', f.failed.input)).id, f.failed.id, 'identical request remains acknowledged rather than resurrecting a new job');
  assert.deepEqual(await f.engine.run({ jobId: f.failed.id }), []);
  const outsider = new IntelligenceEngine(new (await import('../packages/core/vault.js')).Vault(f.root, { actorId: 'reader', permissions: [] }));
  await assert.rejects(outsider.dismissJob(f.failed.id), /owner/);
  assert.equal(isReadOnlyCommand('jobs', 'dismiss'), false);
});

test('blocked jobs may be dismissed and then stay terminal despite provider-backed enqueue logic', async t => {
  const { vault } = await disposableVault(t); const noProvider = new IntelligenceEngine(vault);
  const job = await noProvider.enqueue('wiki', { scope });
  assert.equal((await noProvider.run({ jobId: job.id }))[0]?.status, 'blocked');
  await noProvider.dismissJob(job.id);
  const withProvider = new IntelligenceEngine(vault, { id: 'unused', locality: 'local', async generate() { throw new Error('must not run'); } });
  assert.equal((await withProvider.enqueue('wiki', { scope })).status, 'dismissed');
  assert.deepEqual(await withProvider.run({ jobId: job.id }), []);
});

test('retry --run refuses a job bound to a sealed cycle snapshot and leaves it untouched', async t => {
  const f = await failedWiki(t);
  const mutate = (f.engine as unknown as { mutate<T>(fn: (state: { jobs: Array<{ id: string; input: Record<string, unknown> }> }) => T): Promise<T> }).mutate.bind(f.engine);
  await mutate(state => { state.jobs.find(job => job.id === f.failed.id)!.input.snapshot = { cycleId: '2026-11-24@America/New_York', watermark: 1 }; });
  const before = (await f.engine.jobs()).find(job => job.id === f.failed.id)!;
  await assert.rejects(execute(['jobs', 'retry', f.failed.id, '--run', '--root', f.root]), /sealed cycle snapshot/);
  const after = (await f.engine.jobs()).find(job => job.id === f.failed.id)!;
  assert.equal(after.status, 'dead_letter'); assert.equal(after.error, before.error);
  const queued = await execute(['jobs', 'retry', f.failed.id, '--root', f.root]) as { requeued: boolean };
  assert.equal(queued.requeued, true);
});
