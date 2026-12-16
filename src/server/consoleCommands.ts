/**
 * Host console: the person running the server types commands in the same
 * terminal the server logs to.
 *
 *   players · status · announce <text> · kick <name|id> [reason]
 *   ban <ip|name> [reason] · unban <ip|name> · bans · stop [seconds] · help
 *
 * `runConsoleCommand` is pure apart from the context it is handed, so every
 * command is unit-testable without a TTY. `attachConsole` only binds stdin when
 * it is a real terminal — under Docker or systemd there is no console to read,
 * and reading a closed stdin would spin.
 */
import readline from 'node:readline';

export interface ConsolePlayer {
  id: string;
  name: string;
  team: string;
  ip: string;
  hp: number;
  isDead: boolean;
  isSpectating: boolean;
}

export interface ConsoleBan {
  kind: 'ip' | 'name';
  value: string;
  reason: string;
  expiresAt: number | null;
}

export interface ConsoleContext {
  players(): ConsolePlayer[];
  /** Kick one connected player; false when the id is gone. */
  kick(playerId: string, reason: string): boolean;
  /** Ban and drop matching live sessions. Returns the total active bans. */
  ban(kind: 'ip' | 'name', value: string, reason: string): number;
  unban(kind: 'ip' | 'name', value: string): boolean;
  bans(): ConsoleBan[];
  /** Free-form server snapshot for the `status` command. */
  status(): Record<string, unknown>;
  /** Broadcast a host announcement; returns how many players heard it. */
  announce(message: string): number;
  /** Graceful shutdown after a player notice (0 = at once); the caller owns
   *  closing sockets and timers. */
  stop(noticeSeconds?: number): void;
}

/** A console `stop` warns players this long before the server closes. */
export const DEFAULT_STOP_NOTICE_SECONDS = 60;

export interface ConsoleResult {
  ok: boolean;
  message: string;
}

const HELP = [
  'commands:',
  '  players                      who is connected (name, team, ip, hp)',
  '  status                       roster, round and settings summary',
  '  kick <name|id> [reason]      disconnect one player',
  '  ban <ip|name> [reason]       block an address or name (drops live sessions)',
  '  unban <ip|name>              remove a ban',
  '  bans                         list active bans',
  '  announce <text>              broadcast a message to every player',
  `  stop [seconds]               warn players, then shut down (default ${DEFAULT_STOP_NOTICE_SECONDS}s)`,
].join('\n');

/** An address is an IPv4 literal or anything with a colon (IPv6). */
export function isIpLiteral(value: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.includes(':');
}

function findPlayers(ctx: ConsoleContext, target: string): ConsolePlayer[] {
  const byId = ctx.players().filter((p) => p.id === target);
  if (byId.length) return byId;
  const needle = target.toLowerCase();
  return ctx.players().filter((p) => p.name.toLowerCase() === needle);
}

function formatBans(bans: ConsoleBan[]): string {
  if (!bans.length) return 'no active bans';
  return bans
    .map((b) => `${b.kind.padEnd(4)} ${b.value.padEnd(20)} ${b.reason}${b.expiresAt ? ` (until ${new Date(b.expiresAt).toISOString()})` : ''}`)
    .join('\n');
}

export function runConsoleCommand(line: string, ctx: ConsoleContext): ConsoleResult {
  const trimmed = line.trim();
  if (!trimmed) return { ok: false, message: 'type "help" for commands' };
  const [command, ...args] = trimmed.split(/\s+/);
  // A leading slash is accepted so `/announcement` works the way an admin who
  // is used to chat commands expects.
  const verb = command.toLowerCase().replace(/^\//, '');

  switch (verb) {
    case 'help':
    case '?':
      return { ok: true, message: HELP };

    case 'players': {
      const players = ctx.players();
      if (!players.length) return { ok: true, message: 'no human players connected' };
      const rows = players.map((p) => {
        const state = p.isSpectating ? 'spectating' : p.isDead ? 'dead' : 'alive';
        return `${p.id.padEnd(30)} ${p.name.padEnd(18)} ${p.team.padEnd(4)} ${p.ip.padEnd(16)} ${String(p.hp).padStart(3)}hp ${state}`;
      });
      return { ok: true, message: rows.join('\n') };
    }

    case 'status':
      return { ok: true, message: JSON.stringify(ctx.status(), null, 2) };

    case 'kick': {
      const target = args[0];
      if (!target) return { ok: false, message: 'usage: kick <name|id> [reason]' };
      const matches = findPlayers(ctx, target);
      if (!matches.length) return { ok: false, message: `no connected player matches "${target}"` };
      if (matches.length > 1) {
        return {
          ok: false,
          message: `${matches.length} players match "${target}" — use an id: ${matches.map((p) => p.id).join(', ')}`,
        };
      }
      const reason = args.slice(1).join(' ') || 'kicked from the server console';
      const player = matches[0];
      ctx.kick(player.id, reason);
      return { ok: true, message: `${player.name} (${player.ip}) kicked: ${reason}` };
    }

    case 'ban': {
      const target = args[0];
      if (!target) return { ok: false, message: 'usage: ban <ip|name> [reason]' };
      // Always ban a connected player's real address when the target is a name,
      // so a rename cannot dodge a name ban later in the same session.
      const match = findPlayers(ctx, target)[0];
      const kind: 'ip' | 'name' = isIpLiteral(target) ? 'ip' : 'name';
      const value = kind === 'ip' ? target : (match?.name ?? target);
      const reason = args.slice(1).join(' ') || 'banned from the server console';
      let total = ctx.ban(kind, value, reason);
      // A connected name target also gets an IP ban. The comment above promised
      // this, but only the name was stored, so a rename rejoined freely.
      if (match && kind === 'name' && isIpLiteral(match.ip)) {
        total = ctx.ban('ip', match.ip, reason);
      }
      const extra = match && kind === 'name' ? ` (dropped live session of ${match.ip})` : '';
      return { ok: true, message: `banned ${kind} "${value}": ${reason}${extra}. ${total} active ban(s)` };
    }

    case 'unban': {
      const target = args[0];
      if (!target) return { ok: false, message: 'usage: unban <ip|name>' };
      const kind: 'ip' | 'name' = isIpLiteral(target) ? 'ip' : 'name';
      const removed = ctx.unban(kind, target);
      return { ok: removed, message: removed ? `unbanned ${kind} "${target}"` : `no ban found for ${kind} "${target}"` };
    }

    case 'bans':
      return { ok: true, message: formatBans(ctx.bans()) };

    case 'announce':
    case 'announcement': {
      const text = args.join(' ');
      if (!text) return { ok: false, message: 'usage: announce <text>' };
      return { ok: true, message: `announced to ${ctx.announce(text)} player(s): "${text}"` };
    }

    case 'stop': {
      const seconds = args[0] === undefined ? DEFAULT_STOP_NOTICE_SECONDS : Number(args[0]);
      if (!Number.isFinite(seconds) || seconds < 0) return { ok: false, message: 'usage: stop [seconds]' };
      ctx.stop(seconds);
      return {
        ok: true,
        message: seconds > 0
          ? `stopping the server — players warned, closing in ${seconds}s`
          : 'stopping the server now…',
      };
    }

    case 'quit':
    case 'exit':
      ctx.stop();
      return { ok: true, message: 'stopping the server…' };

    default:
      return { ok: false, message: `unknown command "${command}" — type "help"` };
  }
}

/**
 * Bind the console to stdin when it is a terminal. Returns a detach function so
 * shutdown can close the interface instead of leaving the prompt open.
 */
export function attachConsole(
  ctx: ConsoleContext,
  stdin: NodeJS.ReadStream = process.stdin,
  stdout: NodeJS.WriteStream = process.stdout,
): () => void {
  if (!stdin.isTTY) return () => {};
  const rl = readline.createInterface({ input: stdin, output: stdout, prompt: 'voxel> ' });
  // `stop` closes the interface from inside the line handler; prompting after
  // that threw ERR_USE_AFTER_CLOSE and turned a clean shutdown into a crash.
  let closed = false;
  const prompt = () => {
    if (!closed) rl.prompt();
  };
  prompt();
  rl.on('line', (line) => {
    const result = runConsoleCommand(line, ctx);
    stdout.write(`${result.message}\n`);
    prompt();
  });
  rl.on('close', () => {
    closed = true;
  });
  rl.on('SIGINT', () => {
    stdout.write('\n');
    closed = true;
    rl.close();
    ctx.stop();
  });
  return () => {
    closed = true;
    rl.close();
  };
}
