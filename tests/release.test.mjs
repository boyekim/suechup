import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, selectedPlatforms, validate } from '../scripts/release.mjs';

const base64 = text => Buffer.from(text).toString('base64');
const pubkey = base64('public\n' + base64('Ed12345678pub'));
const signature = (version, key = '12345678') =>
  base64('signature\n' + base64('ED' + key + 'sig') + '\ntrusted comment: timestamp:1\tversion:' + version + '\nglobal');
const desktop = ['darwin', 'windows'];
const root = 'https://github.com/boyekim/suechup/releases/download';
const read = (dir, name) => readFileSync(join(dir, name), 'utf8');
const manifest = (dir, os) => JSON.parse(read(dir, os ? `latest-${os}.json` : 'latest.json'));
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'suechup-release-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function draft(version, selected, previous, editBundles) {
  const source = join(dir, version + '-bundles');
  const dest = join(dir, version);
  mkdirSync(source);
  const names = { darwin: 'app.app.tar.gz', windows: 'app-setup.exe', linux: 'app.AppImage' };
  for (const os of selected) {
    writeFileSync(join(source, names[os]), version);
    writeFileSync(join(source, names[os] + '.sig'), signature(version));
  }
  if (selected.includes('darwin')) writeFileSync(join(source, 'app.dmg'), version);
  editBundles?.(source);
  assemble({ version, notes: '변경 사항 ' + version, source, dest, pubkey, selected, previous });
  return dest;
}

function originalRelease() {
  const previous = draft('0.1.0', desktop);
  for (const os of desktop) rmSync(join(previous, `latest-${os}.json`));
  return previous;
}

describe('release draft', () => {
  it('requires an explicit platform selection', () => {
    expect(() => selectedPlatforms({ RELEASE_MAC: 'false', RELEASE_WINDOWS: 'false' })).toThrow(/선택/);
    expect(selectedPlatforms({ RELEASE_WINDOWS: 'true', RELEASE_LINUX: 'false' })).toEqual(['windows']);
    expect(selectedPlatforms({ RELEASE_MAC: 'true', RELEASE_LINUX: 'true' })).toEqual(['darwin', 'linux']);
  });

  it('plans a Windows-only build and links the original Mac installer in the draft', () => {
    const script = fileURLToPath(new URL('../scripts/release.mjs', import.meta.url));
    const env = {
      ...process.env, GITHUB_OUTPUT: join(dir, 'output'), VERSION: '0.1.1', NOTES: 'Windows 수정',
      RELEASE_MAC: 'false', RELEASE_WINDOWS: 'true', RELEASE_LINUX: 'false',
    };
    writeFileSync(join(dir, 'versions.txt'), 'v0.1.0\n');
    execFileSync(process.execPath, [script, 'validate'], { cwd: dir, env });
    const matrix = JSON.parse(read(dir, 'output').replace(/^matrix=/, ''));
    expect(matrix.include).toEqual([{ os: 'windows-latest', target: 'x86_64-pc-windows-msvc', bundles: 'nsis' }]);

    renameSync(originalRelease(), join(dir, 'previous'));
    mkdirSync(join(dir, 'src-tauri'));
    writeFileSync(join(dir, 'src-tauri/tauri.conf.json'), JSON.stringify({ plugins: { updater: { pubkey } } }));
    mkdirSync(join(dir, 'bundles'));
    writeFileSync(join(dir, 'bundles/app-setup.exe'), '0.1.1');
    writeFileSync(join(dir, 'bundles/app-setup.exe.sig'), signature('0.1.1'));
    execFileSync(process.execPath, [script, 'assemble'], { cwd: dir, env });
    const notes = read(dir, 'release-notes.md');
    expect(notes).toContain(root + '/v0.1.0/Suechup-Mac.dmg');
    expect(notes).toContain(root + '/v0.1.1/Suechup-Windows-setup.exe');
    expect(notes).not.toContain('AppImage');
    expect(manifest(join(dir, 'release'), 'darwin').notes).not.toContain(env.NOTES);
  });

  it('allows only increasing stable versions', () => {
    for (const version of ['1.2.3', '1.1.9', '01.2.4', '1.2.4-beta.1', '1.3.0+dev', 'v2.0.0', '1.2.65536']) {
      expect(() => validate(version, ['v1.2.3'])).toThrow();
    }
    validate('1.2.10', ['v1.2.9', 'v2.0.0-rc.1']);
  });

  it('publishes only the right targets at each configured updater endpoint', () => {
    const out = draft('1.2.10', [...desktop, 'linux']);
    const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
    const { endpoints, requireSignedVersion } = config.plugins.updater;
    expect(requireSignedVersion).toBe(true);
    expect(endpoints).toEqual(['https://github.com/boyekim/suechup/releases/latest/download/latest-{{target}}.json']);
    const url = root + '/v1.2.10/';
    const mac = { url: url + 'Suechup.app.tar.gz', signature: signature('1.2.10') };
    expect(manifest(out, 'darwin').platforms).toEqual({ 'darwin-aarch64': mac, 'darwin-x86_64': mac });
    expect(manifest(out, 'windows').platforms).toEqual({
      'windows-x86_64': { url: url + 'Suechup-Windows-setup.exe', signature: signature('1.2.10') },
    });
    expect(manifest(out, 'linux').platforms).toEqual({
      'linux-x86_64': { url: url + 'Suechup-Linux.AppImage', signature: signature('1.2.10') },
    });
    expect(manifest(out).platforms).toEqual({ ...manifest(out, 'darwin').platforms, ...manifest(out, 'windows').platforms });
  });

  it.each([['windows', 'darwin'], ['darwin', 'windows']])('only notifies legacy %s clients and preserves %s', (os, other) => {
    const first = originalRelease();
    const next = draft('0.1.1', [os], first);
    expect(manifest(next, os).version).toBe('0.1.1');
    expect(manifest(next)).toEqual(manifest(next, os));
    expect(manifest(next, other).version).toBe('0.1.0');
    expect(manifest(next, other).notes).toBe('변경 사항 0.1.0');
    for (const [key, entry] of Object.entries(manifest(next, other).platforms)) {
      expect(entry).toEqual(manifest(first).platforms[key]);
      expect(manifest(next).platforms).not.toHaveProperty(key);
    }
  });

  it('does not change either desktop release when first adding Linux', () => {
    const first = originalRelease();
    const linux = draft('0.1.1', ['linux'], first);
    expect(manifest(linux)).toEqual(manifest(first));
    expect(manifest(linux, 'linux').version).toBe('0.1.1');
    for (const os of desktop) expect(manifest(linux, os).version).toBe('0.1.0');
  });

  it('retains versions, release notes, signatures, downloads and missed updates over successive releases', () => {
    const shared = draft('0.1.1', desktop, originalRelease());
    const win = draft('0.1.2', ['windows'], shared);
    const linux = draft('0.1.3', ['linux'], win);
    const mac = draft('0.1.4', ['darwin'], linux);
    expect(manifest(linux, 'darwin')).toEqual(manifest(shared, 'darwin'));
    expect(manifest(linux, 'windows')).toEqual(manifest(win, 'windows'));
    expect(manifest(mac, 'windows')).toEqual(manifest(win, 'windows'));
    expect(manifest(mac, 'linux')).toEqual(manifest(linux, 'linux'));
    expect(manifest(mac, 'darwin').version).toBe('0.1.4');
    expect(read(linux, 'Suechup-Mac.dmg')).toBe('0.1.1');
    expect(read(mac, 'Suechup-Windows-setup.exe')).toBe('0.1.2');
    expect(read(mac, 'Suechup-Linux.AppImage')).toBe('0.1.3');
    expect(manifest(mac)).toEqual(manifest(shared));
    const all = draft('0.1.5', [...desktop, 'linux'], mac);
    for (const os of [...desktop, 'linux']) expect(manifest(all, os).version).toBe('0.1.5');
    expect(manifest(all).version).toBe('0.1.5');
  });

  it('fails when a selected bundle or a published feed is missing', () => {
    expect(() => draft('1.2.10', desktop, undefined, source => rmSync(join(source, 'app-setup.exe')))).toThrow(/exactly one/);
    const first = draft('1.2.11', desktop);
    rmSync(join(first, 'latest-darwin.json'));
    expect(() => draft('1.2.12', ['windows'], first)).toThrow(/Missing published manifest/);
  });

  it('rejects a mismatched download in a carried manifest', () => {
    const first = draft('1.2.10', desktop);
    const feed = manifest(first, 'windows');
    feed.platforms['windows-x86_64'].url = root + '/v1.2.11/Suechup-Windows-setup.exe';
    writeFileSync(join(first, 'latest-windows.json'), JSON.stringify(feed));
    expect(() => draft('1.2.11', ['darwin'], first)).toThrow(/Invalid update URL/);
  });

  it.each([signature('1.2.9'), signature('1.2.10', '87654321')])('rejects mismatched signing metadata', bad => {
    expect(() => draft('1.2.10', desktop, undefined, source => {
      writeFileSync(join(source, 'app-setup.exe.sig'), bad);
    })).toThrow(/key or version/);
  });
});
