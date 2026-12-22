import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const repo = 'zezhuyu/Engram';
const here = dirname(fileURLToPath(import.meta.url));
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));

async function github(path) {
  const response = await fetch('https://api.github.com/repos/' + repo + path, {
    redirect: 'error', signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status);
  return response.json();
}

export async function findUpdate(current, api = github) {
  const { role, arch, builtAt, sha, tag } = current;
  if (!['server', 'client'].includes(role) || !Number.isFinite(Date.parse(builtAt))) throw new Error('Invalid installed build');
  const installedPreview = /^build-(\d+)-(\d+)$/.exec(tag);
  const releases = await api('/releases?per_page=100');
  for (const release of releases.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))) {
    const { tag_name: next, target_commitish: commit, published_at: date } = release;
    if (release.draft || !(Date.parse(date) > Date.parse(builtAt)) || tag === next ||
        sha === commit || !/^[a-f0-9]{40}$/.test(commit)) continue;
    const preview = /^build-(\d+)-(\d+)$/.exec(next);
    if (preview) {
      if (tag?.startsWith('v') || !release.body?.startsWith('Installer preview for main at ' + commit + '.')) continue;
      // A delayed or retried older workflow can publish after a newer build.
      if (installedPreview && BigInt(preview[1]) <= BigInt(installedPreview[1])) continue;
    } else if (!/^v\d+\.\d+\.\d+$/.test(next)) continue;
    if (tag?.startsWith('v') && next.localeCompare(tag, 'en', { numeric: true }) <= 0) continue;
    const name = 'engram-' + role + '-darwin-' + arch + '-' + commit.slice(0, 12) + '.dmg';
    const asset = release.assets.find(item => item.name === name);
    if (!asset) continue;
    const url = 'https://github.com/' + repo + '/releases/download/' + next + '/' + name;
    if (asset.browser_download_url !== url || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 1024 ** 3) throw new Error('Invalid GitHub installer metadata');
    if (preview) {
      const run = await api('/actions/runs/' + preview[1]);
      if (run.head_branch !== 'main' || run.head_sha !== commit || run.event !== 'push' ||
          run.path !== '.github/workflows/ci.yml' || run.conclusion !== 'success') continue;
    }
    return { tag: next, sha: commit, role, arch, url, digest: asset.digest, size: asset.size };
  }
  return null;
}

export async function download(update, file, request = fetch) {
  const signal = AbortSignal.timeout(300000);
  let response = await request(update.url, { redirect: 'manual', signal });
  if (response.status === 302) {
    const target = new URL(response.headers.get('location'));
    if (target.origin !== 'https://release-assets.githubusercontent.com') throw new Error('Unexpected download host');
    response = await request(target, { redirect: 'error', signal });
  }
  if (!response.ok) throw new Error('Download failed with HTTP ' + response.status);
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(response.body, async function* (source) {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > update.size) throw new Error('Installer too large');
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(file, { flags: 'wx' }));
  if (size !== update.size || 'sha256:' + hash.digest('hex') !== update.digest) throw new Error('Installer checksum mismatch');
}

function run(command, ...args) {
  return execFileSync('/usr/bin/' + command, args, { encoding: 'utf8', timeout: 120000, stdio: 'pipe' }).trim();
}

export async function stage(update, parent, request = fetch) {
  const work = await mkdtemp(join(tmpdir(), 'engram-download-'));
  const image = join(work, 'update.dmg');
  const mount = join(work, 'disk');
  let staging;
  let mounted = false;
  try {
    await download(update, image, request);
    await mkdir(mount);
    run('hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', mount, image);
    mounted = true;
    const name = update.role === 'client' ? 'Engram Client.app' : 'Engram Server.app';
    const source = join(await realpath(mount), name);
    if (await realpath(source) !== source) throw new Error('Unexpected app path');
    staging = await mkdtemp(join(parent, '.engram-update-'));
    const app = join(staging, name);
    run('ditto', source, app);
    run('codesign', '--verify', '--deep', '--strict', app);
    const plist = join(app, 'Contents/Info.plist');
    if (run('plutil', '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist) !== 'org.engram.' + update.role ||
        run('plutil', '-extract', 'EngramRole', 'raw', '-o', '-', plist) !== update.role) throw new Error('Wrong application');
    const build = await readJSON(join(app, 'Contents/Resources/update.json'));
    if (['tag', 'sha', 'role', 'arch'].some(key => build[key] !== update[key])) throw new Error('Wrong installer build');
    return app;
  } catch (error) {
    if (staging) await rm(staging, { recursive: true, force: true });
    throw error;
  } finally {
    if (mounted) run('hdiutil', 'detach', mount);
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const current = await readJSON(join(here, 'update.json'));
    const update = await findUpdate(current);
    if (process.argv[2] === 'check') console.log(update ? update.tag + ' ' + update.digest : '');
    else if (process.argv[2] === 'stage' && update && process.argv[3] === update.tag + ' ' + update.digest) {
      console.log(await stage(update, resolve(here, '../../..')));
    } else throw new Error('Release changed. Please check for updates again.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
