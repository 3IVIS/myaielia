// Keeps aielia-latest.json (the manifest install.sh / install.ps1 / `aielia update` resolve) pointing at
// the newest PUBLISHED aielia-v* GitHub release. The release workflow in 3IVIS/buildaharness writes it at
// publish time; this daily run repairs drift (a release that was removed or published late, a manifest
// that names a draft) so the one-liner installers never point at a 404.
//
//   node scripts/refresh-aielia-manifest.mjs [--releases-file <json>] [--out aielia-latest.json]
//                                            [--checksums aielia-checksums.json]
//
// Same schema as buildaharness/scripts/generate-aielia-manifest.mjs:
//   { tag, version, minimumVersion?, assets: { "<platform>-<arch>": { url, sha256, size } } }
// minimumVersion comes from the product repo at publish time, which this job cannot recompute: it is carried
// over from the current manifest (or the checksum record), and left out for a release older than it.
// The job fails, leaving every file untouched, if a download URL is outside this repository's releases, or if
// a version's checksum differs from the one recorded in aielia-checksums.json. A release that was rebuilt on
// purpose needs its entry there removed by hand (better: publish a new version).
// The sha256 comes from each binary's `<name>.sha256` sidecar on the release.
// With no complete published release it leaves the file alone and exits 0 (the installers then show a
// friendly "no release available" message). Env: GITHUB_TOKEN (optional; avoids the rate limit).
import fs from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { assertReleaseUrl, Refusal } from './release-url.mjs';

const REPO = '3IVIS/buildaharness';
const PREFIX = 'aielia-v';
const REQUIRED = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64'];
const auth = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
const get = (url) => fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'myaielia-manifest-refresh', ...(url.startsWith('https://api.github.com') ? auth : {}) } });
const semverKey = (tag) => tag.slice(PREFIX.length).split('.').map(Number);
const cmp = (a, b) => { const x = semverKey(a), y = semverKey(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

/** `aielia-linux-x64` / `aielia-win32-x64.exe` -> `linux-x64` / `win32-x64`; sidecars and anything else -> null. */
const platformKey = (name) => { const m = /^aielia-([a-z0-9]+-[a-z0-9]+?)(?:\.exe)?$/.exec(name); return m ? m[1] : null; };

async function buildManifest(rel, get) {
  const byName = Object.fromEntries(rel.assets.map((a) => [a.name, a]));
  const assets = {};
  for (const a of rel.assets) {
    const key = platformKey(a.name);
    if (!key) continue;
    const side = byName[`${a.name}.sha256`];
    if (!side) throw new Error(`${a.name} has no .sha256 sidecar`);
    const res = await get(assertReleaseUrl(side.browser_download_url));
    if (!res.ok) throw new Error(`sidecar ${side.name}: HTTP ${res.status}`);
    const m = /\b[0-9a-fA-F]{64}\b/.exec(await res.text());
    if (!m) throw new Error(`no sha256 in ${side.name}`);
    assets[key] = { url: assertReleaseUrl(`https://github.com/${REPO}/releases/download/${rel.tag_name}/${a.name}`), sha256: m[0].toLowerCase(), size: a.size };
  }
  const missing = REQUIRED.filter((p) => !assets[p]);
  if (missing.length) throw new Error(`missing binaries for ${missing.join(', ')}`);
  const sorted = Object.fromEntries(Object.entries(assets).sort(([x], [y]) => x.localeCompare(y)));
  return { tag: rel.tag_name, version: rel.tag_name.slice(PREFIX.length), assets: sorted };
}

const older = (a, b) => a.localeCompare(b, 'en', { numeric: true }) < 0;

/** Adds a manifest's checksums to the record; refuses one that differs from what is already recorded. */
function record(ledger, manifest) {
  const known = (ledger.versions[manifest.version] ??= {});
  for (const [platform, a] of Object.entries(manifest.assets)) {
    if (known[platform] && known[platform] !== a.sha256) {
      throw new Refusal(`checksum of ${manifest.tag} ${platform} changed: recorded ${known[platform]}, now ${a.sha256}`);
    }
    known[platform] = a.sha256;
  }
}

/**
 * Pure apart from `get` (sidecar downloads). Returns { manifest, ledger, published }; manifest is null when no
 * published release is complete. Throws Refusal for a foreign URL or a changed checksum.
 */
export async function refresh({ releases, current, ledger, get: getFn = get }) {
  const next = { ...ledger, versions: structuredClone(ledger?.versions ?? {}) };
  if (current) {
    for (const a of Object.values(current.assets ?? {})) assertReleaseUrl(a.url);
    record(next, current);
  }
  const minimumVersion = current?.minimumVersion ?? next.minimumVersion;

  const published = releases
    .filter((r) => !r.draft && !r.prerelease && new RegExp(`^${PREFIX}\\d+\\.\\d+\\.\\d+$`).test(r.tag_name))
    .sort((a, b) => cmp(b.tag_name, a.tag_name));

  let manifest = null;
  for (const rel of published) {
    try { manifest = await buildManifest(rel, getFn); break; }
    catch (e) {
      if (e instanceof Refusal) throw e;
      console.warn(`skipping ${rel.tag_name}: ${e.message}`);
    }
  }
  if (manifest) {
    record(next, manifest);
    if (minimumVersion && !older(manifest.version, minimumVersion)) {
      const { tag, version, assets } = manifest;
      manifest = { tag, version, minimumVersion, assets };
    }
  }
  const { versions } = next;
  return { manifest, ledger: { ...(minimumVersion ? { minimumVersion } : {}), versions }, published };
}

const readJson = (file) => {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')); // an unreadable file stops the job rather than being overwritten
};

function writeJson(file, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
  fs.writeFileSync(file, text);
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (n, d) => { const i = args.indexOf(n); return i === -1 ? d : args[i + 1]; };
  const out = flag('--out', 'aielia-latest.json');
  const checksums = flag('--checksums', 'aielia-checksums.json');
  const releasesFile = flag('--releases-file');

  let releases;
  if (releasesFile) releases = JSON.parse(fs.readFileSync(releasesFile, 'utf8'));
  else {
    const res = await get(`https://api.github.com/repos/${REPO}/releases?per_page=100`);
    if (!res.ok) throw new Error(`could not list releases: HTTP ${res.status}; leaving ${out} untouched`);
    releases = await res.json();
  }

  const current = readJson(out);
  const { manifest, ledger, published } = await refresh({ releases, current, ledger: readJson(checksums) });

  if (!manifest) {
    console.warn(`WARNING: no complete published ${PREFIX}* release found; leaving ${out} untouched.`);
    if (current && !published.some((r) => r.tag_name === current.tag)) {
      console.warn(`WARNING: ${out} names ${current.tag}, which is not a published release. The installers will show their "no release available" message until a release is published.`);
    }
    return;
  }
  writeJson(checksums, ledger);
  if (writeJson(out, manifest)) console.log(`${out} updated: ${current ? current.tag : 'none'} -> ${manifest.tag}`);
  else console.log(`${out} unchanged (${manifest.tag})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
