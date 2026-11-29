// Decision logic behind `start-local.mjs`.
//
// Kept pure and separate so the launcher itself — the file a host actually
// double-clicks — is covered by tests without installing, building or serving
// anything: which port the arguments ask for, whether the build outputs are
// there, and the environment the production server receives.
import path from 'node:path';

export const USAGE =
  'usage: start-server[.bat|.sh] [port | --port N] [--open] [--rebuild] [--print-config]';
export const RUN_USAGE = 'usage: node scripts/run-server.mjs [port | --port N] [--open] [--print-config]';

const fail = (message) => {
  throw new Error(message);
};

/**
 * Parse launcher arguments. A bare number is the port (what the .bat/.sh
 * wrappers document); `--port N` and `--port=N` are the same thing spelled
 * out. An unknown flag is a typo, not a reason to start a stale build quietly.
 */
export function parseArgs(argv) {
  let portText = null;
  let rebuild = false;
  // The server is headless by default: double-clicking starts the server and its
  // console, not a browser tab. `--open` asks for the game page as well.
  let openBrowser = false;
  let printConfig = false;

  const setPort = (value) => {
    if (value === undefined) fail('--port needs a port number.');
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
      fail(`"${value}" is not a valid port (1-65535).`);
    }
    portText = value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--rebuild') rebuild = true;
    else if (arg === '--open') openBrowser = true;
    else if (arg === '--no-open') openBrowser = false;
    else if (arg === '--print-config') printConfig = true;
    else if (arg === '--port') setPort(argv[(i += 1)]);
    else if (arg.startsWith('--port=')) setPort(arg.slice('--port='.length));
    else if (/^\d+$/.test(arg)) setPort(arg);
    else fail(`unknown option "${arg}"`);
  }

  return { portText, rebuild, openBrowser, printConfig };
}

/** Which files the launcher needs before it can serve the game. */
export function bundleState(exists, root) {
  return {
    serverBundle: exists(path.join(root, 'dist', 'server.cjs')),
    clientBundle: exists(path.join(root, 'dist', 'index.html')),
  };
}

/** Rebuild only when an output is missing, or when asked to. */
export function needsBuild({ serverBundle, clientBundle, rebuild = false }) {
  return Boolean(rebuild) || !serverBundle || !clientBundle;
}

/**
 * The environment the production server runs with. A port argument is the last
 * word: the server reads the settings file itself and lets `PORT` beat it.
 * `NO_OPEN=1` still vetoes `--open`, and OPEN_BROWSER=0 (the default) keeps the
 * server headless.
 */
export function launchEnv(env, { portText = null, openBrowser = false } = {}) {
  const out = { ...env, NODE_ENV: 'production' };
  if (portText) out.PORT = portText;
  out.OPEN_BROWSER = openBrowser && env.NO_OPEN !== '1' ? '1' : '0';
  return out;
}
