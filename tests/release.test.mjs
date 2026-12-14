import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble, validate } from '../scripts/release.mjs';

const base64 = text => Buffer.from(text).toString('base64');
const pubkey = base64('public\n' + base64('Ed12345678pub'));
const signature = (version, key = '12345678') =>
  base64('signature\n' + base64('ED' + key + 'sig') + '\ntrusted comment: timestamp:1\tversion:' + version + '\nglobal');
let dir;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

function bundles() {
  dir = mkdtempSync(join(tmpdir(), 'suechup-release-'));
  const files = ['app.dmg', 'app.app.tar.gz', 'app-setup.exe'];
  for (const name of files) writeFileSync(join(dir, name), 'fixture');
  for (const name of files.slice(1)) writeFileSync(join(dir, name + '.sig'), signature('1.2.10'));
  return () => assemble('1.2.10', '변경 사항', dir, join(dir, 'out'), pubkey);
}

describe('release draft', () => {
  it('allows only increasing stable versions', () => {
    for (const version of ['1.2.3', '1.1.9', '01.2.4', '1.2.4-beta.1', '1.3.0+dev', 'v2.0.0', '1.2.65536']) {
      expect(() => validate(version, ['v1.2.3'])).toThrow();
    }
    validate('1.2.10', ['v1.2.9', 'v2.0.0-rc.1']);
  });

  it('uses the same universal update for both Macs and the installer for Windows', () => {
    bundles()();
    const manifest = JSON.parse(readFileSync(join(dir, 'out/latest.json'), 'utf8'));
    expect(manifest.version).toBe('1.2.10');
    expect(manifest.notes).toBe('변경 사항');
    const url = 'https://github.com/boyekim/suechup/releases/download/v1.2.10/';
    expect(manifest.platforms['darwin-aarch64'].url).toBe(url + 'Suechup.app.tar.gz');
    expect(manifest.platforms['darwin-x86_64']).toEqual(manifest.platforms['darwin-aarch64']);
    expect(manifest.platforms['windows-x86_64'].url).toBe(url + 'Suechup-Windows-setup.exe');
  });

  it('fails before creating a draft when a platform is missing', () => {
    const run = bundles();
    rmSync(join(dir, 'app-setup.exe'));
    expect(run).toThrow(/exactly one/);
  });

  it.each([signature('1.2.9'), signature('1.2.10', '87654321')])('rejects mismatched signing metadata', bad => {
    const run = bundles();
    writeFileSync(join(dir, 'app-setup.exe.sig'), bad);
    expect(run).toThrow(/key or version/);
  });
});
