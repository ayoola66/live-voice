'use strict';
// Starts the real server (on a spare port, in a temporary folder so your settings are never touched),
// listens to the same event stream the page listens to, and presses the Test buttons over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

let server, base, dir, events = [], abort;

const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const putSettings = (s) => fetch(base + '/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }).then((r) => r.json());
const settings = (bursts) => ({ common: { engine: 'browser' }, tiktok: { bursts } });
const seen = (kind) => events.filter((e) => e.type === 'event' && e.kind === kind);
async function until(fn, ms, what) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await sleep(25); } assert.fail(`timed out waiting for ${what}`); }
const reset = async (bursts) => { await putSettings(settings(bursts)); await sleep(50); events.length = 0; };

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamsay-test-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings({ shareWaitSec: 0.4, powerShareAt: 10, giftGatherSec: 0.5, rushRecipients: 3 })));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), STREAMSAY_DATA_DIR: dir } });
  let out = '';
  server.stdout.on('data', (d) => { out += d; }); server.stderr.on('data', (d) => { out += d; });
  await until(() => /StreamSay running/.test(out), 10000, 'the server to start');
  abort = new AbortController();
  const res = await fetch(base + '/events', { signal: abort.signal });
  (async () => { // read the event stream the way the page does
    const dec = new TextDecoder(); let buf = '';
    try { for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 2); try { events.push(JSON.parse(line)); } catch {} } } } catch {}
  })();
});
test.after(() => { abort?.abort(); server?.kill(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

test('server reports the version the page needs', async () => {
  assert.equal((await fetch(base + '/api/version').then((r) => r.json())).version, 7);
});

test('Share button: one share is thanked once, after the wait, as a plain share', async () => {
  await reset({ shareWaitSec: 0.4, powerShareAt: 10 });
  const t0 = Date.now();
  await post('/api/simulate', { kind: 'share', platform: 'tiktok' });
  await sleep(200);
  assert.equal(seen('share').length, 0, 'not spoken yet, still waiting');
  await until(() => seen('share').length === 1, 3000, 'the share');
  assert.ok(Date.now() - t0 >= 350, 'waited about the configured time');
  assert.equal(seen('share')[0].shares, 1);
  assert.equal(seen('powershare').length, 0);
});

test('Power share button: 14 shares in about 2 seconds become exactly one powershare event', async () => {
  await reset({ shareWaitSec: 0.4, powerShareAt: 10 });
  await post('/api/simulate', { kind: 'powershare', platform: 'tiktok' });
  await until(() => seen('powershare').length >= 1, 4000, 'the power share');
  await sleep(1200); // nothing else should follow
  assert.equal(seen('powershare').length, 1);
  assert.equal(seen('powershare')[0].shares, 14);
  assert.equal(seen('powershare')[0].user, 'Ada');
  assert.equal(seen('share').length, 0, 'the individual shares were not spoken');
});

test('a power share below the threshold stays a plain share (threshold changed live in settings)', async () => {
  await reset({ shareWaitSec: 0.3, powerShareAt: 20 });
  await post('/api/simulate', { kind: 'powershare', count: 14, platform: 'tiktok' });
  await until(() => seen('share').length === 1, 4000, 'one plain share');
  assert.equal(seen('share')[0].shares, 14);
  assert.equal(seen('powershare').length, 0);
});

test('Gift rush button: the host and 3 guests get one rush event, not 4 thank-yous', async () => {
  await reset({ giftGatherSec: 0.5, rushRecipients: 3 });
  await post('/api/simulate', { kind: 'rush', platform: 'tiktok' });
  await until(() => seen('rush').length >= 1, 4000, 'the gift rush');
  await sleep(800);
  assert.equal(seen('rush').length, 1);
  assert.equal(seen('gift').length, 0, 'the individual gifts were not spoken');
  const r = seen('rush')[0];
  assert.deepEqual([r.user, r.recipients, r.count, r.total, r.giftName], ['Ada', 4, 4, 4, 'Rose']);
});

test('raising "gift rush from" in settings takes effect straight away: 4 people is then 4 plain gifts, each saying who got it', async () => {
  await reset({ giftGatherSec: 0.4, rushRecipients: 5 });
  await post('/api/simulate', { kind: 'rush', platform: 'tiktok' });
  await until(() => seen('gift').length === 4, 4000, 'four gifts');
  assert.equal(seen('rush').length, 0);
  assert.deepEqual(seen('gift').map((g) => g.to), ['', 'Maria', 'Chidi', 'Lena']);
});

test('tapped-gift streak (Rose x3) is still thanked once, with the final count', async () => {
  await reset({ giftGatherSec: 0.3, rushRecipients: 3 });
  await post('/api/simulate', { kind: 'gift-streak', giftName: 'Rose' });
  await until(() => seen('gift').length >= 1, 7000, 'the streak thank-you');
  await sleep(600);
  assert.equal(seen('gift').length, 1);
  assert.equal(seen('gift')[0].count, 3);
});

test('other Test buttons still work as before (chat, join, follow, like, gift with a given value)', async () => {
  await reset({});
  for (const kind of ['chat', 'join', 'follow', 'like']) await post('/api/simulate', { kind, platform: 'tiktok' });
  await post('/api/simulate', { kind: 'gift', platform: 'tiktok', giftName: 'Galaxy', total: 1000 });
  await until(() => ['chat', 'join', 'follow', 'like', 'gift'].every((k) => seen(k).length === 1), 2000, 'the five events');
  assert.equal(seen('gift')[0].total, 1000);
});

// The test server must keep its files in the temporary folder. (Comparing your real files before and after would be
// wrong: if you are running StreamSay yourself, your own live changes them while the tests run.)
test('the test server wrote its log and settings in the temporary folder, not next to server.js', async () => {
  await post('/api/log', { level: 'info', src: 'test', msg: 'where does this go' });
  assert.ok(fs.existsSync(path.join(dir, 'streamsay.log')), 'log is in the temp folder');
  assert.match(fs.readFileSync(path.join(dir, 'streamsay.log'), 'utf8'), /where does this go/);
  await putSettings(settings({ shareWaitSec: 5 }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).tiktok.bursts.shareWaitSec, 5);
  assert.ok(dir.startsWith(os.tmpdir()) && dir !== ROOT);
});
