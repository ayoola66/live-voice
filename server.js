// StreamSay: reads out joins, gifts, follows etc. from your TikTok or YouTube live.
// Run: bun run start   then open http://localhost:3000
const express = require('express');
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('node:timers/promises');
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require('tiktok-live-connector');
const { EventFlow } = require('./lib/flow');

// Your settings, keys, log and sounds live next to this file. Tests point this somewhere else so they never touch yours.
// LIVEVOICE_DATA_DIR is the old name of this setting (the app used to be called LiveVoice); still honoured.
const DATA_DIR = process.env.STREAMSAY_DATA_DIR || process.env.LIVEVOICE_DATA_DIR || __dirname;
fs.mkdirSync(DATA_DIR, { recursive: true });
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const DEFAULTS = {
  platform: 'tiktok',
  tiktokUsername: '',
  youtubeHandle: '',
  youtubeApiKey: '',
  eulerApiKey: '',
  youtubePollSeconds: 8,
};
const SECRET_KEYS = ['youtubeApiKey', 'eulerApiKey'];

function loadConfig() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}
let config = loadConfig();
const saveConfig = () => fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
const publicConfig = () => {
  const c = { ...config };
  for (const k of SECRET_KEYS) { c['has_' + k] = !!c[k]; delete c[k]; }
  return c;
};

// ---- browser push (Server-Sent Events) ----
const clients = new Set();
let status = { state: 'idle', platform: null, message: 'Not connected', owner: null };
function push(type, data) {
  const line = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  for (const res of clients) res.write(line);
}
function setStatus(state, platform, message, owner = null) {
  status = { state, platform, message, owner };
  console.log(`[${platform || '-'}] ${state}: ${message}`);
  push('status', status);
  log(state === 'error' ? 'error' : state === 'connected' ? 'ok' : 'info', platform || 'app', message);
}

// ---- Log: recent entries in memory and diagnostic history in streamsay.log ----
const LOG_PATH = path.join(DATA_DIR, 'streamsay.log');
const LOG_LEVELS = ['ok', 'info', 'skip', 'warn', 'error'];
const LOG_WINDOW_MS = 5 * 60_000;
const LOG_ENTRY_LIMIT = 5_000;
try { if (fs.statSync(LOG_PATH).size > 2_000_000) fs.truncateSync(LOG_PATH); } catch {}
const logs = [];
let logId = 0;
function pruneLogs(now) {
  let drop = Math.max(0, logs.length - LOG_ENTRY_LIMIT);
  while (drop < logs.length && logs[drop].t < now - LOG_WINDOW_MS) drop++;
  if (drop) logs.splice(0, drop);
}
function log(level, src, msg) {
  const entry = { id: ++logId, t: Date.now(), level: LOG_LEVELS.includes(level) ? level : 'info', src: String(src).slice(0, 20), msg: String(msg).slice(0, 600) };
  logs.push(entry);
  pruneLogs(entry.t);
  try { fs.appendFileSync(LOG_PATH, `${new Date(entry.t).toISOString()} [${entry.level}] ${entry.src}: ${entry.msg}\n`); } catch {}
  push('log', { entry });
}

// ---- Settings (what to say, sounds, voice, per platform): saved on disk, not only in the browser ----
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); } catch { return null; }
}
// The waiting times for shares and gifts (Messages > Shares and gift rushes). Read from settings.json, at most once a second.
let burstCache = { at: 0, value: {} };
function burstSettings() {
  if (Date.now() - burstCache.at > 1000) burstCache = { at: Date.now(), value: loadSettings()?.tiktok?.bursts || {} };
  return burstCache.value;
}
function saveSettings(s) {
  const tmp = SETTINGS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, SETTINGS_PATH); // never leave a half-written file
}
// ---- TikTok gift catalog: only available while a live is running, so it is cached on disk ----
const GIFT_CACHE_PATH = path.join(DATA_DIR, 'gifts-cache.json');
function loadGiftCatalog() {
  try { return JSON.parse(fs.readFileSync(GIFT_CACHE_PATH, 'utf8')); } catch { return []; }
}
function saveGiftCatalog(list) {
  if (!Array.isArray(list) || !list.length) return;
  const gifts = list.filter((g) => g?.name).map((g) => ({ name: String(g.name), diamonds: Number(g.diamond_count) || 0 }));
  if (!gifts.length) return;
  fs.writeFileSync(GIFT_CACHE_PATH, JSON.stringify(gifts));
  push('gifts', { gifts });
}

// Every platform is reduced to this one event shape.
function emit(platform, kind, user, extra = {}) {
  push('event', { platform, kind, user: user || '', ...extra });
}

// The waiting-and-grouping rules (tapped-gift streaks, power shares, gift rushes, gift-before-comment order)
// live in lib/flow.js, where they are tested. It calls emit() when something is ready to be spoken.
const HISTORY_WINDOW_MS = 30_000;
let currentSession = null;

function ownerToken(value) {
  return typeof value === 'string' && value.length <= 128 ? value || null : null;
}

function stopSession(closeConnection = true) {
  const session = currentSession;
  currentSession = null;
  if (!session) return;
  session.abort.abort();
  session.flow?.clear();
  if (closeConnection && session.connection?.isConnected) closeTikTok(session.connection);
}

function closeTikTok(connection) {
  void connection.disconnect().catch(() => {});
}

function endSession(session, state, message, closeConnection = true) {
  if (currentSession !== session) return;
  stopSession(closeConnection);
  setStatus(state, session.platform, message, session.owner);
}

function markConnected(session, message) {
  setStatus('connected', session.platform, message, session.owner);
  session.ready = true;
}

function emitLive(session, kind, user, extra) {
  if (currentSession === session && session.ready) emit(session.platform, kind, user, { ...extra, owner: session.owner });
}

function tiktokTime(event) {
  const value = Number(event.common?.createTime || event.createTime);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? value * 1000 : value;
}

// ---- TikTok (unofficial: reverse-engineered connection via tiktok-live-connector) ----
async function connectTikTok(session) {
  const username = config.tiktokUsername.replace(/^@/, '').trim();
  if (!username) return endSession(session, 'error', 'Type your TikTok username under Accounts first.');
  setStatus('connecting', 'tiktok', `Connecting to @${username}...`, session.owner);
  try {
    const conn = session.connection = new TikTokLiveConnection(username, {
      signApiKey: config.eulerApiKey || undefined,
      // The signer supplies the initial batch before the websocket connects.
      processInitialData: true,
      // The full gift list uses Euler's paid route. Live gift messages already include names.
      enableExtendedGiftInfo: false,
    });
    const send = (kind, user, extra) => emitLive(session, kind, user, extra);
    const flow = session.flow = new EventFlow({
      emit: send,
      log,
      opts: () => ({ ...burstSettings(), host: username }),
    });
    const startup = [];
    const onActivity = (event, handle) => conn.on(event, (d) => {
      if (currentSession !== session) return;
      const timestamp = tiktokTime(d);
      if (timestamp === null ? !session.ready : timestamp < session.cutoff) return;
      if (session.ready) handle(d);
      else startup.push(() => handle(d));
    });
    const name = (d) => d.user?.nickname || d.user?.uniqueId;
    onActivity(WebcastEvent.MEMBER, (d) => send('join', name(d)));
    onActivity(WebcastEvent.FOLLOW, (d) => send('follow', name(d)));
    onActivity(WebcastEvent.SHARE, (d) => flow.share(d, name));
    onActivity(WebcastEvent.LIKE, (d) => send('like', name(d), { count: d.count ?? d.likeCount }));
    let emptyChatWarned = 0;
    onActivity(WebcastEvent.CHAT, (d) => {
      const text = d.content ?? d.comment ?? '';
      if (!text && emptyChatWarned++ < 3) log('warn', 'tiktok', `A chat message arrived with no text. Fields received: ${Object.keys(d).join(', ')}`);
      flow.chat(d, name, text);
    });
    onActivity(WebcastEvent.GIFT, (d) => flow.gift(d, name));
    conn.on(WebcastEvent.STREAM_END, () => {
      if (session.ready) endSession(session, 'idle', 'The live has ended', false);
    });
    conn.on(ControlEvent.DISCONNECTED, () => endSession(session, 'idle', 'Disconnected'));
    conn.on(ControlEvent.ERROR, (e) => {
      if (currentSession === session) log('error', 'tiktok', `TikTok connection error: ${e?.info || e?.message || e}`);
    });

    const state = await conn.connect();
    // The connector cannot abort a sign request. Close any socket it opens after Stop or a replacement.
    if (currentSession !== session) return closeTikTok(conn);
    // Tell the flow who the host is by number too, so a gift to the host is never counted as a second person (shape not guaranteed, so try each name)
    const owner = state.roomInfo?.owner || {};
    flow.learnHost([owner.id_str, owner.user_id, owner.id, owner.userId, state.roomInfo?.owner_user_id_str, state.roomInfo?.owner_user_id, state.roomInfo?.ownerUserId]);
    markConnected(session, `Connected to @${username} (room ${state.roomId})`);
    for (const handle of startup) handle();
    startup.length = 0;
    saveGiftCatalog(conn.availableGifts);
  } catch (err) {
    const n = err?.name || '';
    const msg = /Offline/i.test(n) ? `@${username} is not live right now. Go live first, then connect.`
      : /Business plan|PremiumFeature/i.test(`${n} ${err?.message}`) ? 'That step needs a paid Euler Stream plan. Try Connect again; if it keeps happening, remove the Euler key under Accounts.'
      : /RateLimit/i.test(n) ? 'Rate limited by the signing service. Wait a few minutes, or add a free Euler Stream API key under Accounts.'
      : `Could not connect: ${err?.message || n}`;
    endSession(session, 'error', msg);
  }
}

// ---- YouTube (official YouTube Data API v3) ----
async function connectYouTube(session) {
  const { signal } = session.abort;
  const key = config.youtubeApiKey;
  const handle = '@' + config.youtubeHandle.replace(/^@/, '').trim();
  if (handle === '@') return endSession(session, 'error', 'Type your YouTube handle under Accounts first.');
  if (!key) return endSession(session, 'error', 'Add your YouTube API key under Accounts first.');
  setStatus('connecting', 'youtube', `Looking for a live stream on ${handle}...`, session.owner);
  async function yt(pathname, params) {
    signal.throwIfAborted();
    const url = new URL('https://www.googleapis.com/youtube/v3/' + pathname);
    for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v);
    const res = await fetch(url, { signal });
    const body = await res.json();
    signal.throwIfAborted();
    if (!res.ok) {
      const reason = body?.error?.errors?.[0]?.reason || '';
      throw Object.assign(new Error(body?.error?.message || res.statusText), { reason });
    }
    return body;
  }
  const send = (kind, user, extra) => emitLive(session, kind, user, extra);
  try {
    const ch = await yt('channels', { part: 'id', forHandle: handle });
    const channelId = ch.items?.[0]?.id;
    if (!channelId) throw new Error(`Channel ${handle} not found`);
    const search = await yt('search', { part: 'id', channelId, eventType: 'live', type: 'video', maxResults: 1 });
    const videoId = search.items?.[0]?.id?.videoId;
    if (!videoId) throw new Error(`${handle} is not live right now. Go live first, then connect.`);
    const vid = await yt('videos', { part: 'liveStreamingDetails,snippet', id: videoId });
    const liveChatId = vid.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
    if (!liveChatId) throw new Error('This live stream has no active chat.');
    const title = vid.items?.[0]?.snippet?.title;
    markConnected(session, `Connected to ${handle} live chat${title ? ` ("${title}")` : ''}`);

    let pageToken = '';
    let polls = 0, seen = 0, history = 0;
    let lastLogged = 0;
    // YouTube does not report subscribers in chat, so watch the channel's subscriber count (1 quota unit per check).
    let subs = null, lastSubCheck = Date.now(), subsWarned = false;
    const readSubs = async () => {
      const st = (await yt('channels', { part: 'statistics', id: channelId })).items?.[0]?.statistics;
      if (!st || st.hiddenSubscriberCount) { if (!subsWarned) log('warn', 'youtube', 'This channel hides its subscriber count, so subscribe announcements are not possible.'); subsWarned = true; return null; }
      return Number(st.subscriberCount);
    };
    try { subs = await readSubs(); if (subs !== null) log('info', 'youtube', `Watching subscriber count (now ${subs}) to announce new subscribers.`); }
    catch (err) {
      signal.throwIfAborted();
      log('warn', 'youtube', `Could not read the subscriber count: ${err.message}`);
    }
    while (!signal.aborted) {
      const params = { part: 'snippet,authorDetails', liveChatId, maxResults: 200 };
      if (pageToken) params.pageToken = pageToken;
      const page = await yt('liveChat/messages', params);
      pageToken = page.nextPageToken;
      for (const item of page.items || []) {
        if (!(Date.parse(item.snippet?.publishedAt) >= session.cutoff)) {
          history++;
          continue;
        }
        seen++;
        handleYouTubeMessage(item, send);
      }
      if (polls === 0) log('info', 'youtube', `First chat check done: ${history} older chat messages skipped, now listening for new ones.`);
      polls++;
      if (seen !== lastLogged) { log('info', 'youtube', `${seen - lastLogged} new chat item${seen - lastLogged === 1 ? '' : 's'} received (${seen} since connecting)`); lastLogged = seen; }
      const wait = Math.max(page.pollingIntervalMillis || 0, config.youtubePollSeconds * 1000);
      // Heartbeat: proves the connection is alive even when the chat is quiet.
      push('pulse', { platform: 'youtube', polls, seen, history, waitMs: wait, at: Date.now() });
      if (subs !== null && Date.now() - lastSubCheck >= 30000) {
        lastSubCheck = Date.now();
        try {
          const now = await readSubs();
          if (now !== null && now > subs) { log('ok', 'youtube', `Subscriber count went from ${subs} to ${now}`); send('subscribe', '', { count: now - subs }); }
          if (now !== null) subs = now;
        } catch (err) {
          signal.throwIfAborted();
          log('warn', 'youtube', `Subscriber count check failed: ${err.message}`);
        }
      }
      await sleep(wait, undefined, { signal });
    }
  } catch (err) {
    if (signal.aborted) return;
    const msg = err.reason === 'quotaExceeded' ? 'YouTube daily API quota used up. It resets at midnight Pacific time.'
      : err.reason === 'liveChatEnded' ? 'The live has ended'
      : err.message;
    endSession(session, err.reason === 'liveChatEnded' ? 'idle' : 'error', msg);
  }
}
function handleYouTubeMessage(m, send) {
  const s = m.snippet || {};
  const user = m.authorDetails?.displayName;
  switch (s.type) {
    case 'textMessageEvent': return send('chat', user, { text: s.displayMessage });
    case 'superChatEvent':
      return send('gift', user, { giftName: `a ${s.superChatDetails?.amountDisplayString} Super Chat`, count: 1, total: Number(s.superChatDetails?.amountMicros) / 1e6 || 0, text: s.superChatDetails?.userComment });
    case 'superStickerEvent':
      return send('gift', user, { giftName: `a ${s.superStickerDetails?.amountDisplayString} Super Sticker`, count: 1, total: Number(s.superStickerDetails?.amountMicros) / 1e6 || 0 });
    case 'newSponsorEvent': return send('follow', user, { member: true });
    case 'memberMilestoneChatEvent': return send('follow', user, { member: true });
    case 'membershipGiftingEvent':
      return send('gift', user, { giftName: 'gifted memberships', count: s.membershipGiftingDetails?.giftMembershipsCount || 1 });
  }
}

// ---- HTTP ----
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: 'status', ...status })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
app.get('/api/config', (req, res) => res.json(publicConfig()));
app.post('/api/config', (req, res) => {
  for (const k of Object.keys(DEFAULTS)) {
    if (!(k in req.body)) continue;
    if (SECRET_KEYS.includes(k) && req.body[k] === '') continue; // blank = keep saved key
    config[k] = req.body[k];
  }
  config.youtubePollSeconds = Math.min(60, Math.max(3, Number(config.youtubePollSeconds) || 8));
  saveConfig();
  res.json(publicConfig());
});
// The page checks this number. Raise it (here and in app.js) whenever the page starts needing newer server code.
const SERVER_VERSION = 8;
app.get('/api/version', (req, res) => res.json({ version: SERVER_VERSION }));
app.get('/api/settings', (req, res) => res.json(loadSettings()));
app.put('/api/settings', (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Settings must be an object.' });
  try { saveSettings(req.body); burstCache.at = 0; res.json({ ok: true, at: Date.now() }); }
  catch (err) { log('error', 'app', `Could not save settings.json: ${err.message}`); res.status(500).json({ error: err.message }); }
});
app.get('/api/log', (req, res) => {
  pruneLogs(Date.now());
  res.json(logs);
});
app.post('/api/log', (req, res) => { log(req.body?.level, req.body?.src || 'app', req.body?.msg || ''); res.json({ ok: true }); });
app.delete('/api/log', (req, res) => { logs.length = 0; push('logcleared', {}); res.json({ ok: true }); });
app.post('/api/connect', (req, res) => {
  const receivedAt = Date.now();
  const requestedAt = req.body.startedAt;
  const startedAt = Number.isFinite(requestedAt) && requestedAt > 0 ? Math.min(receivedAt, requestedAt) : receivedAt;
  const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
  config.platform = platform;
  saveConfig();
  stopSession();
  const session = currentSession = { platform, owner: ownerToken(req.body.owner), cutoff: startedAt - HISTORY_WINDOW_MS, ready: false, abort: new AbortController() };
  res.json({ ok: true });
  if (platform === 'youtube') void connectYouTube(session);
  else void connectTikTok(session);
});
app.post('/api/disconnect', (req, res) => {
  stopSession();
  setStatus('idle', null, 'Not connected');
  res.json({ ok: true });
});
// ---- Sound effects: your own audio files, kept in the sounds/ folder ----
const SOUND_DIR = path.join(DATA_DIR, 'sounds');
fs.mkdirSync(SOUND_DIR, { recursive: true });
const SOUND_FILE = /^[^.].*\.(mp3|wav|ogg|m4a|aac|flac|webm)$/i;
const safeSoundName = (n) => path.basename(String(n || '')).replace(/[^\w.\- ()]/g, '_');
app.use('/sounds', express.static(SOUND_DIR));
app.get('/api/sounds', (req, res) => res.json(fs.readdirSync(SOUND_DIR).filter((f) => SOUND_FILE.test(f)).sort()));
app.get('/api/gifts', (req, res) => res.json(loadGiftCatalog()));
app.post('/api/sounds', express.raw({ type: () => true, limit: '10mb' }), (req, res) => {
  const name = safeSoundName(req.query.name);
  if (!SOUND_FILE.test(name)) return res.status(400).json({ error: 'Use an mp3, wav, ogg, m4a, aac, flac or webm file.' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The file was empty.' });
  const { name: base, ext } = path.parse(name);
  let finalName = name, i = 1;
  while (fs.existsSync(path.join(SOUND_DIR, finalName))) finalName = `${base} (${i++})${ext}`;
  fs.writeFileSync(path.join(SOUND_DIR, finalName), req.body);
  res.json({ name: finalName });
});
app.delete('/api/sounds/:name', (req, res) => {
  const file = path.join(SOUND_DIR, safeSoundName(req.params.name));
  if (SOUND_FILE.test(path.basename(file)) && fs.existsSync(file)) fs.unlinkSync(file);
  res.json({ ok: true });
});

// ---- Kokoro: free natural voice that runs on this computer (optional) ----
// The model (about 90 MB) downloads once on first use, then works offline.
const KOKORO_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam', 'am_michael', 'am_fenrir', 'am_puck',
  'bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily', 'bm_george', 'bm_daniel', 'bm_fable', 'bm_lewis'];
let kokoro = null; // promise of the loaded model
function loadKokoro() {
  kokoro ??= import('kokoro-js')
    .then(({ KokoroTTS }) => KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' }))
    .catch((err) => { kokoro = null; throw err; });
  return kokoro;
}
let ttsChain = Promise.resolve(); // one line at a time
app.get('/api/kokoro/voices', (req, res) => res.json(KOKORO_VOICES));
app.post('/api/tts', (req, res) => {
  const text = String(req.body.text || '').slice(0, 300);
  const voice = KOKORO_VOICES.includes(req.body.voice) ? req.body.voice : 'af_heart';
  const speed = Math.min(1.6, Math.max(0.6, Number(req.body.speed) || 1));
  ttsChain = ttsChain.then(async () => {
    if (res.destroyed) return;
    try {
      const tts = await loadKokoro();
      if (res.destroyed) return;
      const audio = await tts.generate(text, { voice, speed });
      if (!res.destroyed) res.type('audio/wav').send(Buffer.from(audio.toWav()));
    } catch (err) {
      if (res.destroyed) return;
      console.log('[kokoro] failed:', err?.cause?.message || err?.message || err);
      res.status(503).json({ error: 'Kokoro voice unavailable: ' + (err?.message || err) });
    }
  });
});

// Fake events so you can test voices without being live.
app.post('/api/simulate', (req, res) => {
  const names = ['Ada', 'Tunde 🔥', 'Maria_92', 'xX_Sam_Xx', 'Chidi', 'Lena', 'user68465466'];
  const user = req.body.user ? String(req.body.user).slice(0, 60) : names[Math.floor(Math.random() * names.length)];
  const kind = req.body.kind;
  const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
  const owner = ownerToken(req.body.owner);
  const send = (kind, user, extra) => emit(platform, kind, user, { ...extra, simulated: true, owner });
  const flow = new EventFlow({ emit: send, log, opts: () => ({ ...burstSettings(), host: config.tiktokUsername }) });
  // These go through the same waiting rules as a real live (lib/flow.js), so you hear the real delays.
  const simName = String(req.body.user || '').slice(0, 60) || 'Ada'; // body.user lets a test send a fancy-font name
  const simUser = { nickname: simName, userId: 'sim-' + simName, uniqueId: simName.toLowerCase() };
  const nameOf = (d) => d.user.nickname;
  if (platform === 'tiktok' && kind === 'gift-chat') {
    // A fan sends a gift and, a moment later, a comment. The gift must be thanked first, then the comment read.
    flow.gift({ user: simUser, giftId: '5655', gift: { name: 'Rose', type: 0, diamondCount: 1 }, repeatCount: 3, repeatEnd: 0 }, nameOf);
    setTimeout(() => flow.chat({ user: simUser }, nameOf, String(req.body.text || 'Love what you are doing, coach!').slice(0, 200)), 400);
    return res.json({ ok: true });
  }
  if (kind === 'gift-streak') {
    // Acts like a real fan tapping Rose three times. noEnd: TikTok never sends the end signal.
    const gift = (n, end) => ({ user: simUser, giftId: '5655', gift: { name: String(req.body.giftName || 'Rose'), type: 1, diamondCount: 1 }, repeatCount: n, repeatEnd: end ? 1 : 0 });
    [1, 2, 3].forEach((n, i) => setTimeout(() => flow.gift(gift(n, false), nameOf), i * 600));
    if (!req.body.noEnd) setTimeout(() => flow.gift(gift(3, true), nameOf), 1200 + 3000);
    return res.json({ ok: true });
  }
  if (platform === 'tiktok' && (kind === 'share' || kind === 'powershare')) {
    // A power share: the fan holds the host's face and taps Send on a long list of followers.
    const n = kind === 'powershare' ? Math.min(200, Math.max(1, Number(req.body.count) || 14)) : 1;
    for (let i = 0; i < n; i++) setTimeout(() => flow.share({ user: simUser }, nameOf), i * 120);
    return res.json({ ok: true });
  }
  if (platform === 'tiktok' && kind === 'rush') {
    // One fan sends a 1-diamond gift to the host and to several guests in the boxes, a quarter of a second apart.
    const guests = ['Maria', 'Chidi', 'Lena', 'Tunde', 'Sam', 'Zoe', 'Kemi', 'Leo', 'Ife'].slice(0, Math.min(9, Math.max(1, Number(req.body.recipients) || 4) - 1));
    const to = [null, ...guests.map((g) => ({ nickname: g, userId: 'sim-' + g.toLowerCase(), uniqueId: g.toLowerCase() }))];
    to.forEach((t, i) => setTimeout(() => flow.gift({ user: simUser, giftId: '5655', gift: { name: 'Rose', type: 0, diamondCount: 1 }, repeatCount: 1, repeatEnd: 0, ...(t ? { toUser: t } : {}) }, nameOf), i * 250));
    return res.json({ ok: true });
  }
  const total = Number(req.body.total) || 0; // the Test button on a big-gift tier asks for a gift worth exactly this much
  const gifts = platform === 'youtube'
    ? { giftName: `a £${total || 5}.00 Super Chat`, count: 1, total: total || 5 }
    : { giftName: String(req.body.giftName || 'Rose').slice(0, 60), count: total || 5, diamonds: 1, total: total || 5 };
  const extra = kind === 'gift' ? gifts
    : kind === 'chat' ? { text: String(req.body.text || 'Hello coach, great stream!').slice(0, 200) }
    : kind === 'like' ? { count: 15 } : {};
  send(kind, kind === 'subscribe' ? '' : user, kind === 'subscribe' ? { count: 1 } : extra); // subscribers have no name
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '127.0.0.1', () => {
  console.log(`StreamSay running: open http://localhost:${PORT}`);
  // Kokoro is the default voice: load it now so the first spoken line is not slow (first run downloads about 90 MB).
  if ((loadSettings()?.common?.engine ?? 'kokoro') === 'kokoro') {
    log('info', 'voice', 'Loading the Kokoro voice (the first time it downloads about 90 MB)...');
    loadKokoro().then(() => log('ok', 'voice', 'Kokoro voice is ready'))
      .catch((err) => log('warn', 'voice', `Kokoro voice could not load, the browser voice will be used: ${err?.cause?.message || err?.message || err}`));
  }
});
