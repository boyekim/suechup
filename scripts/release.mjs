import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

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

export function assemble(version, notes, source, dest, pubkey) {
  validate(version);
  const files = readdirSync(source, { recursive: true });
  mkdirSync(dest, { recursive: true });
  const copy = (suffix, name) => {
    const matches = files.filter(file => file.endsWith(suffix));
    if (matches.length !== 1) throw Error(`Expected exactly one ${suffix} bundle`);
    const path = join(source, matches[0]);
    if (!statSync(path).size) throw Error(`Empty package: ${path}`);
    copyFileSync(path, join(dest, name));
    return path;
  };
  const signed = (suffix, name) => {
    const path = copy(suffix, name);
    const signature = readFileSync(path + '.sig', 'utf8').trim();
    // Catch mixed signing keys and stale builds before the draft is created.
    // The Tauri client verifies the signature over the actual bytes before installation.
    const lines = value => Buffer.from(value, 'base64').toString().split(/\r?\n/);
    const keyId = value => Buffer.from(lines(value)[1], 'base64').subarray(2, 10);
    const key = keyId(pubkey);
    if (key.length !== 8 || !key.equals(keyId(signature)) ||
        !lines(signature)[2]?.split('\t').includes('version:' + version)) {
      throw Error(`Unexpected signing key or version: ${path}`);
    }
    return { url: `https://github.com/boyekim/suechup/releases/download/v${version}/${name}`, signature };
  };
  copy('.dmg', 'Suechup-Mac.dmg');
  const mac = signed('.app.tar.gz', 'Suechup.app.tar.gz');
  const windows = signed('-setup.exe', 'Suechup-Windows-setup.exe');
  const manifest = {
    version, notes, pub_date: new Date().toISOString(),
    platforms: { 'darwin-aarch64': mac, 'darwin-x86_64': mac, 'windows-x86_64': windows },
  };
  writeFileSync(join(dest, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { VERSION: version, NOTES: notes } = process.env;
  validate(version);
  switch (process.argv[2]) {
    case 'validate':
      validate(version, readFileSync('versions.txt', 'utf8').split(/\s+/));
      break;
    case 'config':
      writeFileSync('release.config.json', JSON.stringify({
        version,
        bundle: { createUpdaterArtifacts: true, macOS: { signingIdentity: '-' } },
      }));
      break;
    case 'assemble': {
      const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
      assemble(version, notes, 'bundles', 'release', config.plugins.updater.pubkey);
      writeFileSync('release-notes.md', [
        '## 설치하기',
        '- Mac (Apple Silicon · Intel) — `Suechup-Mac.dmg`를 열고 쑤첩을 응용 프로그램으로 옮겨 주세요.',
        '- Windows (x64) — `Suechup-Windows-setup.exe`를 실행해 주세요.',
        '', '이미 쑤첩을 쓰고 있다면 메뉴에서 **업데이트 확인…**을 선택하세요.',
        '', '## 변경 사항', notes, '',
      ].join('\n'));
      break;
    }
    default: throw Error('Expected validate, config or assemble');
  }
}
