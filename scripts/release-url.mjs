// The only place a download link published by this site may point.
export const RELEASE_URL_PREFIX = 'https://github.com/3IVIS/buildaharness/releases/';

/** A reason to stop the whole job: never caught by the "skip this release, try an older one" loops. */
export class Refusal extends Error {}

/** Refuses anything outside this repository's releases, including paths that only look inside it (`..`, `%2F`). */
export function assertReleaseUrl(url) {
  let href = '';
  try { href = new URL(url).href; } catch {}
  if (!href.startsWith(RELEASE_URL_PREFIX) || /\.\.|%2e|%2f|%5c|\\/i.test(url)) {
    throw new Refusal(`refusing download URL outside ${RELEASE_URL_PREFIX}: ${url}`);
  }
  return url;
}
