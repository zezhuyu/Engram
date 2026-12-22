#!/usr/bin/env node
// Build native client/server menu bar apps around the existing standalone runtime.
import { cp, mkdir, readFile, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function run(executable, args) {
  const result = spawnSync(executable, args, { stdio: 'inherit', cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${executable} exited with status ${result.status}`);
}
/** Server worker body: the MCP gateway plus, unless ENGRAM_DASHBOARD=off, the owner dashboard on loopback.
 *  The dashboard prints a one-time setup token, so its output goes to a private file, never the shared log. */
function serverLauncherBody() {
  return [
    'export MDB_MCP_TRANSPORT=http',
    'export MDB_MCP_TOOLSET="${MDB_MCP_TOOLSET:-remote-web}"',
    'export MDB_MCP_HTTP_HOST="${MDB_MCP_HTTP_HOST:-127.0.0.1}"',
    'NODE="$BACKEND/runtime/bin/node"',
    'case "${ENGRAM_DASHBOARD:-on}" in off|0|false|no) exec "$NODE" "$BACKEND/app/bin/mdb-mcp.js" ;; esac',
    'DASHBOARD_NOTE="${ENGRAM_DASHBOARD_NOTE:-$HOME/.config/engram/dashboard.txt}"',
    // A dashboard left behind by an earlier worker (parent 1) keeps the port and serves stale state; only that exact case is cleared.
    'DASH_PORT="${ENGRAM_DASHBOARD_PORT:-4871}"',
    'STALE="$(/usr/sbin/lsof -nP -iTCP:"$DASH_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"',
    'if [ -n "$STALE" ] && [ "$(/bin/ps -o ppid= -p "$STALE" 2>/dev/null | tr -d \' \')" = "1" ]; then case "$(/bin/ps -o command= -p "$STALE" 2>/dev/null)" in *"mdb.js dashboard"*) kill "$STALE" 2>/dev/null || true; sleep 1 ;; esac; fi',
    // The Dream worker runs and stops with this worker. Only an installed login agent is touched, so a test or manual run with another HOME never reaches launchd.
    'LCTL="${ENGRAM_LAUNCHCTL:-/bin/launchctl}"',
    'HELPER=dev.engram.intelligence-worker',
    'HELPER_PLIST="$HOME/Library/LaunchAgents/$HELPER.plist"',
    'HELPER_DOMAIN="gui/$(/usr/bin/id -u)"',
    'helper_enabled() { [ "${ENGRAM_MANAGE_HELPERS:-on}" = on ] && [ -f "$HELPER_PLIST" ]; }',
    'helper_up() { if helper_enabled; then "$LCTL" print "$HELPER_DOMAIN/$HELPER" >/dev/null 2>&1 || "$LCTL" bootstrap "$HELPER_DOMAIN" "$HELPER_PLIST" >/dev/null 2>&1 || true; fi; }',
    'helper_down() { if helper_enabled; then "$LCTL" bootout "$HELPER_DOMAIN/$HELPER" >/dev/null 2>&1 || true; fi; }',
    '( umask 077; while :; do mkdir -p "$(dirname "$DASHBOARD_NOTE")"; : > "$DASHBOARD_NOTE"; chmod 600 "$DASHBOARD_NOTE"; "$NODE" "$BACKEND/app/bin/mdb.js" dashboard --host "${ENGRAM_DASHBOARD_HOST:-127.0.0.1}" --port "${ENGRAM_DASHBOARD_PORT:-4871}" > "$DASHBOARD_NOTE" 2>&1; sleep 10; done ) &',
    'DASH=$!',
    'MCP=""',
    // set -e is active: every step must tolerate an already-exited process or the dashboard loop is left running.
    'cleanup() { pkill -P "$DASH" 2>/dev/null || true; kill "$DASH" 2>/dev/null || true; if [ -n "$MCP" ]; then kill "$MCP" 2>/dev/null || true; fi; helper_down; }',
    "trap 'cleanup; exit 0' TERM INT",
    'trap cleanup EXIT',
    '"$NODE" "$BACKEND/app/bin/mdb-mcp.js" &',
    'MCP=$!',
    'helper_up',
    'wait "$MCP"',
    ''
  ].join('\n');
}
export function workerLauncher(role, os = 'darwin') {
  if (!['client', 'server'].includes(role)) throw new Error('Unknown app role');
  if (!['darwin', 'linux'].includes(os)) throw new Error('Unknown worker platform');
  const backend = os === 'linux' ? '$HERE/backend' : '$HERE/../Resources/backend';
  const stat = os === 'linux' ? '/usr/bin/stat -c %a' : '/usr/bin/stat -f %Lp';
  const common = `#!/bin/sh\nset -eu\nHERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nBACKEND="${backend}"\nCONFIG="$HOME/.config/engram/${role}.env"\nload_env() {\n  if [ -f "$1" ]; then\n    mode="$(${stat} "$1")"\n    case "$mode" in 600|400) ;; *) echo "Configuration must have mode 600 or 400" >&2; exit 1 ;; esac\n    set -a; . "$1"; set +a\n  fi\n}\nload_env "$HOME/.config/engram/engram.env"\nload_env "$CONFIG"\n`;
  if (role === 'server') return common + serverLauncherBody();
  return common + `: "\${ENGRAM_MCP_URL:?Set ENGRAM_MCP_URL in client.env}"\n: "\${ENGRAM_MCP_TOKEN:?Set ENGRAM_MCP_TOKEN in client.env}"\nset -- outbox watch --url "$ENGRAM_MCP_URL" --token-env ENGRAM_MCP_TOKEN\nif [ -n "\${ENGRAM_WORKSPACE:-}" ]; then set -- "$@" --workspace "$ENGRAM_WORKSPACE"; fi\nif [ -n "\${ENGRAM_PROJECT_DIR:-}" ]; then set -- "$@" --project-dir "$ENGRAM_PROJECT_DIR"; fi\nif [ -n "\${ENGRAM_OUTBOX:-}" ]; then set -- "$@" --outbox "$ENGRAM_OUTBOX"; fi\nNODE="$BACKEND/runtime/bin/node"\ncase "\${ENGRAM_DASHBOARD:-on}" in off|0|false|no) exec "$NODE" "$BACKEND/app/bin/mdb.js" "$@" ;; esac\nDASHBOARD_NOTE="\${ENGRAM_DASHBOARD_NOTE:-$HOME/.config/engram/client-dashboard.txt}"\nDASHBOARD_LOG="\${ENGRAM_CLIENT_DASHBOARD_LOG:-$HOME/Library/Logs/Engram/client-dashboard.log}"\n( umask 077; while :; do mkdir -p "$(dirname "$DASHBOARD_NOTE")" "$(dirname "$DASHBOARD_LOG")"; : > "$DASHBOARD_NOTE"; chmod 600 "$DASHBOARD_NOTE"; MDB_DASHBOARD_TOKEN_NOTE="$DASHBOARD_NOTE" "$NODE" "$BACKEND/app/bin/mdb.js" dashboard --client --host 127.0.0.1 --port "\${ENGRAM_CLIENT_DASHBOARD_PORT:-4872}" > "$DASHBOARD_NOTE" 2>> "$DASHBOARD_LOG"; sleep 10; done ) &\nDASH=$!\nOUTBOX=""\ncleanup() { pkill -P "$DASH" 2>/dev/null || true; kill "$DASH" 2>/dev/null || true; if [ -n "$OUTBOX" ]; then kill "$OUTBOX" 2>/dev/null || true; fi; }\ntrap 'cleanup; exit 0' TERM INT\ntrap cleanup EXIT\n"$NODE" "$BACKEND/app/bin/mdb.js" "$@" &\nOUTBOX=$!\nSTATUS=0\nwait "$OUTBOX" || STATUS=$?\nexit "$STATUS"\n`;
}
export async function packageMacApps(destination, backend) {
  if (platform() !== 'darwin') throw new Error('Build macOS apps on macOS');
  const output = resolve(destination);
  const bundle = resolve(backend);
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const temporary = await mkdtemp(join(tmpdir(), 'engram-macos-'));
  try {
    const iconset = join(temporary, 'Engram.iconset');
    await mkdir(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const pixels = size * scale;
        const file = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
        run('sips', ['--resampleHeightWidthMax', String(pixels), join(root, 'macos/assets/icon-white.png'), '--out', file]);
        run('sips', ['--padToHeightWidth', String(pixels), String(pixels), '--padColor', '000000', file]);
      }
    }
    const icns = join(temporary, 'Engram.icns');
    run('iconutil', ['-c', 'icns', iconset, '-o', icns]);
    const executable = join(temporary, 'Engram');
    const target = `${arch() === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx13.0`;
    run('xcrun', ['swiftc', '-O', '-target', target, join(root, 'macos/EngramApp.swift'), '-o', executable, '-framework', 'AppKit']);
    for (const role of ['client', 'server']) {
      const name = `Engram ${role === 'client' ? 'Client' : 'Server'}`;
      const app = join(output, `${name}.app`);
      const contents = join(app, 'Contents');
      await rm(app, { recursive: true, force: true });
      await mkdir(join(contents, 'MacOS'), { recursive: true });
      await mkdir(join(contents, 'Resources'), { recursive: true });
      await cp(executable, join(contents, 'MacOS/Engram'));
      await cp(icns, join(contents, 'Resources/Engram.icns'));
      const menuIcon = join(temporary, 'menu_bar@2x.png');
      run('sips', ['-z', '40', '40', join(root, 'macos/assets/menu_bar.png'), '--out', menuIcon]);
      await cp(menuIcon, join(contents, 'Resources/menu_bar.png'));
      const env = process.env;
      const tag = env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME :
        env.GITHUB_RUN_ID ? 'build-' + env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT : 'local';
      await cp(join(root, 'macos/update.mjs'), join(contents, 'Resources/update.mjs'));
      await writeFile(join(contents, 'Resources/update.json'), JSON.stringify({
        role, arch: arch(), tag, sha: env.GITHUB_SHA, builtAt: new Date().toISOString()
      }));
      await cp(join(root, 'LICENSE'), join(contents, 'Resources/LICENSE'));
      await cp(bundle, join(contents, 'Resources/backend'), { recursive: true, verbatimSymlinks: true });
      // Seal the shell launcher as a resource; strict code signing expects
      // executables under MacOS to contain signed Mach-O code. Keep the old
      // path as an in-bundle symlink for installed launchd definitions.
      await writeFile(join(contents, 'Resources/engram-worker'), workerLauncher(role), { mode: 0o755 });
      await symlink('../Resources/engram-worker', join(contents, 'MacOS/engram-worker'));
      const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.engram.${role}</string><key>CFBundleName</key><string>${name}</string><key>CFBundleExecutable</key><string>Engram</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>${metadata.version}</string><key>CFBundleShortVersionString</key><string>${metadata.version}</string><key>CFBundleIconFile</key><string>Engram.icns</string><key>LSUIElement</key><true/><key>NSHighResolutionCapable</key><true/><key>LSMinimumSystemVersion</key><string>13.0</string><key>EngramRole</key><string>${role}</string></dict></plist>\n`;
      await writeFile(join(contents, 'Info.plist'), plist);
      run('plutil', ['-lint', join(contents, 'Info.plist')]);
      run('codesign', ['--force', '--deep', '--sign', '-', app]);
    }
    await cp(join(root, 'scripts/install-macos-boot.mjs'), join(output, 'install-macos-boot.mjs'));
    await cp(join(root, 'macos/README.md'), join(output, 'README.md'));
    console.log(`Created client and server macOS apps in ${output}`);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = process.argv[2] ?? 'dist-macos';
  let backend = process.argv[3];
  if (!backend) {
    run(process.execPath, [join(root, 'scripts/standalone.mjs'), 'package', 'darwin', arch()]);
    backend = join(root, 'dist-standalone', `engram-darwin-${arch()}`);
  }
  await packageMacApps(destination, backend);
}
