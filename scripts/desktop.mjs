import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, delimiter } from 'node:path';
import net from 'node:net';

const root = resolve(import.meta.dirname, '..');
const env = { ...process.env };
const localCargo = resolve(root, '.dev/cargo');
const localRustup = resolve(root, '.dev/rustup');
if (existsSync(localCargo) && existsSync(localRustup)) {
  env.CARGO_HOME = localCargo;
  env.RUSTUP_HOME = localRustup;
  env.PATH = resolve(localCargo, 'bin') + delimiter + env.PATH;
}
env.npm_config_cache = resolve(root, '.dev/npm-cache');
const available = spawnSync('rustc', ['--version'], { env, stdio: 'ignore' });
if (available.status !== 0) {
  console.error('Rust 개발 도구가 필요합니다. README의 데스크톱 실행 안내를 확인해주세요.');
  process.exit(1);
}

const action = process.argv[2] ?? 'dev';
const executable = action === 'test' ? 'cargo' : process.execPath;
const arguments_ = action === 'test'
  ? ['test', '--manifest-path', 'src-tauri/Cargo.toml', ...process.argv.slice(3)]
  : ['node_modules/@tauri-apps/cli/tauri.js', action, ...process.argv.slice(3)];
if (action === 'dev') {
  const serverRunning = await new Promise(resolve => {
    const socket = net.connect(1420, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
  // Reuse the web preview if it is already running in this checkout.
  if (serverRunning) {
    const response=await fetch('http://127.0.0.1:1420/', { signal: AbortSignal.timeout(3_000) });
    if (!(await response.text()).includes('<title>Suechup</title>')) {
      console.error('1420 포트를 다른 앱이 사용 중입니다. 해당 앱을 종료한 뒤 다시 실행해주세요.');process.exit(1);
    }
    arguments_.push('--config', JSON.stringify({ build: { beforeDevCommand: null } }));
  }
}
const child = spawn(executable, arguments_, { cwd: root, env, stdio: 'inherit' });
child.on('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exit(code ?? 1); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
