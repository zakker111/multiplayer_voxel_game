/**
 * Compressed copies of the built client bundle.
 *
 * `npm run build` emits ~1.8 MB of unminified JS, and on the LAN that is most of
 * a cold load (12.2 s to DOMContentLoaded, measured on the host this runs on).
 * Every asset Vite emits is content-hashed, so a file's bytes never change under
 * the URL that names them and one compression pass per file per process is
 * enough.
 *
 * Pure over (path, Accept-Encoding) like staticCache.ts, so the server wiring
 * stays a few lines and the encodings can be tested without Express.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

export interface EncodedStatic {
  body: Buffer;
  encoding: 'br' | 'gzip';
  etag: string;
  /** The content type for the file's extension; the caller cannot guess it. */
  type: string;
}

/** The only text the client build produces (servers.json and favicon.svg are
 *  under MIN_BYTES; a map is refused by the server). */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/** Below this the header costs more than the saved bytes. */
const MIN_BYTES = 1024;

interface Cached {
  mtimeMs: number;
  size: number;
  gzip: Buffer;
  br: Buffer;
  /** One digest for the bytes, suffixed per encoding at lookup: the two
   *  representations must not answer each other's If-None-Match. */
  digest: string;
}

const cache = new Map<string, Cached>();

function compress(filePath: string): Cached | null {
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size < MIN_BYTES) return null;

  // A rebuild can reuse the path (index.html is not hashed), so key the cache
  // on the file's own identity rather than the path alone.
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;

  const raw = readFileSync(filePath);
  const entry: Cached = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    gzip: gzipSync(raw, { level: 9 }),
    // Quality 5 is within a few percent of the default 11 on JS and an order of
    // magnitude faster: a deploy should not stall on compressing its own bundle.
    br: brotliCompressSync(raw, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    }),
    digest: createHash('sha1').update(raw).digest('base64url').slice(0, 20),
  };
  cache.set(filePath, entry);
  return entry;
}

/** The best encoded copy of a text file for this request, or null to let the
 *  plain static handler serve it. */
export function encodedStatic(filePath: string, acceptEncoding: string): EncodedStatic | null {
  const type = TYPES[path.extname(filePath).toLowerCase()];
  if (!type) return null;

  const accepted = acceptEncoding.toLowerCase();
  const wantsBr = /\bbr\b/.test(accepted);
  const wantsGzip = /\bgzip\b/.test(accepted);
  if (!wantsBr && !wantsGzip) return null;

  const entry = compress(filePath);
  if (!entry) return null;

  // Brotli is ~10% smaller on this bundle, so it wins when both are offered.
  return wantsBr
    ? { body: entry.br, encoding: 'br', etag: `"${entry.digest}-br"`, type }
    : { body: entry.gzip, encoding: 'gzip', etag: `"${entry.digest}-gzip"`, type };
}
