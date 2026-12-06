// LiveVoice: reads out joins, gifts, follows etc. from your TikTok or YouTube live.
// Run: npm start   then open http://localhost:3000
const express = require('express');
const fs = require('fs');
const path = require('path');
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require('tiktok-live-connector');

const CONFIG_PATH = path.join(__dirname, 'config.json');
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
let status = { state: 'idle', platform: null, message: 'Not connected' };
function push(type, data) {
  const line = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  for (const res of clients) res.write(line);
}
function setStatus(state, platform, message) {
  status = { state, platform, message };
  console.log(`[${platform || '-'}] ${state}: ${message}`);
  push('status', status);
  log(state === 'error' ? 'error' : state === 'connected' ? 'ok' : 'info', platform || 'app', message);
}

// ---- Log: everything that worked or failed, kept in memory (last 1000) and in livevoice.log ----
const LOG_PATH = path.join(__dirname, 'livevoice.log');
const LOG_LEVELS = ['ok', 'info', 'skip', 'warn', 'error'];
try { if (fs.statSync(LOG_PATH).size > 2_000_000) fs.truncateSync(LOG_PATH); } catch {}
const logs = [];
let logId = 0;
function log(level, src, msg) {
  const entry = { id: ++logId, t: Date.now(), level: LOG_LEVELS.includes(level) ? level : 'info', src: String(src).slice(0, 20), msg: String(msg).slice(0, 600) };
  logs.push(entry);
  if (logs.length > 1000) logs.shift();
  try { fs.appendFileSync(LOG_PATH, `${new Date(entry.t).toISOString()} [${entry.level}] ${entry.src}: ${entry.msg}\n`); } catch {}
  push('log', { entry });
}

// ---- Settings (what to say, sounds, voice, per platform): saved on disk, not only in the browser ----
const SETTINGS_PATH = path.join(__dirname, 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); } catch { return null; }
}
function saveSettings(s) {
  const tmp = SETTINGS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, SETTINGS_PATH); // never leave a half-written file
}
// ---- TikTok gift catalog: only available while a live is running, so it is cached on disk ----
const GIFT_CACHE_PATH = path.join(__dirname, 'gifts-cache.json');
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

// TikTok sends a streakable gift (like Rose) many times while a fan taps, then one final event with
// repeatEnd when the streak finishes. We speak once, on that final event. If TikTok never sends it,
// a timer speaks the last count anyway so a gift is never lost.
const STREAK_FALLBACK_MS = 6000;
const streaks = new Map(); // key -> { timer, firstAt, last, announced }
function clearStreaks() { for (const s of streaks.values()) clearTimeout(s.timer); streaks.clear(); }
function onTikTokGift(d, nameOf) {
  // The installed TikTok library sends the gift as d.gift (name, diamondCount, type). Older versions used d.giftDetails.
  const g = d.gift || d.giftDetails || {};
  const giftName = g.name || g.giftName || d.extendedGiftInfo?.name || 'a gift';
  if (giftName === 'a gift') log('warn', 'tiktok', `A gift arrived without a name. Fields received: ${Object.keys(d).join(', ')}`);
  const who = nameOf(d) || 'someone';
  const streakable = (g.type ?? g.giftType) === 1 || g.combo === true;
  const key = `${d.user?.userId || who}:${d.giftId ?? giftName}`;
  const data = { giftName, count: d.repeatCount || d.comboCount || d.groupCount || 1, diamonds: g.diamondCount || 0 };
  const announce = (why) => {
    const total = data.diamonds * data.count; // value in diamonds: price of one gift x how many were sent
    log('ok', 'tiktok', `Gift: ${who} sent ${data.count} × ${giftName}, worth ${total} diamond${total === 1 ? '' : 's'} (${why})`);
    emit('tiktok', 'gift', nameOf(d), { ...data, total });
  };
  let s = streaks.get(key);
  if (!streakable) return announce('single gift');
  if (!d.repeatEnd) {
    if (s?.announced) { clearTimeout(s.timer); s = null; } // a new streak after an old one
    if (!s) {
      log('info', 'tiktok', `Gift streak started: ${who} sent ${giftName}. Waiting for the streak to end before speaking.`);
      s = { firstAt: Date.now(), announced: false };
      streaks.set(key, s);
    } else clearTimeout(s.timer);
    s.last = data;
    s.timer = setTimeout(() => {
      Object.assign(data, s.last);
      announce(`TikTok sent no end-of-streak signal, spoke after ${STREAK_FALLBACK_MS / 1000}s of quiet`);
      s.announced = true;
      s.timer = setTimeout(() => streaks.delete(key), 60000); // remember it so a late end event is not spoken twice
    }, STREAK_FALLBACK_MS);
    return;
  }
  // repeatEnd: the streak is over
  if (s?.announced) { clearTimeout(s.timer); streaks.delete(key); return log('info', 'tiktok', `Late end-of-streak for ${giftName} from ${who} ignored (already spoken)`); }
  if (s) { clearTimeout(s.timer); streaks.delete(key); announce(`streak ended, ${Math.round((Date.now() - s.firstAt) / 100) / 10}s after the first tap`); }
  else announce('streak ended');
}

// ---- TikTok (unofficial: reverse-engineered connection via tiktok-live-connector) ----
let tiktok = null;
async function connectTikTok() {
  const username = config.tiktokUsername.replace(/^@/, '').trim();
  if (!username) return setStatus('error', 'tiktok', 'Type your TikTok username under Accounts first.');
  setStatus('connecting', 'tiktok', `Connecting to @${username}...`);
  const conn = new TikTokLiveConnection(username, {
    signApiKey: config.eulerApiKey || undefined,
    // Off on purpose: fetching the full gift list uses Euler's paid (Business plan) signing route.
    // Gift names still arrive with every gift event, and the gift list fills in as gifts are seen.
    enableExtendedGiftInfo: false,
  });
  tiktok = conn;
  const name = (d) => d.user?.nickname || d.user?.uniqueId;

  conn.on(WebcastEvent.MEMBER, (d) => emit('tiktok', 'join', name(d)));
  conn.on(WebcastEvent.FOLLOW, (d) => emit('tiktok', 'follow', name(d)));
  conn.on(WebcastEvent.SHARE, (d) => emit('tiktok', 'share', name(d)));
  conn.on(WebcastEvent.LIKE, (d) => emit('tiktok', 'like', name(d), { count: d.count ?? d.likeCount }));
  let emptyChatWarned = 0;
  conn.on(WebcastEvent.CHAT, (d) => {
    const text = d.content ?? d.comment ?? '';  // v3 calls it content, older versions called it comment
    if (!text && emptyChatWarned++ < 3) log('warn', 'tiktok', `A chat message arrived with no text. Fields received: ${Object.keys(d).join(', ')}`);
    emit('tiktok', 'chat', name(d), { text });
  });
  conn.on(WebcastEvent.GIFT, (d) => onTikTokGift(d, name));
  conn.on(WebcastEvent.STREAM_END, () => setStatus('idle', 'tiktok', 'The live has ended'));
  conn.on(ControlEvent.DISCONNECTED, () => {
    if (tiktok === conn) setStatus('idle', 'tiktok', 'Disconnected');
  });
  conn.on(ControlEvent.ERROR, (e) => {
    console.log('[tiktok] error:', e?.info || e?.message || e);
    log('error', 'tiktok', `TikTok connection error: ${e?.info || e?.message || e}`);
  });

  try {
    const state = await conn.connect();
    setStatus('connected', 'tiktok', `Connected to @${username} (room ${state.roomId})`);
    saveGiftCatalog(conn.availableGifts);
  } catch (err) {
    tiktok = null;
    const n = err?.name || '';
    const msg = /Offline/i.test(n) ? `@${username} is not live right now. Go live first, then connect.`
      : /Business plan|PremiumFeature/i.test(`${n} ${err?.message}`) ? 'That step needs a paid Euler Stream plan. Try Connect again; if it keeps happening, remove the Euler key under Accounts.'
      : /RateLimit/i.test(n) ? 'Rate limited by the signing service. Wait a few minutes, or add a free Euler Stream API key under Accounts.'
      : `Could not connect: ${err?.message || n}`;
    setStatus('error', 'tiktok', msg);
  }
}

// ---- YouTube (official YouTube Data API v3) ----
let youtube = null; // { stop: boolean }
async function yt(pathname, params) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + pathname);
  for (const [k, v] of Object.entries({ ...params, key: config.youtubeApiKey })) url.searchParams.set(k, v);
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason || '';
    throw Object.assign(new Error(body?.error?.message || res.statusText), { reason });
  }
  return body;
}
async function connectYouTube() {
  const session = { stop: false };
  youtube = session;
  const handle = '@' + config.youtubeHandle.replace(/^@/, '').trim();
  if (handle === '@') return setStatus('error', 'youtube', 'Type your YouTube handle under Accounts first.');
  if (!config.youtubeApiKey) return setStatus('error', 'youtube', 'Add your YouTube API key under Accounts first.');
  setStatus('connecting', 'youtube', `Looking for a live stream on ${handle}...`);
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
    setStatus('connected', 'youtube', `Connected to ${handle} live chat${title ? ` ("${title}")` : ''}`);

    let pageToken = '';
    let first = true; // first page is chat history: skip it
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
    catch (err) { log('warn', 'youtube', `Could not read the subscriber count: ${err.message}`); }
    while (!session.stop) {
      const params = { part: 'snippet,authorDetails', liveChatId, maxResults: 200 };
      if (pageToken) params.pageToken = pageToken;
      const page = await yt('liveChat/messages', params);
      pageToken = page.nextPageToken;
      const items = page.items || [];
      if (first) history = items.length;
      else { seen += items.length; for (const m of items) handleYouTubeMessage(m); }
      if (polls === 0) log('info', 'youtube', `First chat check done: ${history} older chat messages skipped, now listening for new ones.`);
      first = false;
      polls++;
      if (seen !== lastLogged) { log('info', 'youtube', `${seen - lastLogged} new chat item${seen - lastLogged === 1 ? '' : 's'} received (${seen} since connecting)`); lastLogged = seen; }
      const wait = Math.max(page.pollingIntervalMillis || 0, config.youtubePollSeconds * 1000);
      // Heartbeat: proves the connection is alive even when the chat is quiet.
      push('pulse', { platform: 'youtube', polls, seen, history, waitMs: wait, at: Date.now() });
      if (subs !== null && Date.now() - lastSubCheck >= 30000) {
        lastSubCheck = Date.now();
        try {
          const now = await readSubs();
          if (now !== null && now > subs) { log('ok', 'youtube', `Subscriber count went from ${subs} to ${now}`); emit('youtube', 'subscribe', '', { count: now - subs }); }
          if (now !== null) subs = now;
        } catch (err) { log('warn', 'youtube', `Subscriber count check failed: ${err.message}`); }
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  } catch (err) {
    if (session.stop) return;
    const msg = err.reason === 'quotaExceeded' ? 'YouTube daily API quota used up. It resets at midnight Pacific time.'
      : err.reason === 'liveChatEnded' ? 'The live has ended'
      : err.message;
    setStatus(err.reason === 'liveChatEnded' ? 'idle' : 'error', 'youtube', msg);
  }
}
function handleYouTubeMessage(m) {
  const s = m.snippet || {};
  const user = m.authorDetails?.displayName;
  switch (s.type) {
    case 'textMessageEvent': return emit('youtube', 'chat', user, { text: s.displayMessage });
    case 'superChatEvent':
      return emit('youtube', 'gift', user, { giftName: `a ${s.superChatDetails?.amountDisplayString} Super Chat`, count: 1, total: Number(s.superChatDetails?.amountMicros) / 1e6 || 0, text: s.superChatDetails?.userComment });
    case 'superStickerEvent':
      return emit('youtube', 'gift', user, { giftName: `a ${s.superStickerDetails?.amountDisplayString} Super Sticker`, count: 1, total: Number(s.superStickerDetails?.amountMicros) / 1e6 || 0 });
    case 'newSponsorEvent': return emit('youtube', 'follow', user, { member: true });
    case 'memberMilestoneChatEvent': return emit('youtube', 'follow', user, { member: true });
    case 'membershipGiftingEvent':
      return emit('youtube', 'gift', user, { giftName: 'gifted memberships', count: s.membershipGiftingDetails?.giftMembershipsCount || 1 });
  }
}

async function disconnectAll() {
  clearStreaks();
  if (tiktok) { const c = tiktok; tiktok = null; try { await c.disconnect(); } catch {} }
  if (youtube) { youtube.stop = true; youtube = null; }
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
const SERVER_VERSION = 6;
app.get('/api/version', (req, res) => res.json({ version: SERVER_VERSION }));
app.get('/api/settings', (req, res) => res.json(loadSettings()));
app.put('/api/settings', (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Settings must be an object.' });
  try { saveSettings(req.body); res.json({ ok: true, at: Date.now() }); }
  catch (err) { log('error', 'app', `Could not save settings.json: ${err.message}`); res.status(500).json({ error: err.message }); }
});
app.get('/api/log', (req, res) => res.json(logs));
app.post('/api/log', (req, res) => { log(req.body?.level, req.body?.src || 'app', req.body?.msg || ''); res.json({ ok: true }); });
app.delete('/api/log', (req, res) => { logs.length = 0; push('logcleared', {}); res.json({ ok: true }); });
app.post('/api/connect', async (req, res) => {
  const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
  config.platform = platform;
  saveConfig();
  await disconnectAll();
  res.json({ ok: true });
  platform === 'youtube' ? connectYouTube() : connectTikTok();
});
app.post('/api/disconnect', async (req, res) => {
  await disconnectAll();
  setStatus('idle', null, 'Not connected');
  res.json({ ok: true });
});
// ---- Sound effects: your own audio files, kept in the sounds/ folder ----
const SOUND_DIR = path.join(__dirname, 'sounds');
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
    try {
      const tts = await loadKokoro();
      const audio = await tts.generate(text, { voice, speed });
      res.type('audio/wav').send(Buffer.from(audio.toWav()));
    } catch (err) {
      console.log('[kokoro] failed:', err?.cause?.message || err?.message || err);
      res.status(503).json({ error: 'Kokoro voice unavailable: ' + (err?.message || err) });
    }
  });
});

// Fake events so you can test voices without being live.
app.post('/api/simulate', (req, res) => {
  const names = ['Ada', 'Tunde 🔥', 'Maria_92', 'xX_Sam_Xx', 'Chidi', 'Lena', 'user68465466'];
  const user = names[Math.floor(Math.random() * names.length)];
  const kind = req.body.kind;
  const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
  if (kind === 'gift-streak') {
    // Acts like a real fan tapping Rose three times. noEnd: TikTok never sends the end signal.
    const gift = (n, end) => ({ user: { nickname: 'Ada', userId: 'sim' }, giftId: '5655', gift: { name: String(req.body.giftName || 'Rose'), type: 1, diamondCount: 1 }, repeatCount: n, repeatEnd: end ? 1 : 0 });
    const nameOf = (d) => d.user.nickname;
    [1, 2, 3].forEach((n, i) => setTimeout(() => onTikTokGift(gift(n, false), nameOf), i * 600));
    if (!req.body.noEnd) setTimeout(() => onTikTokGift(gift(3, true), nameOf), 1200 + 3000);
    return res.json({ ok: true });
  }
  const total = Number(req.body.total) || 0; // the Test button on a big-gift tier asks for a gift worth exactly this much
  const gifts = platform === 'youtube'
    ? { giftName: `a £${total || 5}.00 Super Chat`, count: 1, total: total || 5 }
    : { giftName: String(req.body.giftName || 'Rose').slice(0, 60), count: total || 5, diamonds: 1, total: total || 5 };
  const extra = kind === 'gift' ? gifts
    : kind === 'chat' ? { text: String(req.body.text || 'Hello coach, great stream!').slice(0, 200) }
    : kind === 'like' ? { count: 15 } : {};
  emit(platform, kind, kind === 'subscribe' ? '' : user, kind === 'subscribe' ? { count: 1 } : extra); // subscribers have no name
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '127.0.0.1', () => {
  console.log(`LiveVoice running: open http://localhost:${PORT}`);
  // Kokoro is the default voice: load it now so the first spoken line is not slow (first run downloads about 90 MB).
  if ((loadSettings()?.common?.engine ?? 'kokoro') === 'kokoro') {
    log('info', 'voice', 'Loading the Kokoro voice (the first time it downloads about 90 MB)...');
    loadKokoro().then(() => log('ok', 'voice', 'Kokoro voice is ready'))
      .catch((err) => log('warn', 'voice', `Kokoro voice could not load, the browser voice will be used: ${err?.cause?.message || err?.message || err}`));
  }
});
