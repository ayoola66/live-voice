// LiveVoice: reads out joins, gifts, follows etc. from your TikTok or YouTube live.
// Run: npm start   then open http://localhost:3000
const express = require('express');
const fs = require('fs');
const path = require('path');
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require('tiktok-live-connector');

const CONFIG_PATH = path.join(__dirname, 'config.json');
const DEFAULTS = {
  platform: 'tiktok',
  tiktokUsername: 'coachaog',
  youtubeHandle: 'coachaog',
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
  push('event', { platform, kind, user: user || 'someone', ...extra });
}

// ---- TikTok (unofficial: reverse-engineered connection via tiktok-live-connector) ----
let tiktok = null;
async function connectTikTok() {
  const username = config.tiktokUsername.replace(/^@/, '').trim();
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
  conn.on(WebcastEvent.LIKE, (d) => emit('tiktok', 'like', name(d), { count: d.likeCount }));
  conn.on(WebcastEvent.CHAT, (d) => emit('tiktok', 'chat', name(d), { text: d.comment }));
  conn.on(WebcastEvent.GIFT, (d) => {
    // Streakable gifts fire repeatedly; only announce when the streak ends.
    if (d.giftDetails?.giftType === 1 && !d.repeatEnd) return;
    emit('tiktok', 'gift', name(d), {
      giftName: d.giftDetails?.giftName || d.extendedGiftInfo?.name || 'a gift',
      count: d.repeatCount || 1,
      diamonds: d.giftDetails?.diamondCount || 0,
    });
  });
  conn.on(WebcastEvent.STREAM_END, () => setStatus('idle', 'tiktok', 'The live has ended'));
  conn.on(ControlEvent.DISCONNECTED, () => {
    if (tiktok === conn) setStatus('idle', 'tiktok', 'Disconnected');
  });
  conn.on(ControlEvent.ERROR, (e) => console.log('[tiktok] error:', e?.info || e?.message || e));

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
    while (!session.stop) {
      const params = { part: 'snippet,authorDetails', liveChatId, maxResults: 200 };
      if (pageToken) params.pageToken = pageToken;
      const page = await yt('liveChat/messages', params);
      pageToken = page.nextPageToken;
      const items = page.items || [];
      if (first) history = items.length;
      else { seen += items.length; for (const m of items) handleYouTubeMessage(m); }
      first = false;
      polls++;
      const wait = Math.max(page.pollingIntervalMillis || 0, config.youtubePollSeconds * 1000);
      // Heartbeat: proves the connection is alive even when the chat is quiet.
      push('pulse', { platform: 'youtube', polls, seen, history, waitMs: wait, at: Date.now() });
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
      return emit('youtube', 'gift', user, { giftName: `a ${s.superChatDetails?.amountDisplayString} Super Chat`, count: 1, text: s.superChatDetails?.userComment });
    case 'superStickerEvent':
      return emit('youtube', 'gift', user, { giftName: `a ${s.superStickerDetails?.amountDisplayString} Super Sticker`, count: 1 });
    case 'newSponsorEvent': return emit('youtube', 'follow', user, { member: true });
    case 'memberMilestoneChatEvent': return emit('youtube', 'follow', user, { member: true });
    case 'membershipGiftingEvent':
      return emit('youtube', 'gift', user, { giftName: 'gifted memberships', count: s.membershipGiftingDetails?.giftMembershipsCount || 1 });
  }
}

async function disconnectAll() {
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
  const names = ['Ada', 'Tunde 🔥', 'Maria_92', 'xX_Sam_Xx', 'Chidi', 'Lena'];
  const user = names[Math.floor(Math.random() * names.length)];
  const kind = req.body.kind;
  const extra = kind === 'gift' ? { giftName: String(req.body.giftName || 'Rose').slice(0, 60), count: 5 }
    : kind === 'chat' ? { text: 'Hello coach, great stream!' }
    : kind === 'like' ? { count: 15 } : {};
  emit(config.platform, kind, user, extra);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '127.0.0.1', () => console.log(`LiveVoice running: open http://localhost:${PORT}`));
