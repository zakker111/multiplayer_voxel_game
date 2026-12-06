#!/usr/bin/env node
/**
 * The one place the fixed Cloudflare tunnel domain is configured.
 *
 * Fill `domain` in ../tunnel.config.json with the apex domain that is active in
 * Cloudflare (for example `example.com`), then run `npm run links:refresh`.
 * The public and dev hosts are derived from it, so the domain is never copied
 * into servers.json, the docs, or a systemd unit by hand:
 *
 *   domain: example.com  ->  voxel.example.com
 *                            dev.voxel.example.com
 *
 * Leave it empty while the Cloudflare quick tunnel is still in use; the link
 * scripts then keep their existing quick-tunnel behaviour.
 *
 * env: TUNNEL_CONFIG (path to another JSON file with the same shape)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TUNNEL_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'tunnel.config.json',
);

/** Accept a bare apex domain even if it was pasted with a scheme or a slash. */
export function normalizeDomain(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\.+|\.+$/g, '');
}

/** The public and dev hostnames for one apex domain. */
export function tunnelHosts(domain) {
  const apex = normalizeDomain(domain);
  if (!apex) return { publicHost: '', devHost: '' };
  return { publicHost: `voxel.${apex}`, devHost: `dev.voxel.${apex}` };
}

/** The public tunnel origin (https) for one apex domain, or ''. */
export function publicTunnelUrl(domain) {
  const { publicHost } = tunnelHosts(domain);
  return publicHost ? `https://${publicHost}` : '';
}

/** Read the tracked config, or a file named by TUNNEL_CONFIG. */
export function readTunnelConfig(file = process.env.TUNNEL_CONFIG || TUNNEL_CONFIG_PATH) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { domain: normalizeDomain(parsed.domain), file };
}
