/**
 * Production cache headers for the static bundle.
 *
 * Vite fingerprints every file under dist/assets, so those URLs never change
 * meaning and can be cached for a year. The shell and unhashed public files
 * (index.html, favicon) must keep revalidating, or a deploy hides behind a stale
 * cached shell. Pure and path-only, so tests pin the contract without Express.
 */
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

export function cacheControlFor(filePath: string): string {
  // Paths arrive with the host's separators; the rule is about segments.
  const normalized = filePath.split('\\').join('/');
  return normalized.includes('dist/assets/') ? IMMUTABLE : REVALIDATE;
}
