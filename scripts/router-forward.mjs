#!/usr/bin/env node
// Re-point the router's "voxel-fps" port forward at the live WAN interface.
// The TW-EAV510 edit form disables the Interface dropdown, so the rule has to be
// removed and re-added. Usage: node scripts/router-forward.mjs [--dry-run]
const ROUTER = process.env.ROUTER_URL || 'http://192.168.0.254';
const AUTH = 'Basic ' + Buffer.from(process.env.ROUTER_AUTH || 'admin:admin').toString('base64');
const LAN_IP = process.env.LAN_IP || '192.168.0.101';
const PORT = Number(process.env.GAME_PORT || 3333);
const WAN_IF = process.env.WAN_IF || 'eth4.1';
const NAME = 'voxel-fps';
const dry = process.argv.includes('--dry-run');

const get = async (path) => {
  const r = await fetch(ROUTER + path, { headers: { authorization: AUTH } });
  return { status: r.status, text: await r.text() };
};

const strip = (s) => s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/[ \t]+/g, ' ');

const rows = async () => {
  const { text } = await get('/scvrtsrv.cmd?action=view');
  const key = /sessionKey=(\d+)/.exec(text)?.[1];
  const rule = /name='rml' value="([^"]+)"/.exec(text)?.[1];
  return { key, rule, text };
};

const main = async () => {
  const before = await rows();
  console.log('current rule:', before.rule ?? '(none)', ' sessionKey:', before.key);
  if (before.rule) {
    const ifName = before.rule.split('|')[6];
    console.log('rule WAN interface:', ifName);
    if (ifName === WAN_IF && !process.argv.includes('--force')) {
      return console.log(`already bound to ${WAN_IF} — nothing to do`);
    }
  }

  const removePath = `/scvrtsrv.cmd?action=remove&rmLst=${encodeURIComponent(before.rule + ',')}&sessionKey=${before.key}`;
  const addQs = [
    'action=add',
    `srvName=${encodeURIComponent(NAME)}`,
    `dstWanIf=${WAN_IF}`,
    `srvAddr=${LAN_IP}`,
    'days=128',
    'startTime=00%3A00',
    'endTime=00%3A00',
    'groupIdx=0',
    `proto=1,`,
    `eStart=${PORT},`,
    `eEnd=${PORT},`,
    `iStart=${PORT},`,
    `iEnd=${PORT},`,
    'protoNum=,',
  ].join('&');

  if (dry) {
    if (before.rule) console.log('would GET', ROUTER + removePath);
    console.log('would GET', ROUTER + `/scvrtsrv.cmd?${addQs}&sessionKey=<fresh>`);
    return;
  }

  if (before.rule) {
    const rm = await get(removePath);
    console.log('remove ->', rm.status, /Invalid Session Key/.test(rm.text) ? 'INVALID KEY' : 'ok');
  }

  // the router issues a new sessionKey after every change, so re-read it now
  const fresh = await rows();
  const addPath = `/scvrtsrv.cmd?${addQs}&sessionKey=${fresh.key}`;
  const add = await get(addPath);
  console.log('add ->', add.status, strip(add.text).includes('Invalid Session Key') ? 'INVALID KEY' : 'ok');

  const after = await rows();
  console.log('result rule:', after.rule ?? '(none)');
  const ok = after.rule && after.rule.split('|')[6] === WAN_IF;
  console.log(ok ? `OK: bound to ${WAN_IF}` : 'MISMATCH: still not on ' + WAN_IF);
  process.exit(ok ? 0 : 1);
};

main().catch((e) => { console.error('ERR', e.message); process.exit(2); });
