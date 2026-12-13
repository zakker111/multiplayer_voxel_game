// The tunnel entry in public/servers.json follows the live localhost.run
// address, which changes on every reconnect. These checks hold the two ways
// the script can go wrong: it must add the entry when a rewrite dropped it,
// and it must leave a list alone when the address already matches.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUNNEL_NAME,
  describeEvent,
  isTunnelCommand,
  tunnelProcessFromPs,
  updateHealth,
  websocketUrlOf,
  withTunnelUrl,
} from '../scripts/tunnel-links.mjs';

const publicOnly = `${JSON.stringify([{ name: 'Playtest server', url: 'wss://public.example' }], null, 2)}\n`;

test('the tunnel entry is added when the list lost it', () => {
  const next = withTunnelUrl(publicOnly, 'https://new.app.lhr.life');
  assert.deepEqual(JSON.parse(next), [
    { name: 'Playtest server', url: 'wss://public.example' },
    { name: TUNNEL_NAME, url: 'wss://new.app.lhr.life' },
  ]);
});

test('a matching address changes nothing', () => {
  const list = `${JSON.stringify([
    { name: 'Playtest server', url: 'wss://public.example' },
    { name: TUNNEL_NAME, url: 'wss://old.app.lhr.life' },
  ], null, 2)}\n`;
  assert.equal(withTunnelUrl(list, 'https://old.app.lhr.life'), null);
});

test('the tunnel address replaces a stale one', () => {
  const list = `${JSON.stringify([
    { name: 'Playtest server', url: 'wss://public.example' },
    { name: TUNNEL_NAME, url: 'wss://old.app.lhr.life' },
  ], null, 2)}\n`;
  assert.deepEqual(JSON.parse(withTunnelUrl(list, 'https://new.app.lhr.life'))[1], {
    name: TUNNEL_NAME, url: 'wss://new.app.lhr.life',
  });
});

test('broken JSON is left alone', () => {
  assert.equal(withTunnelUrl('not json', 'https://new.app.lhr.life'), null);
  assert.equal(withTunnelUrl('{"a":1}', 'https://new.app.lhr.life'), null);
});

test('the lobby gets a websocket address', () => {
  assert.equal(websocketUrlOf('https://abc.app.lhr.life'), 'wss://abc.app.lhr.life');
});

test('a shell that mentions the forward rule is not a tunnel', () => {
  const ps = [
    '  100 /bin/bash -c cd repo; nohup ssh -R 80:localhost:3002 nokey@localhost.run',
    '  101 node scripts/tunnel-links.mjs --restart',
  ].join('\n');
  assert.equal(tunnelProcessFromPs(ps), false);
});

test('an ssh process that forwards port 3002 is a tunnel', () => {
  const ps = '  200 ssh -o ExitOnForwardFailure=yes -R 80:localhost:3002 nokey@localhost.run';
  assert.equal(tunnelProcessFromPs(ps), true);
});

test('the tunnel check skips the given pids', () => {
  const ps = '  300 ssh -R 80:localhost:3002 nokey@localhost.run';
  assert.equal(tunnelProcessFromPs(ps, [300]), false);
});

test('an ssh process for another port is not our tunnel', () => {
  const ps = '  400 ssh -R 80:localhost:3003 nokey@localhost.run';
  assert.equal(tunnelProcessFromPs(ps), false);
});

test('a pinggy tunnel counts as a running tunnel', () => {
  const ps = '  500 ssh -p 443 -o StrictHostKeyChecking=no -R0:localhost:3002 a.pinggy.io';
  assert.equal(tunnelProcessFromPs(ps), true);
  assert.equal(isTunnelCommand('ssh -p 443 -R0:localhost:3002 a.pinggy.io'), true);
});

test('a shell that mentions a tunnel is not a tunnel', () => {
  const ps = '  600 /bin/bash -c nohup ssh -p 443 -R0:localhost:3002 a.pinggy.io > log 2>&1 &';
  assert.equal(tunnelProcessFromPs(ps), false);
});

test('an ssh session for another service is not our tunnel', () => {
  assert.equal(isTunnelCommand('ssh -p 443 -R0:localhost:3002 git@example.com'), false);
});

// A server that stops answering must be called out, but only once, and only
// after it has been silent long enough that a restart cannot explain it.
test('a silent server is called out after the alert delay, once', () => {
  const start = 1_000_000;
  const down = [{ name: 'playtest_1', url: 'https://public.example', online: false }];
  const early = updateHealth({}, down, start, 180);
  assert.equal(early.servers[0].alert, false, 'a fresh failure is not an alert yet');
  assert.deepEqual(early.events, []);

  const late = updateHealth(early.state, down, start + 181_000, 180);
  assert.equal(late.servers[0].alert, true);
  assert.equal(late.servers[0].downSeconds, 181);
  assert.deepEqual(late.events.map((event) => event.kind), ['down'], 'one alert when the delay passes');

  const still = updateHealth(late.state, down, start + 400_000, 180);
  assert.deepEqual(still.events, [], 'the alert is not repeated every run');
  assert.equal(still.servers[0].alert, true, 'the server stays flagged while it is down');
});

test('a recovered server clears its timer and says so', () => {
  const start = 1_000_000;
  const down = [{ name: 'playtest_0', url: 'https://tunnel.example', online: false }];
  const was = updateHealth({}, down, start, 60);
  const up = updateHealth(was.state, [{ ...down[0], online: true }], start + 300_000, 60);
  assert.deepEqual(up.events.map((event) => event.kind), ['recovered']);
  assert.equal(up.servers[0].downSeconds, 0);
  assert.equal(up.servers[0].alert, false);
  assert.equal(up.state.playtest_0.downSince, null, 'the next outage starts a new timer');
});

test('the alert line names the server and the minutes', () => {
  assert.equal(
    describeEvent({ kind: 'down', name: 'playtest_1', downSeconds: 240 }),
    'ALERT: playtest_1 has not answered for 4 minutes',
  );
  assert.equal(
    describeEvent({ kind: 'recovered', name: 'playtest_0', downSeconds: 60 }),
    'RECOVERED: playtest_0 answers again after 1 minute',
  );
});
