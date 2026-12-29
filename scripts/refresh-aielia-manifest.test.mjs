import test from 'node:test';
import assert from 'node:assert/strict';
import { refresh } from './refresh-aielia-manifest.mjs';
import { assertReleaseUrl, Refusal } from './release-url.mjs';

const BASE = 'https://github.com/3IVIS/buildaharness/releases/download';
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64'];
const H = (c) => c.repeat(64);
const bin = (p) => `aielia-${p}${p.startsWith('win32') ? '.exe' : ''}`;
const release = (v, base = BASE) => ({
  tag_name: `aielia-v${v}`,
  assets: PLATFORMS.flatMap((p) => [bin(p), `${bin(p)}.sha256`]).map((name) => ({ name, size: 5, browser_download_url: `${base}/aielia-v${v}/${name}` })),
});
const hashes = (c) => async () => new Response(`${H(c)}  file\n`);
const run = (input) => refresh({ current: null, ledger: null, get: hashes('a'), releases: [release('0.3.17')], ...input });

test('keeps minimumVersion from the current manifest', async () => {
  const { manifest: first } = await run({});
  const current = { ...first, minimumVersion: '0.3.15' };
  const { manifest, ledger } = await run({ current });
  assert.equal(manifest.minimumVersion, '0.3.15');
  assert.deepEqual(Object.keys(manifest), ['tag', 'version', 'minimumVersion', 'assets']);
  assert.equal(ledger.minimumVersion, '0.3.15');
});

test('carries minimumVersion to a newer release, leaves it off an older one, and remembers it', async () => {
  const current = { ...(await run({})).manifest, minimumVersion: '0.3.15' };
  assert.equal((await run({ current, releases: [release('0.10.0')] })).manifest.minimumVersion, '0.3.15');
  const back = await run({ current, releases: [release('0.3.14')] });
  assert.equal('minimumVersion' in back.manifest, false);
  const again = await run({ current: back.manifest, ledger: back.ledger });
  assert.equal(again.manifest.minimumVersion, '0.3.15');
});

test('refuses a changed checksum for a recorded version, without falling back to an older release', async () => {
  const { manifest, ledger } = await run({});
  const releases = [release('0.3.17'), release('0.3.16')];
  await assert.rejects(run({ releases, current: manifest, ledger, get: hashes('b') }), Refusal);
  await assert.rejects(run({ releases, current: manifest, get: hashes('b') }), /checksum of aielia-v0.3.17/);
  // Recorded even after the site moved to another version in between.
  const other = await run({ releases: [release('0.3.16')], current: manifest, ledger });
  await assert.rejects(run({ current: other.manifest, ledger: other.ledger, get: hashes('b') }), Refusal);
  // A manifest written by another route with different hashes is refused too.
  const tampered = structuredClone(manifest);
  tampered.assets['linux-x64'].sha256 = H('c');
  await assert.rejects(run({ current: tampered, ledger }), Refusal);
});

test('refuses download URLs outside the repository releases', async () => {
  for (const url of [
    'https://evil.test/aielia', 'http://github.com/3IVIS/buildaharness/releases/download/t/a',
    'https://github.com/3IVIS/other/releases/download/t/a', `${BASE}/../../../x/y`, `${BASE}/%2e%2e/a`,
    'https://github.com.evil.test/3IVIS/buildaharness/releases/a',
  ]) assert.throws(() => assertReleaseUrl(url), Refusal, url);
  await assert.rejects(run({ releases: [release('0.3.17', 'https://evil.test'), release('0.3.16')] }), Refusal);
  const current = (await run({})).manifest;
  current.assets['linux-x64'].url = 'https://evil.test/aielia';
  await assert.rejects(run({ current }), Refusal);
});
