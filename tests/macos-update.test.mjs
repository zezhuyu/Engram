import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { download, findUpdate } from '../macos/update.mjs';

const sha = 'a'.repeat(40);
const current = { role: 'server', arch: 'arm64', builtAt: '2026-01-01', tag: 'local' };
const digest = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const run = { head_sha: sha, event: 'push', head_branch: 'main', conclusion: 'success', path: '.github/workflows/ci.yml' };
function release(tag = 'build-42-1', role = 'server') {
  const name = 'engram-' + role + '-darwin-arm64-' + sha.slice(0, 12) + '.dmg';
  return {
    tag_name: tag, target_commitish: sha, published_at: '2026-02-01',
    body: 'Installer preview for main at ' + sha + '.',
    assets: [{ name, size: 3, digest, browser_download_url: 'https://github.com/zezhuyu/Engram/releases/download/' + tag + '/' + name }]
  };
}
const api = (item, workflow = run) => async path => path.startsWith('/releases?') ? [item] : workflow;

test('only eligible newer releases are offered to the matching app', async () => {
  for (const role of ['client', 'server']) {
    assert.equal((await findUpdate({ ...current, role }, api(release(undefined, role)))).tag, 'build-42-1');
  }
  for (const change of [{ sha }, { tag: 'build-42-1' }, { builtAt: '2026-02-01' }, { role: 'client' }, { arch: 'x64' }]) {
    assert.equal(await findUpdate({ ...current, ...change }, api(release())), null);
  }
  for (const change of [{ draft: true }, { body: 'Installer preview for feature' }, { tag_name: '../other' }]) {
    assert.equal(await findUpdate(current, api({ ...release(), ...change })), null);
  }
});

test('previews require the matching main workflow to succeed', async () => {
  for (const change of [{ conclusion: 'failure' }, { head_sha: 'b'.repeat(40) }, { event: 'pull_request' }, { head_branch: 'dev' }]) {
    assert.equal(await findUpdate(current, api(release(), { ...run, ...change })), null);
  }
});

test('a delayed older preview cannot downgrade an installed newer build', async () => {
  const installed = { ...current, tag: 'build-43-1' };
  assert.equal(await findUpdate(installed, api(release('build-42-2'))), null);
  assert.equal((await findUpdate(installed, api(release('build-44-1')))).tag, 'build-44-1');
});

test('versioned installations avoid previews and version downgrades', async () => {
  const versioned = { ...current, tag: 'v1.9.0' };
  assert.equal(await findUpdate(versioned, api(release())), null);
  assert.equal(await findUpdate(versioned, api(release('v1.8.0'))), null);
  assert.equal((await findUpdate(versioned, api(release('v1.10.0')))).tag, 'v1.10.0');
});

test('reject missing digests and off-site downloads', async () => {
  for (const change of [{ digest: null }, { browser_download_url: 'https://example.org/fake' }]) {
    const item = release();
    Object.assign(item.assets[0], change);
    await assert.rejects(findUpdate(current, api(item)), /metadata/);
  }
});

test('verify streamed bytes before mounting and reject unexpected redirects', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'engram-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const update = await findUpdate(current, api(release()));
  await download(update, join(dir, 'good'), async () => new Response('abc'));
  assert.equal(await readFile(join(dir, 'good'), 'utf8'), 'abc');
  for (const body of ['bad', 'abcd', 'ab']) {
    await assert.rejects(download(update, join(dir, body), async () => new Response(body)), /checksum|too large/);
  }
  await assert.rejects(download(update, join(dir, 'redirect'), async () => Response.redirect('https://example.org')), /host/);
});
