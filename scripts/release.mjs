import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const download = 'https://github.com/boyekim/suechup/releases/download';
const originalVersion = '0.1.0';
const legacyTargets = ['darwin', 'windows'];
const platforms = {
  darwin: {
    name: 'Mac (Apple Silicon · Intel)', installer: 'Suechup-Mac.dmg',
    update: 'Suechup.app.tar.gz', suffix: '.app.tar.gz', keys: ['darwin-aarch64', 'darwin-x86_64'],
    build: { os: 'macos-latest', target: 'universal-apple-darwin', bundles: 'app' },
  },
  windows: {
    name: 'Windows (x64)', installer: 'Suechup-Windows-setup.exe',
    update: 'Suechup-Windows-setup.exe', suffix: '-setup.exe', keys: ['windows-x86_64'],
    build: { os: 'windows-latest', target: 'x86_64-pc-windows-msvc', bundles: 'nsis' },
  },
  linux: {
    name: 'Linux (x64)', installer: 'Suechup-Linux.AppImage',
    update: 'Suechup-Linux.AppImage', suffix: '.AppImage', keys: ['linux-x86_64'],
    build: { os: 'ubuntu-22.04', target: 'x86_64-unknown-linux-gnu', bundles: 'appimage' },
  },
};

export function selectedPlatforms(env) {
  const flags = { darwin: env.RELEASE_MAC, windows: env.RELEASE_WINDOWS, linux: env.RELEASE_LINUX };
  const selected = Object.keys(flags).filter(os => flags[os] === 'true');
  if (!selected.length) throw Error('업데이트할 운영체제를 하나 이상 선택하세요.');
  return selected;
}

export function validate(version, tags = []) {
  if (!stable.test(version) || version.split('.').some(n => Number(n) > 65535)) {
    throw Error('정식 버전 번호를 입력하세요. 예) 0.1.0');
  }
  const parts = version.split('.').map(Number);
  for (const tag of tags) {
    const previous = tag.replace(/^v/, '');
    if (!stable.test(previous)) continue;
    const diff = previous.split('.').map((n, i) => parts[i] - Number(n)).find(n => n !== 0);
    if (!diff || diff < 0) throw Error(`${tag}보다 높은 새 버전이 필요합니다.`);
  }
}

// Catch mixed signing keys and stale builds. Tauri verifies the signed bytes before installation.
function checkSignature(pubkey, signature, version) {
  const lines = value => Buffer.from(value, 'base64').toString().split(/\r?\n/);
  const keyId = value => Buffer.from(lines(value)[1], 'base64').subarray(2, 10);
  const key = keyId(pubkey);
  if (key.length !== 8 || !key.equals(keyId(signature)) ||
      !lines(signature)[2]?.split('\t').includes('version:' + version)) {
    throw Error(`Unexpected signing key or version: ${version}`);
  }
}

function copy(source, dest) {
  if (!statSync(source).size) throw Error(`Empty package: ${source}`);
  copyFileSync(source, dest);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeManifest(path, manifest) {
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
}

function publishedFeed(previous, os, legacy) {
  const { installer, keys } = platforms[os];
  const filename = `latest-${os}.json`;
  const path = join(previous, filename);
  if (existsSync(path)) return readJson(path);
  if (os === 'linux' && !existsSync(join(previous, installer))) return null;
  // v0.1.0 predates per-OS manifests. Only extract this OS's signed artifacts.
  if (legacy.version === originalVersion && legacyTargets.includes(os)) {
    return { ...legacy, platforms: Object.fromEntries(keys.map(key => [key, legacy.platforms[key]])) };
  }
  throw Error(`Missing published manifest: ${filename}`);
}

function checkFeed(feed, os, pubkey) {
  const { keys, update } = platforms[os];
  validate(feed.version);
  if (Object.keys(feed.platforms).length !== keys.length) throw Error(`Unexpected targets: ${os}`);
  for (const key of keys) {
    const entry = feed.platforms[key];
    if (entry?.url !== `${download}/v${feed.version}/${update}`) throw Error(`Invalid update URL: ${key}`);
    checkSignature(pubkey, entry.signature, feed.version);
  }
}

// v0.1.0 can read only one version. Keep the last joint upgrade available to
// users who missed it. Before that, only advertise the selected OSes.
function legacyManifest(legacy, selected, current, feeds) {
  const targets = legacyTargets.filter(os => selected.includes(os));
  const joint = legacy && legacy.version !== originalVersion &&
    legacyTargets.every(os => platforms[os].keys.every(key => legacy.platforms[key]));
  if (legacy && (!targets.length || (targets.length === 1 && joint))) return legacy;
  const entries = Object.assign({}, ...targets.map(os => feeds[os].platforms));
  return { ...current, platforms: entries };
}

export function assemble({ version, notes, source, dest, pubkey, selected, previous }) {
  validate(version);
  if (!selected.length || selected.some(os => !Object.hasOwn(platforms, os))) {
    throw Error('업데이트할 운영체제를 확인하세요.');
  }
  const files = readdirSync(source, { recursive: true });
  const bundle = (suffix, name) => {
    const matches = files.filter(file => file.endsWith(suffix));
    if (matches.length !== 1) throw Error(`Expected exactly one ${suffix} bundle`);
    const path = join(source, matches[0]);
    copy(path, join(dest, name));
    return path;
  };

  mkdirSync(dest, { recursive: true });
  const legacy = previous && readJson(join(previous, 'latest.json'));
  const current = { version, notes, pub_date: new Date().toISOString() };
  const feeds = {};
  for (const [os, { installer, update, suffix, keys }] of Object.entries(platforms)) {
    let feed;
    if (selected.includes(os)) {
      if (os === 'darwin') bundle('.dmg', installer);
      const path = bundle(suffix, update);
      const signature = readFileSync(path + '.sig', 'utf8').trim();
      const entry = { url: `${download}/v${version}/${update}`, signature };
      feed = { ...current, platforms: Object.fromEntries(keys.map(key => [key, entry])) };
    } else {
      if (!previous) continue;
      feed = publishedFeed(previous, os, legacy);
      if (!feed) continue;
      validate(version, [feed.version]);
      // Preserve the stable /latest/download installer link without rebuilding it.
      copy(join(previous, installer), join(dest, installer));
    }
    checkFeed(feed, os, pubkey);
    feeds[os] = feed;
    writeManifest(join(dest, `latest-${os}.json`), feed);
  }

  writeManifest(join(dest, 'latest.json'), legacyManifest(legacy, selected, current, feeds));
  return feeds;
}

function releaseNotes(selected, feeds, notes) {
  const installers = Object.entries(feeds).map(([os, { version }]) => {
    const { name, installer } = platforms[os];
    return `- [${name} v${version}](${download}/v${version}/${installer})`;
  });
  return [
    '## 설치하기', ...installers,
    '', 'Mac은 DMG에서 쑤첩을 응용 프로그램으로 옮기고 Windows는 설치 파일을 실행해 주세요.',
    ...(feeds.linux ? ['Linux는 AppImage에 실행 권한을 부여한 뒤 실행해 주세요.'] : []),
    '', '이미 쑤첩을 쓰고 있다면 메뉴에서 **업데이트 확인…**을 선택하세요.',
    '', '## 변경 사항', `이번 업데이트 대상은 ${selected.map(os => platforms[os].name).join(', ')}입니다.`,
    '', notes, '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { VERSION: version, NOTES: notes } = process.env;
  validate(version);
  switch (process.argv[2]) {
    case 'validate': {
      validate(version, readFileSync('versions.txt', 'utf8').split(/\s+/));
      const include = selectedPlatforms(process.env).map(os => platforms[os].build);
      appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify({ include })}\n`);
      break;
    }
    case 'config':
      writeFileSync('release.config.json', JSON.stringify({
        version,
        bundle: { createUpdaterArtifacts: true, macOS: { signingIdentity: '-' } },
      }));
      break;
    case 'assemble': {
      const config = readJson('src-tauri/tauri.conf.json');
      const selected = selectedPlatforms(process.env);
      const feeds = assemble({
        version, notes, selected, pubkey: config.plugins.updater.pubkey,
        source: 'bundles', dest: 'release', previous: 'previous',
      });
      writeFileSync('release-notes.md', releaseNotes(selected, feeds, notes));
      break;
    }
    default: throw Error('Expected validate, config or assemble');
  }
}
