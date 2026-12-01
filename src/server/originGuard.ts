/**
 * Cross-origin policy for the endpoints that open a game session.
 *
 * `/api/game/events` hands out a session token the moment it is opened, and the
 * token then drives join, input, building and shooting over `/api/game/message`
 * or the socket. Without an Origin check any page a visitor happens to have open
 * could claim a session as that visitor: fill the seats, fill the fallback-stream
 * budget, and play (or idle) in their name.
 *
 * The rules:
 * - **No Origin** — not a browser, so not the attack. Scripts, the CLI and the
 *   test harness keep working unchanged.
 * - **Same host:port as the request** — the page was served by this server.
 * - **An explicitly allowed origin** (`ALLOWED_ORIGINS`) — for a client served
 *   from another host, such as the GitHub Pages build joining this server.
 * - **`Origin: null`** — an opaque origin (sandboxed iframe, `file://`); refused,
 *   because there is no site to compare and nothing legitimate to vouch for it.
 * - **`Sec-Fetch-Site: cross-site`/`same-site` without an Origin** — the browser
 *   said it is another site, even though no Origin header came with it.
 *
 * The scheme is deliberately not compared: a TLS terminator in front of the game
 * makes the server see `http` while the page is `https`, and host:port is what
 * identifies the site in that setup. A different port is a different origin and
 * is refused unless it is allowlisted.
 */

export interface OriginRequestHeaders {
  /** Raw `Origin` header, if the client sent one. */
  origin?: string | string[];
  /** Raw `Sec-Fetch-Site` header, sent by current browsers. */
  secFetchSite?: string | string[];
}

/** Split, trim and normalise the `ALLOWED_ORIGINS` list (`a, b, c`). */
export function normalizeAllowedOrigins(value: string | undefined | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/**
 * True when a request may open or use a game session. `host` is the request's
 * `Host` header (hostname plus port, when the client sent one).
 */
export function isOriginAllowed(
  headers: OriginRequestHeaders,
  host: string | undefined,
  allowedOrigins: readonly string[] = [],
): boolean {
  const rawOrigin = headerValue(headers.origin)?.trim();
  if (!rawOrigin) {
    // No Origin: a non-browser client. Unless the browser itself labelled the
    // request cross-site, which it does for fetches that omit the header.
    const site = headerValue(headers.secFetchSite)?.toLowerCase();
    return site !== 'cross-site' && site !== 'same-site';
  }
  if (rawOrigin === 'null') return false;

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  const normalized = rawOrigin.replace(/\/+$/, '').toLowerCase();
  if (allowedOrigins.some((entry) => entry === normalized)) return true;
  if (!host) return false;
  return parsed.host.toLowerCase() === host.trim().toLowerCase();
}
