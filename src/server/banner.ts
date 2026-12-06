/**
 * Startup banner and the optional browser launch for the one-click server.
 *
 * The banner lives here (not in the launcher) because the server is the only
 * place that knows the final port: settings file, then environment, then
 * `--port`. Pure string building keeps it testable.
 */
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import type { ServerSettings } from './serverSettings';

const RULE = '─'.repeat(58);

/**
 * Addresses a friend on the same network can actually open. Docker bridges,
 * VPN tunnels and host-only adapters answer on the interface too, so printing
 * them handed people an address nothing else on the LAN could reach.
 */
export function lanAddresses(interfaces: NodeJS.Dict<ReturnType<typeof networkInterfaces>[string]> = networkInterfaces()): string[] {
  const VIRTUAL_ADAPTER = /^(br-|docker|veth|virbr|vmnet|vboxnet|tun|tap|utun|zt)/;
  const found: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (VIRTUAL_ADAPTER.test(name)) continue;
    for (const entry of entries ?? []) {
      // 169.254.x.x is a self-assigned address, not one a router handed out.
      // Node <18 reports 4 here; current Node reports 'IPv4'.
      const ipv4 = (entry.family as string | number) === 'IPv4' || (entry.family as unknown) === 4;
      if (ipv4 && !entry.internal && !entry.address.startsWith('169.254.')) found.push(entry.address);
    }
  }
  return found;
}

export interface BannerInput {
  settings: ServerSettings;
  /** Humans already seated at boot (0 on a fresh server). */
  humans?: number;
  hosts?: string[];
}

/** The block printed once the port is bound. */
export function serverBanner(input: BannerInput): string {
  const { settings } = input;
  const lines: string[] = ['', RULE, '  Voxel FPS server', RULE];
  lines.push(`  This computer      http://localhost:${settings.port}`);
  for (const ip of input.hosts ?? lanAddresses()) {
    lines.push(`  Same network       http://${ip}:${settings.port}   <- friends on your Wi-Fi/LAN`);
  }
  lines.push('');
  const bots = settings.bots.enabled ? `${settings.bots.perTeam} per team` : 'off';
  lines.push(`  Arena              ${settings.mapSize} x ${settings.mapSize} blocks`);
  lines.push(`  Players            ${settings.maxPlayers} seats · bots ${bots} · rounds ${settings.roundMinutes} min`);
  lines.push(`  Respawn            ${settings.respawnSeconds}s after death · ${settings.respawnBlocks === null ? 'same blocks as spawn' : `${settings.respawnBlocks} blocks`}`);
  lines.push(`  Access             ${settings.private ? 'private — a password is required to join' : 'open to anyone who can reach the port'}`);
  lines.push(`  Log                ${settings.logFile ?? 'terminal only'}`);
  lines.push(`  Bans               bans.json (console: ban <ip|name> [reason])`);
  lines.push('');
  if (!settings.private) {
    lines.push('  Playing across the internet needs a public address:');
    lines.push(`    - forward TCP ${settings.port} on your router, then share http://<your-public-ip>:${settings.port}`);
    lines.push('    - or use a tunnel / VPS (see DEPLOYMENT.md)');
    lines.push('');
  }
  lines.push(`  In the game: Multiplayer -> "This server", or type localhost:${settings.port}`);
  lines.push('  Console: type "help" here. Ctrl+C stops the server.');
  lines.push(RULE, '');
  return lines.join('\n');
}

/**
 * Open the game in the host's browser. Only the one-click launcher asks for
 * this (`OPEN_BROWSER=1`); a hosted deploy must never try.
 */
export function openInBrowser(url: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.OPEN_BROWSER !== '1' || env.NO_OPEN === '1') return false;
  const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => { /* no browser/desktop: the printed URL is enough */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
