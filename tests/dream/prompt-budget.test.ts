import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, generationMessages, promptOverheadTokens } from '../../packages/models/prompts.js';
import { fitBudget } from '../../packages/intelligence/index.js';
import type { Document } from '../../packages/core/types.js';

const doc = (n: number, size: number): Document => ({ id: `obj_${n}`, revisionId: `rev_${n}`, uri: `mdb://workspaces/personal/objects/obj_${n}`, kind: 'note', title: `Note ${n}`, body: 'word '.repeat(size), metadata: {}, scope: { type: 'workspace', workspaceId: 'personal' }, status: 'active', tags: [], relations: [], provenance: { evidence: [] }, createdAt: '', updatedAt: '', createdBy: 'x' } as unknown as Document);

test('documents fitted to the budget never push the real generate() prompt over the model input limit', () => {
  for (const job of ['profile', 'dream', 'wiki'] as const) for (const max of [4_000, 12_000, 150_000]) {
    const request = { job, goals: 'g '.repeat(400), instruction: 'MODE:deep\nReturn exactly one JSON object. '.repeat(30) };
    const fitted = fitBudget(Array.from({ length: 40 }, (_, i) => doc(i, 3_000)), Math.max(0, max - promptOverheadTokens(request)));
    const prompt = generationMessages({ ...request, documents: fitted }).map(m => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n') + '\n\nRespond now with the single JSON object only.';
    assert.ok(estimateTokens(prompt) <= max, `${job} at ${max}: ${estimateTokens(prompt)} tokens`);
  }
});
