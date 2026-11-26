import test from 'node:test';
import assert from 'node:assert/strict';
import { disposableVault } from '../helpers/disposable-vault.js';
import { buildPack } from './pack.js';
import { dreamer } from './helpers.js';
import { IntelligenceEngine } from '../../packages/intelligence/index.js';

test('Dream repair telemetry matches repair calls and terminal malformed failures persist their trace', async t => {
  const { vault } = await disposableVault(t, { prefix: 'engram-dream-telemetry-malformed-' });
  await vault.setConfig(config => { config.dream.enabled = true; config.dream.modes = ['micro', 'deep', 'strategic']; });
  const pack = await buildPack(vault);
  const model = dreamer({ override: () => ({ kind: 'invalid-output', title: 'bad', body: 'bad', evidence: [] }) });
  const engine = new IntelligenceEngine(vault, model);
  const job = await engine.enqueue('dream', { mode: 'deep', objectIds: [pack.ids.pyApi!, pack.ids.jsDash!] });
  const [result] = await engine.run({ jobId: job.id });
  assert.equal(result?.status, 'dead_letter', result?.error);
  assert.equal(result?.telemetry?.terminal, 'malformed'); assert.equal(result?.telemetry?.outcome, 'malformed');
  assert.ok((result?.telemetry?.malformed ?? 0) > 0);
  assert.equal(result?.telemetry?.repairs, result?.telemetry?.calls?.repair);
  const skipped = (result?.trace as { skipped: Array<{ reason: string; detail?: string }> }).skipped;
  assert.ok(skipped.some(item => item.reason === 'invalid_output'));
  assert.ok(skipped.every(item => item.detail === undefined || item.detail.length <= 200));
});

test('Dream explicit abstention has zero malformed and repair counts and stays a valid terminal outcome', async t => {
  const { vault } = await disposableVault(t, { prefix: 'engram-dream-telemetry-abstain-' });
  await vault.setConfig(config => { config.dream.enabled = true; config.dream.modes = ['micro', 'deep', 'strategic']; });
  const pack = await buildPack(vault);
  const model = dreamer({ override: () => ({ kind: 'no_insight', title: 'No supported discovery', body: 'The supplied evidence does not support a defensible connection.', evidence: [] }) });
  const engine = new IntelligenceEngine(vault, model);
  const job = await engine.enqueue('dream', { mode: 'deep', objectIds: [pack.ids.pyApi!, pack.ids.jsDash!] });
  const [result] = await engine.run({ jobId: job.id });
  assert.equal(result?.status, 'complete', result?.error); assert.equal(result?.telemetry?.outcome, 'abstained'); assert.equal(result?.telemetry?.terminal, 'abstained');
  assert.equal(result?.telemetry?.malformed, 0); assert.equal(result?.telemetry?.repairs, 0); assert.equal(result?.telemetry?.calls?.repair, 0);
  assert.ok((result?.trace as { skipped: Array<{ reason: string }> }).skipped.some(item => item.reason === 'model_abstained'));
});
