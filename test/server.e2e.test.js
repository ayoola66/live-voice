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

const accountHeader = 'X-Config-Revision';
async function accountRevision() {
  const response = await fetch(base + '/api/config');
  await response.json();
  const token = response.headers.get(accountHeader);
  assert.ok(token);
  return token;
}
const accountRequest = (url, body, token) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type':'application/json', ...(token && { [accountHeader]: token }) },
  body: JSON.stringify(body),
});
async function post(url, body) {
  const token = url === '/api/config' || url === '/api/connect' ? await accountRevision() : undefined;
  return (await accountRequest(url, body, token)).json();
}
const readSettings = () => fetch(base + '/api/settings');
const sendSettings = (s, revision) => fetch(base + '/api/settings', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...(revision && { 'X-Settings-Revision': revision }) },
  body: JSON.stringify(s),
});
async function putSettings(s) {
  const current = await readSettings();
  await current.json();
  const response = await sendSettings(s, current.headers.get('X-Settings-Revision'));
  assert.equal(response.status, 200);
  return response.json();
}
const settings = (bursts) => ({ common: { engine: 'browser' }, tiktok: { bursts } });
const seen = (kind) => events.filter((e) => e.type === 'event' && e.kind === kind);
async function until(fn, ms, what) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await sleep(25); } assert.fail(`timed out waiting for ${what}`); }
const reset = async (bursts) => { await putSettings(settings(bursts)); await sleep(50); events.length = 0; };
const sawStatus = (state, owner) => events.some((e) => e.type === 'status' && e.state === state && e.owner === owner);
const setScenario = (scenario) => fs.writeFileSync(path.join(dir, 'provider.json'), JSON.stringify(scenario));

// Preloaded in the server process so the real routes, session and SSE code run against controlled provider replies.
function mockProviders(connectorPath) {
  const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require(connectorPath);
  const fs = require('node:fs');
  const path = require('node:path');
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const dir = process.env.STREAMSAY_DATA_DIR;
  const clock = path.join(dir, 'clock');
  const realNow = Date.now;
  Date.now = () => fs.existsSync(clock) ? Number(fs.readFileSync(clock, 'utf8')) : realNow();
  const scenario = () => JSON.parse(fs.readFileSync(path.join(dir, 'provider.json'), 'utf8'));
  const note = (step) => fs.appendFileSync(path.join(dir, 'provider-log'), step + '\n');
  const payload = (name, createTime) => ({ common: { createTime }, user: { userId: name, nickname: name }, content: name });
  TikTokLiveConnection.prototype.connect = async function () {
    const { clickedAt, delay = 0, late = false } = scenario();
    const cutoff = clickedAt - 30000;
    note('tiktok connecting');
    this.emit(WebcastEvent.CHAT, payload('old', String(cutoff - 1)));
    this.emit(WebcastEvent.CHAT, payload('unknown history', '0'));
    this.emit(WebcastEvent.CHAT, payload('at cutoff', String(cutoff)));
    this.emit(WebcastEvent.MEMBER, payload('recent join', String(Math.ceil(cutoff / 1000))));
    await wait(delay);
    this._connectState = 'CONNECTED';
    if (late) setTimeout(() => {
      this.emit(WebcastEvent.CHAT, payload('old socket callback', String(Date.now())));
      this.emit(WebcastEvent.STREAM_END);
      this.emit(ControlEvent.DISCONNECTED);
    }, 25);
    else setTimeout(() => {
      this.emit(WebcastEvent.SHARE, payload('pending share', String(Date.now())));
      note('tiktok share pending');
    }, 25);
    return { roomId: 'test' };
  };
  TikTokLiveConnection.prototype.disconnect = async function () {
    note('tiktok transport closing');
    await wait(500);
    this._connectState = 'DISCONNECTED';
    this.emit(WebcastEvent.CHAT, payload('closing socket callback', String(Date.now())));
    this.emit(ControlEvent.DISCONNECTED);
  };

  const fetchReal = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const request = new URL(url);
    if (request.hostname !== 'www.googleapis.com') return fetchReal(url, options);
    const signal = options.signal;
    const { clickedAt, delay = 0, holdPoll = false } = scenario();
    const method = request.pathname.split('/').at(-1);
    const json = (body) => Response.json(body);
    if (method === 'channels' && request.searchParams.get('part') === 'statistics') return json({ items: [{ statistics: { subscriberCount: '1' } }] });
    if (method === 'channels') {
      note('youtube lookup');
      await wait(delay); // Mimic an in-flight result that still resolves after cancellation.
      if (signal.aborted) note('youtube lookup aborted');
      return json({ items: [{ id: 'test-channel' }] });
    }
    if (method === 'search') return json({ items: [{ id: { videoId: 'test-video' } }] });
    if (method === 'videos') return json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'test-chat' } }] });
    note('youtube poll');
    if (scenario().failOnce) {
      fs.writeFileSync(path.join(dir, 'provider.json'), JSON.stringify({ clickedAt }));
      return Response.json({}, { status: 503 });
    }
    if (holdPoll) {
      await wait(350);
      if (signal.aborted) note('youtube poll aborted');
    }
    const item = (text, time) => ({ id: text, authorDetails: { channelId: 'channel-1' }, snippet: { type: 'textMessageEvent', displayMessage: text, publishedAt: new Date(time).toISOString() } });
    return json({
      items: [item('old', clickedAt - 30001), item('at cutoff', clickedAt - 30000), item('new', clickedAt + 5), item('new', clickedAt + 5)],
      nextPageToken: 'next',
      pollingIntervalMillis: 60_000,
    });
  };
}
const providerNoted = (step) => fs.existsSync(path.join(dir, 'provider-log')) && fs.readFileSync(path.join(dir, 'provider-log'), 'utf8').includes(step);

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamsay-test-'));
  const preload = path.join(dir, 'provider.cjs');
  fs.writeFileSync(preload, `(${mockProviders})(${JSON.stringify(require.resolve('tiktok-live-connector'))});`);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings({ shareWaitSec: 0.4, powerShareAt: 10, giftGatherSec: 0.5, rushRecipients: 3 })));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--require', preload, 'server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), STREAMSAY_DATA_DIR: dir } });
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
  const {version,appVersion} = await fetch(base + '/api/version').then(r => r.json());
  assert.equal(version, 11);
  assert.equal(appVersion, require('../package.json').version);
  assert.equal(appVersion, require('../package-lock.json').packages[''].version);
});

test('desktop launch skips a port denied by the OS and stops on unexpected errors', async t => {
  const { listenDesktop } = require('../lib/desktop.js');
  const attempts = [];
  t.mock.method(require('node:http').Server.prototype, 'listen', function (port, host) {
    attempts.push([port, host]);
    if (port === 3000) this.emit('error', Object.assign(new Error('Port denied'), { code: 'EACCES' }));
    else if (port === 3010) this.emit('error', Object.assign(new Error('Too many files'), { code: 'EMFILE' }));
    else this.emit('listening');
    return this;
  });
  assert.equal(await listenDesktop(() => {}, 3000), 3001);
  assert.deepEqual(attempts, [[3000, '127.0.0.1'], [3001, '127.0.0.1'], [3001, '::1']]);
  await assert.rejects(listenDesktop(() => {}, 3010), { code: 'EMFILE' });
});

test('desktop launch skips an occupied port and announces the address it serves', async () => {
  const occupied = net.createServer();
  await new Promise((resolve, reject) => occupied.listen(0, '127.0.0.1', resolve).once('error', reject));
  const first = occupied.address().port;
  const desktopData = fs.mkdtempSync(path.join(os.tmpdir(), 'streamsay-desktop-'));
  const readyFile = path.join(desktopData, 'url');
  fs.writeFileSync(path.join(desktopData, 'settings.json'), JSON.stringify(settings({})));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(first), STREAMSAY_DATA_DIR: desktopData, STREAMSAY_DESKTOP_LAUNCH: '1',
      STREAMSAY_NO_BROWSER: '1', STREAMSAY_READY_FILE: readyFile },
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  try {
    await until(() => fs.existsSync(readyFile) && fs.statSync(readyFile).size, 10000, 'the desktop address');
    const address = new URL(fs.readFileSync(readyFile, 'utf8'));
    assert.ok(Number(address.port) > first);
    const version = await fetch(new URL('/api/version', address)).then(r => r.json());
    assert.equal(version.appVersion, require('../package.json').version);
    assert.equal(occupied.address().port, first);
  } finally {
    child.kill();
    await exited;
    await new Promise(resolve => occupied.close(resolve));
    fs.rmSync(desktopData, { recursive: true, force: true });
  }
});

test('blank key fields and unrelated changes retain the local Euler key without returning it', async () => {
  await post('/api/config', { eulerApiKey: 'test-only' });
  for (const change of [{ eulerApiKey: '' }, { eulerApiKey: '  ' }, { youtubePollSeconds: 8 }]) {
    const result = await post('/api/config', change);
    assert.equal(result.has_eulerApiKey, true);
    assert.equal(Object.hasOwn(result, 'eulerApiKey'), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).eulerApiKey, 'test-only');
  }
});

test('first run supports exactly one writer per revision, even across tabs', async () => {
  const file = path.join(dir, 'settings.json');
  const before = fs.readFileSync(file);
  try {
    fs.unlinkSync(file);
    const first = await readSettings();
    assert.equal(await first.json(), null);
    const token = first.headers.get('X-Settings-Revision');
    assert.ok(token);
    const written = await sendSettings({ a: 1 }, token);
    assert.equal(written.status, 200);
    assert.equal((await sendSettings({ a: 2 }, token)).status, 409);
    assert.equal((await sendSettings({ a: 3 })).status, 428);
    assert.deepEqual(await (await readSettings()).json(), { a: 1 });
    assert.equal((await sendSettings({ a: 4 }, written.headers.get('X-Settings-Revision'))).status, 200);
  } finally { fs.writeFileSync(file, before); }
});

test('unreadable settings cannot be mistaken for a first run or overwritten', async () => {
  const file = path.join(dir, 'settings.json');
  const before = fs.readFileSync(file);
  const token = (await readSettings()).headers.get('X-Settings-Revision');
  try {
    for (const raw of ['{', 'null', '[]']) {
      fs.writeFileSync(file, raw);
      assert.equal((await readSettings()).status, 500);
      assert.equal((await sendSettings({}, token)).status, 500);
      assert.equal(fs.readFileSync(file, 'utf8'), raw);
    }
  } finally { fs.writeFileSync(file, before); }
});

test('Share button: one share is thanked once, after the wait, as a plain share', async () => {
  await reset({ shareWaitSec: 0.4, powerShareAt: 10 });
  const t0 = Date.now();
  await post('/api/simulate', { kind: 'share', platform: 'tiktok', owner: 'preview-tab' });
  await sleep(200);
  assert.equal(seen('share').length, 0, 'not spoken yet, still waiting');
  await until(() => seen('share').length === 1, 3000, 'the share');
  assert.ok(Date.now() - t0 >= 350, 'waited about the configured time');
  assert.equal(seen('share')[0].shares, 1);
  assert.equal(seen('share')[0].simulated, true);
  assert.equal(seen('share')[0].owner, 'preview-tab');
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

test('tapped-gift streak (Rose x3) is still thanked once, with the final count', { timeout: 8000 }, async () => {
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
  const file = path.join(dir, 'streamsay-private.log');
  await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('app: Event'), 2000, 'diagnostic batch');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /where does this go/);
  await putSettings(settings({ shareWaitSec: 5 }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).tiktok.bursts.shareWaitSec, 5);
  assert.ok(dir.startsWith(os.tmpdir()) && dir !== ROOT);
});

test('TikTok filters its startup batch before grouping and publishes connected before the newest activity', async () => {
  await reset({ shareWaitSec: 1 });
  await post('/api/config', { tiktokUsername: 'test' });
  const clickedAt = Date.now() - 2000;
  setScenario({ clickedAt });
  await post('/api/connect', { platform: 'tiktok', owner: 'tiktok-tab', startedAt: clickedAt });
  await until(() => seen('join').length === 1 && providerNoted('tiktok share pending'), 1500, 'live TikTok events');
  const ready = events.findIndex((e) => e.type === 'status' && e.state === 'connected' && e.owner === 'tiktok-tab');
  assert.ok(ready >= 0 && ready < events.indexOf(seen('chat')[0]));
  assert.deepEqual(seen('chat').map((e) => e.text), ['at cutoff']);
  assert.equal(seen('join')[0].user, 'recent join');
  assert.equal(seen('join')[0].owner, 'tiktok-tab');

  await post('/api/disconnect');
  await until(() => sawStatus('idle', null), 250, 'idle while the transport is still closing');
  await sleep(1100);
  assert.equal(seen('share').length, 0, 'pending grouped event canceled');
  assert.deepEqual(seen('chat').map((e) => e.text), ['at cutoff']);
});

test('a stopped TikTok connect cannot publish buffered or delayed events over its YouTube replacement', async () => {
  events.length = 0;
  const clickedAt = Date.now();
  setScenario({ clickedAt, delay: 250, late: true });
  await post('/api/connect', { platform: 'tiktok', owner: 'old-tab', startedAt: clickedAt });
  await until(() => sawStatus('connecting', 'old-tab'), 1000, 'old TikTok connecting');
  await post('/api/disconnect');
  await post('/api/config', { youtubeHandle: 'test', youtubeApiKey: 'fake-key' });
  setScenario({ clickedAt });
  await post('/api/connect', { platform: 'youtube', owner: 'new-tab', startedAt: clickedAt });
  await until(() => seen('chat').length === 2, 1500, 'filtered first YouTube poll');
  await sleep(850);
  assert.ok(sawStatus('connected', 'new-tab'));
  assert.ok(!sawStatus('connected', 'old-tab'));
  assert.deepEqual(seen('chat').map((e) => [e.platform, e.text]), [['youtube', 'at cutoff'], ['youtube', 'new']]);
  assert.equal(events.filter((e) => e.type === 'status').at(-1).owner, 'new-tab');
  await post('/api/disconnect');
});

test('YouTube retries a transient error and delivers each message ID once', async () => {
  events.length = 0;
  const clickedAt = Date.now();
  await post('/api/config', { youtubeHandle: 'test', youtubeApiKey: 'fake-key' });
  setScenario({ clickedAt, failOnce: true });
  await post('/api/connect', { platform: 'youtube', owner: 'retry', startedAt: clickedAt });
  await until(() => events.some((e) => e.type === 'pulse'), 5000, 'chat recovery');
  assert.ok(events.some((e) => e.entry?.category === 'Chat unavailable'));
  assert.deepEqual(seen('chat').map((e) => e.text), ['at cutoff', 'new']);
  assert.equal(seen('chat')[0].userId, 'channel-1');
  await post('/api/disconnect');
});

test('YouTube cancels an in-flight lookup and an in-flight chat poll when stopped', async () => {
  events.length = 0;
  const clickedAt = Date.now();
  setScenario({ clickedAt, delay: 300 });
  await post('/api/connect', { platform: 'youtube', owner: 'slow-lookup' });
  await until(() => sawStatus('connecting', 'slow-lookup'), 1000, 'YouTube lookup');
  await post('/api/disconnect');
  await until(() => providerNoted('youtube lookup aborted'), 1000, 'abort on the YouTube lookup');
  assert.ok(!sawStatus('connected', 'slow-lookup'));

  setScenario({ clickedAt, holdPoll: true });
  await post('/api/connect', { platform: 'youtube', owner: 'slow-poll' });
  await until(() => sawStatus('connected', 'slow-poll'), 1000, 'YouTube ready to poll');
  await post('/api/disconnect');
  await until(() => providerNoted('youtube poll aborted'), 1000, 'abort on the YouTube chat poll');
  assert.equal(seen('chat').length, 0);
  assert.equal(events.filter((e) => e.type === 'pulse').length, 0);
});

test('diagnostic history expires after five minutes while disk keeps only the category', async () => {
  const clock = path.join(dir, 'clock');
  const now = Date.now();
  const marker = 'Speaking: private viewer message';
  const getLogs = () => fetch(base + '/api/log').then((res) => res.json());
  try {
    fs.writeFileSync(clock, String(now));
    await post('/api/log', { level: 'info', src: 'private name', msg: marker });
    fs.writeFileSync(clock, String(now + 300_000));
    const history = await getLogs();
    assert.ok(history.some(entry => entry.msg === 'Speaking' && entry.t === now));
    assert.doesNotMatch(JSON.stringify(history), /private viewer|private name/);
    assert.doesNotMatch(JSON.stringify(events.filter(e => e.type === 'log')), /private viewer|private name/);

    fs.writeFileSync(clock, String(now + 300_001));
    assert.ok(!(await getLogs()).some((entry) => entry.msg === 'Speaking' && entry.t === now));
    const disk = () => fs.readFileSync(path.join(dir, 'streamsay-private.log'), 'utf8');
    await until(() => disk().includes('app: Speaking'), 2000, 'safe disk entry');
    assert.doesNotMatch(disk(), /private viewer|private name/);
  } finally {
    fs.rmSync(clock, { force: true });
  }
});

test('disk rotates during the session and clear removes pending and written entries', async () => {
  const file = path.join(dir, 'streamsay-private.log');
  const legacy = ['streamsay.log', 'livevoice.log'].map(name => path.join(dir, name));
  for (const name of legacy) fs.writeFileSync(name, 'legacy placeholder');
  fs.writeFileSync(file, 'x'.repeat(2_000_000));
  await post('/api/log', { msg: 'Playing sound: tester' });
  await until(() => fs.statSync(file).size < 2_000_000 && fs.readFileSync(file, 'utf8').includes('Playing sound'), 2000, 'log rotation');
  await post('/api/log', { msg: 'Muted' });
  assert.ok((await fetch(base + '/api/log', { method: 'DELETE' })).ok);
  await post('/api/log', { msg: 'Unmuted' });
  await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Unmuted'), 2000, 'post-clear log');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Playing sound|Muted/);
  for (const name of legacy) assert.equal(fs.readFileSync(name, 'utf8'), 'legacy placeholder');
  assert.deepEqual((await fetch(base + '/api/log').then((r) => r.json())).map((e) => e.category), ['Unmuted']);
});

test('the local page restricts scripts and accepts only its own origin for browser saves', async () => {
  const page = await fetch(base);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const [origin, status] of [[base, 200], ['https://example.org', 403]]) {
    const result = await fetch(base + '/api/config', { method: 'POST',
      headers: { origin, [accountHeader]: await accountRevision(), 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(result.status, status);
  }
});

test('idle reminders accept only whole minutes from 2 to 60 and bounded text', () => {
  const { validSettings } = require('../lib/validation');
  const valid = (minutes, message = 'Tap and share!') =>
    validSettings({ tiktok: { reminder: { enabled: true, minutes, message } } });
  for (const n of [2, 5, 6, 60]) assert.equal(valid(n), true);
  for (const n of [1, 2.5, 61, '5', null]) assert.equal(valid(n), false);
  assert.equal(valid(2, 'x'.repeat(140)), true);
  assert.equal(valid(2, 'x'.repeat(141)), false);
});

test('older long reminders stay readable, but new messages stop at 140 characters', async () => {
  const file = path.join(dir, 'settings.json');
  const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const reminder = { enabled: true, minutes: 2, message: 'a'.repeat(200) };
  try {
    fs.writeFileSync(file, JSON.stringify({tiktok:{reminder}}));
    const saved = await readSettings();
    assert.equal((await saved.json()).tiktok.reminder.message, reminder.message);
    const token = saved.headers.get('X-Settings-Revision');
    reminder.message = 'b'.repeat(141);
    assert.equal((await sendSettings({tiktok:{reminder}}, token)).status, 400);
    reminder.message = 'b'.repeat(140);
    assert.equal((await sendSettings({tiktok:{reminder}}, token)).status, 200);
  } finally {
    if (previous) fs.writeFileSync(file, previous);
    else fs.rmSync(file, {force:true});
  }
});

test('invalid settings and unknown platform cannot overwrite local preferences', async () => {
  const before = await readSettings();
  const token = before.headers.get('X-Settings-Revision');
  for (const invalid of [{ common: { vol: 3 } }, { schemaVersion: 900 }, { tiktok: { tiers: [null] } }]) {
    assert.equal((await sendSettings(invalid, token)).status, 400);
  }
  assert.deepEqual(await (await readSettings()).json(), await before.json());
  const response = await fetch(base + '/api/config', {method:'POST', headers:{[accountHeader]:await accountRevision(),'Content-Type':'application/json'}, body:JSON.stringify({platform:'unknown'})});
  assert.equal(response.status, 400);
});

test('a platform change refuses conflicting account data without exposing a stack trace', async () => {
  const file = path.join(dir, 'config.json');
  const old = fs.readFileSync(file);
  const platform = JSON.parse(old).platform === 'youtube' ? 'tiktok' : 'youtube';
  try {
    fs.writeFileSync(file, '{');
    const result = await post('/api/connect', {platform});
    assert.match(result.error, /^Cannot save the platform/);
    assert.equal(fs.readFileSync(file,'utf8'), '{');
  } finally { fs.writeFileSync(file,old); }
});

test('account revisions guard simultaneous edits, credential replacements and platform changes', async () => {
  const first = await accountRevision();
  const stale = await accountRevision();
  assert.equal(first, stale);
  const winner = await accountRequest('/api/config', { tiktokUsername: 'first', eulerApiKey: 'synthetic-first' }, first);
  assert.equal(winner.status, 200);
  assert.doesNotMatch(await winner.text(), /synthetic-first/);
  const second = winner.headers.get(accountHeader);
  assert.notEqual(second, first);
  assert.equal(second, await accountRevision());
  const updated = await accountRequest('/api/config', { eulerApiKey: 'synthetic-second' }, second);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.get(accountHeader), second);
  const file = path.join(dir, 'config.json');
  const saved = fs.readFileSync(file, 'utf8');
  assert.equal(JSON.parse(saved).eulerApiKey, 'synthetic-second');
  const platform = JSON.parse(saved).platform === 'tiktok' ? 'youtube' : 'tiktok';
  for (const [route, changes] of [
    ['/api/config', {tiktokUsername: 'stale'}], ['/api/config', {eulerApiKey: 'stale'}],
    ['/api/config', {platform}], ['/api/connect', {platform}],
  ]) {
    assert.equal((await accountRequest(route, changes)).status, 428);
    const conflict = await accountRequest(route, changes, second);
    assert.equal(conflict.status, 409);
    assert.match((await conflict.json()).error, /changed elsewhere/);
    assert.equal(fs.readFileSync(file, 'utf8'), saved);
  }
});
