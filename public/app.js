import { foldFancy, clean, speakableName } from './names.mjs';
import { isEnabled, setEnabled, syncEnabled } from './enabled.mjs';
import { pickGiftRule } from './gifts.mjs';
import { PlaybackWindow, expiresAt } from './timing.mjs';

const $ = (id) => document.getElementById(id);
const el =(tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
async function post(url, body) {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Local request failed (' + r.status + ')');
    return await r.json();
  } catch (err) {
    clog('error', 'app', err.message);
    if (url === '/api/connect' || url === '/api/disconnect') {
      $('statusMsg').textContent = err.message;
      $('pillText').textContent = 'Check connection';
      document.body.dataset.state = 'error';
    }
  }
}

// Everything that happens is written to the Log card (and to streamsay.log on disk) through the server.
const clog = (level, src, msg) => { fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level, src, msg }) }).catch(() => {}); };

// ---------- what each platform can do ----------
// TikTok and YouTube have different events, so each has its own rows, messages and sounds.
const PLATFORM_NAME = { tiktok: 'TikTok', youtube: 'YouTube' };
const KINDS = {
  tiktok: {
    join:   { label: 'Joins',   sim: 'Join',   on: true,  tpl: 'Welcome {user}' },
    gift:   { label: 'Gifts',   sim: 'Gift',   on: true,  tpl: 'Thank you {user} for {count} {gift}' },
    // One person sending gifts to the host and several guests at once: one thank-you, not one per gift.
    rush:   { label: 'Gift rush', sim: 'Gift rush', on: true, tpl: '{user} is elevating the house. Thank you so much!' },
    follow: { label: 'Follows', sim: 'Follow', on: true,  tpl: 'Thanks for the follow, {user}' },
    share:  { label: 'Shares',  sim: 'Share',  on: true,  tpl: '{user} shared the live. Thank you' },
    powershare: { label: 'Power shares', sim: 'Power share', on: true, tpl: 'Thank you {user} for power sharing the live!' },
    like:  { label: 'Likes',   sim: 'Like',   on: false, tpl: 'Thanks for the likes, {user}' },
    chat:   { label: 'Chat',    sim: 'Chat',   on: false, tpl: '{user} says {text}' },
  },
  youtube: {
    chat:   { label: 'Chat',        sim: 'Chat',       on: true, tpl: '{user} says {text}' },
    gift:   { label: 'Super Chats', sim: 'Super Chat', on: true, tpl: 'Thank you {user} for {count} {gift}' },
    follow: { label: 'New members', sim: 'New member', on: true, tpl: 'Welcome new member {user}, thank you' },
    subscribe: { label: 'Subscribers', sim: 'Subscribe', on: true, tpl: 'Someone just subscribed. Thank you!' },
  },
};

// ---------- settings: saved on the server (settings.json), not only in this browser ----------
const BURST_DEFAULTS = { shareWaitSec: 5, powerShareAt: 10, giftGatherSec: 3, rushRecipients: 3 };
function buildSettings(stored) {
  const st = stored || {}, c = st.common || {};
  const settings = {
    schemaVersion: 1,
    common: {
      sfxVol: c.sfxVol ?? 0.8,
      // blockedWords is a list; older saves kept one comma-separated string called blocked
      blockedWords: Array.isArray(c.blockedWords) ? c.blockedWords : String(c.blocked || '').split(',').map((w) => w.trim()).filter(Boolean),
      engine: c.engine || 'kokoro', voice: c.voice || '',
      kokoroVoice: c.kokoroVoice || 'af_heart', giftVoice: c.giftVoice || '', giftKokoroVoice: c.giftKokoroVoice || '', rate: c.rate ?? 1, vol: c.vol ?? 1,
      skipDefaultNames: c.skipDefaultNames ?? true, skipRepeatedChat: c.skipRepeatedChat ?? true, theme: c.theme || '',
    },
  };
  for (const p of Object.keys(KINDS)) {
    const sp = st[p] || {};
    // hidden mirrors "which kinds are switched off" (see enabled.mjs). Likes are off by default because they flood.
    settings[p] = { hidden: Array.isArray(sp.hidden) ? sp.hidden : p === 'tiktok' ? ['like'] : [], rules: Object.fromEntries(Object.entries(KINDS[p]).map(([k, v]) => [k, { on: v.on, tpl: v.tpl, sound: '', ...(sp.rules?.[k] || {}) }])) };
  }
  for (const p of Object.keys(KINDS)) {
    settings[p].tiers = Array.isArray(st[p]?.tiers) ? st[p].tiers : []; // big-gift tiers: { min, sound, speak, tpl }
    syncEnabled(settings[p]); // the Show chips and the Messages switches are one switch: anything off in either is off in both
  }
  // Waiting times for shares and gifts. The server reads these from settings.json (see lib/flow.js for what each does).
  settings.tiktok.bursts = { ...BURST_DEFAULTS, ...Object.fromEntries(Object.entries(st.tiktok?.bursts || {}).filter(([k, v]) => k in BURST_DEFAULTS && Number.isFinite(Number(v)))) };
  settings.tiktok.giftRules = Array.isArray(st.tiktok?.giftRules) ? st.tiktok.giftRules : [];
  settings.tiktok.seenGifts = Array.isArray(st.tiktok?.seenGifts) ? st.tiktok.seenGifts : [];
  return settings;
}
// First run after the upgrade: bring over what was kept in this browser before, as the TikTok settings.
function fromOldBrowserStorage() {
  const old = JSON.parse(localStorage.getItem('livevoice') || '{}');
  const { rules, giftRules, ...common } = old;
  return {
    common: { ...common, theme: localStorage.getItem('livevoice-theme') || '' },
    tiktok: { rules, giftRules, seenGifts: JSON.parse(localStorage.getItem('livevoice-gifts') || '[]') },
  };
}
const revisionHeader = 'X-Settings-Revision';
let revision = '', settingsError = '', accountError = '';
let settings, firstRun = false;
try {
  const response = await fetch('/api/settings', { cache: 'no-store' });
  const saved = await response.json();
  if (!response.ok) throw new Error(saved?.error || 'Cannot read settings. Reload StreamSay.');
  const token = response.headers.get(revisionHeader);
  if (!token) throw new Error('Restart StreamSay and reload this tab.');
  firstRun = saved === null;
  settings = buildSettings(firstRun ? fromOldBrowserStorage() : saved);
  revision = token;
} catch (err) {
  // Never write these temporary defaults, even on Save or pagehide.
  settings = buildSettings({});
  settingsError = 'Settings unavailable. Saving disabled. ' + err.message;
}
const C = settings.common;

let saveTimer, dirty = false, saving = false;
function setSaveState(text) {
  const error = [settingsError, accountError].filter(Boolean).join(' ');
  $('saveState').textContent = error || text;
  $('saveState').className = error ? 'bad' : '';
}
const timeNow = () => new Date().toLocaleTimeString([], { hour12: false });
function persist() {
  if (!revision) return;
  dirty = true;
  setSaveState('Saving...');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 400);
}
async function saveSettings() {
  clearTimeout(saveTimer);
  if (!revision) return;
  if (saving) { dirty = true; return; }
  saving = true;
  dirty = false;
  try {
    const body = JSON.stringify(settings);
    const r = await fetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', [revisionHeader]: revision },
      body, keepalive: new Blob([body]).size <= 65536,
    });
    if (!r.ok) {
      if (r.status === 409 || r.status === 428) revision = '';
      throw new Error((await r.json().catch(() => ({}))).error || 'server said ' + r.status);
    }
    revision = r.headers.get(revisionHeader);
    if (!revision) throw new Error('Reload before making more edits.');
    settingsError = '';
    if (!dirty) setSaveState('✓ Saved ' + timeNow());
  } catch (err) {
    dirty = true;
    settingsError = 'Settings not saved. ' + err.message;
    setSaveState();
    clog('error', 'app', settingsError);
    return;
  } finally {
    saving = false;
  }
  if (dirty) return saveSettings();
}
addEventListener('pagehide', () => { if (dirty) saveSettings(); });
if (revision && firstRun) saveSettings();
else if (revision) setSaveState('✓ Settings loaded');
else setSaveState();

// ---------- theme (Day / System / Night) ----------
function setTheme(t, save = true) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('livevoice-theme', t);
  document.querySelectorAll('#theme button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  if (save && C.theme !== t) { C.theme = t; persist(); }
}
document.querySelectorAll('#theme button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.t)));
setTheme(C.theme || document.documentElement.dataset.theme, false);

const HISTORY_MS = 5 * 60 * 1000;
const MAX_HISTORY_ROWS = 5000;
function trimHistory(list) {
  const cutoff = Date.now() - HISTORY_MS;
  while (list.lastElementChild && (list.childElementCount > MAX_HISTORY_ROWS || Number(list.lastElementChild.dataset.at) < cutoff)) {
    list.lastElementChild.remove();
  }
}

// ---------- the Log card ----------
let maxLogId = 0, logFilter = 'all';
const logEntries = [];
let currentLogRun, loadingLog;
function clearLogView(through) {
  maxLogId = through;
  logEntries.length = 0;
  $('syslog').replaceChildren();
  $('logBadge').hidden = true;
}
async function syncLogs(run) {
  if (currentLogRun !== run) {
    clearLogView(0);
    currentLogRun = run;
    initialLogId = Infinity;
  }
  const buffered = loadingLog = [];
  try {
    const history = await fetch('/api/log', { cache: 'no-store' }).then((r) => r.json());
    if (loadingLog === buffered) history.forEach(addLog);
  } catch { $('logNote').textContent = 'Could not load previous entries.'; }
  finally {
    if (loadingLog === buffered) {
      initialLogId = maxLogId;
      loadingLog = null;
      buffered.forEach(addLog);
    }
  }
}
const isProblem = (l) => l === 'warn' || l === 'error';
function trimLogs() {
  trimHistory($('syslog'));
  const cutoff = Date.now() - HISTORY_MS;
  while (logEntries.length && (logEntries.length > MAX_HISTORY_ROWS || logEntries[0].t < cutoff)) logEntries.shift();
}
function addLog(e) {
  if (e.id <= maxLogId) return;
  maxLogId = e.id;
  logEntries.push(e);
  if (e.level === 'error' && e.id > initialLogId && currentPanel !== 'log') $('logBadge').hidden = false;
  const row = el('div', { className: e.level, hidden: logFilter === 'problems' && !isProblem(e.level) },
    el('span', { className: 't', textContent: new Date(e.t).toLocaleTimeString([], { hour12: false }) }),
    el('span', { className: 'l', textContent: e.level }),
    el('span', { className: 's', textContent: e.src }),
    el('span', { className: 'm', textContent: e.msg }));
  row.dataset.level = e.level;
  row.dataset.at = e.t;
  $('syslog').prepend(row);
  trimLogs();
}
document.querySelectorAll('#logFilter button').forEach((b) => (b.onclick = () => {
  logFilter = b.dataset.f;
  document.querySelectorAll('#logFilter button').forEach((x) => x.classList.toggle('on', x === b));
  for (const row of $('syslog').children) row.hidden = logFilter === 'problems' && !isProblem(row.dataset.level);
}));
$('logClear').onclick = async () => {
  if (!confirm('Clear the Log in all tabs and delete streamsay.log from this computer?')) return;
  try {
    const result = await fetch('/api/log', { method: 'DELETE' });
    if (!result.ok) throw new Error();
    $('logNote').textContent = 'Cleared the Log and streamsay.log.';
  } catch { $('logNote').textContent = 'Could not confirm deletion. Check streamsay.log.'; }
};
$('logCopy').onclick = async () => {
  trimLogs();
  const text = logEntries.map((e) => `${new Date(e.t).toISOString()} [${e.level}] ${e.src}: ${e.category || 'Event'}`).join('\n');
  try { await navigator.clipboard.writeText(text); $('logNote').textContent = `Copied ${logEntries.length} lines.`; }
  catch { $('logNote').textContent = 'Clipboard unavailable. Check browser permissions and try again.'; }
};
// Skips are counted and summarised every 15 seconds, so a busy live does not bury the log.
const skips = new Map();
let queuedOverflow = 0;
function noteSkip(reason, example) {
  const s = skips.get(reason) || { n: 0, ex: [] };
  s.n++; if (example && s.ex.length < 3 && !s.ex.includes(example)) s.ex.push(example);
  skips.set(reason, s);
}
setInterval(() => {
  for (const [reason, s] of skips) clog('skip', 'rules', `Not spoken (${s.n}): ${reason}${s.ex.length ? `. For example: ${s.ex.join(', ')}` : ''}`);
  skips.clear();
  if (queuedOverflow) {
    clog('warn', 'voice', `Skipped ${queuedOverflow} announcement${queuedOverflow === 1 ? '' : 's'} in the last 15 seconds because activity arrived faster than it could be read.`);
    queuedOverflow = 0;
  }
}, 15000);

// ---------- cleaning text before it is spoken ----------
// clean() and speakableName() live in names.mjs: they also turn fancy-font letters back into plain ones.
function isBlocked(s) {
  const raw = String(s || '').toLowerCase();
  const plain = foldFancy(raw).toLowerCase(); // a blocked word written in a fancy font is still blocked
  return C.blockedWords.some((w) => { const b = w.toLowerCase(); return raw.includes(b) || plain.includes(b); });
}
const fill =(tpl, v) => tpl.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');

// ---------- speech queue ----------
const MAX_QUEUE = 120;
let queue = [];
let activePlayback = null;
let muted = false;
let retryKokoroAt = 0;
const soundLabel = (id) => (id.startsWith('builtin:') ? (BUILTIN[id]?.label || id) : id);
// Reading order when several things wait to be spoken: lower number is read first.
// Nothing is interrupted, the order only decides who goes next. Same rank = first come, first read.
const RANK = { system: 0, gift: 0, rush: 0, mention: 1, chat: 2, follow: 3, subscribe: 3, share: 4, powershare: 4, like: 5, join: 6 };
const playbackWindow = new PlaybackWindow();
function expireQueue() {
  const now = Date.now();
  queue = queue.filter((item) => {
    if (now < item.deadline) return true;
    noteSkip('announcement expired while waiting to be read');
    return false;
  });
}
function enqueue(text, rank = RANK.chat, sound = '', event = {}) {
  if (!text && !sound) return;
  if (muted) return noteSkip('Mute is on');
  expireQueue();
  if (queue.length >= MAX_QUEUE) {
    queuedOverflow++;
    const lowestPriority = queue.at(-1).rank;
    if (rank > lowestPriority) return;
    const worst = queue.findIndex((item) => item.rank === lowestPriority);
    queue.splice(worst, 1);
  }
  const i = queue.findIndex((q) => q.rank > rank);
  queue.splice(i < 0 ? queue.length : i, 0, { text, rank, sound, deadline: expiresAt(event), ...event });
  pump();
}
function pump() {
  expireQueue();
  $('queueInfo').textContent = `Queue: ${queue.length}`;
  if (activePlayback || !queue.length) return;
  const item = queue.shift();
  const { text, sound } = item;
  const controller = new AbortController();
  const { signal } = controller;
  activePlayback = { item, controller };
  $('queueInfo').textContent = `Queue: ${queue.length}`;
  document.body.classList.add('speaking');
  $('nowSpeaking').hidden = false;
  $('nowSpeaking').replaceChildren(text ? el('span', {}, 'Now speaking: ', el('b', { textContent: text })) : el('span', { textContent: `Playing ${soundLabel(sound)}` }));
  clog('ok', 'voice', text ? `Speaking: "${text}"${sound ? ` (sound: ${soundLabel(sound)})` : ''}` : `Playing sound: ${soundLabel(sound)}`);
  let speechTimer;
  const done = () => {
    clearTimeout(speechTimer);
    if (activePlayback?.controller !== controller) return;
    activePlayback = null;
    document.body.classList.remove('speaking');
    $('nowSpeaking').hidden = true;
    pump();
  };
  const gift = item.kind === 'gift' || item.kind === 'rush';
  const speak = () => {
    if (signal.aborted) return;
    if (!text) return done();
    // Some voices never fire end/error. Only the current item may release the queue.
    speechTimer = setTimeout(() => {
      if (activePlayback?.controller !== controller) return;
      clog('warn', 'voice', 'Speech timed out after 45 seconds. Moving to the next item.');
      stopSpeaking();
    }, 45_000);
    signal.addEventListener('abort', () => clearTimeout(speechTimer), { once: true });
    if (C.engine === 'kokoro' && Date.now() >= retryKokoroAt) speakKokoro(text, done, signal, gift);
    else speakBrowser(text, done, signal, gift);
  };
  try {
    playSound(sound, speak, signal);
  } catch (err) {
    clog('error', 'sound', err.message);
    speak();
  }
}

// ---------- sound effects ----------
// Built-in sounds are made on the spot, so they need no files. Notes: [frequency Hz, start s, length s, wave, loudness]
const BUILTIN = {
  'builtin:chime':   { label: 'Chime',   len: 1.0, notes: [[880, 0, 0.5, 'sine', 0.35], [1318.5, 0.12, 0.8, 'sine', 0.3]] },
  'builtin:coin':    { label: 'Coin',    len: 0.6, notes: [[987.8, 0, 0.08, 'square', 0.12], [1318.5, 0.08, 0.45, 'square', 0.12]] },
  'builtin:sparkle': { label: 'Sparkle', len: 0.9, notes: [[1046.5, 0, 0.2, 'sine', 0.25], [1318.5, 0.07, 0.2, 'sine', 0.25], [1568, 0.14, 0.2, 'sine', 0.25], [2093, 0.21, 0.6, 'sine', 0.22]] },
  'builtin:fanfare': { label: 'Fanfare', len: 1.3, notes: [[523.3, 0, 0.16, 'triangle', 0.4], [659.3, 0.16, 0.16, 'triangle', 0.4], [784, 0.32, 0.16, 'triangle', 0.4], [1046.5, 0.48, 0.7, 'triangle', 0.45]] },
  'builtin:pop':     { label: 'Pop',     len: 0.3, notes: [[700, 0, 0.07, 'sine', 0.4], [430, 0.05, 0.12, 'sine', 0.35]] },
};
let audioCtx = null;
function playBuiltin(def, signal) {
  const oscillators = [];
  audioCtx ??= new AudioContext();
  audioCtx.resume?.().then(() => {
    if (audioCtx.state !== 'running') clog('error', 'sound', 'The browser is blocking sound. Click anywhere on this page once, then try again.');
  }).catch(() => {});
  const t0 = audioCtx.currentTime + 0.02;
  for (const [freq, at, len, wave, level] of def.notes) {
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = wave; osc.frequency.setValueAtTime(freq, t0 + at);
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level * C.sfxVol), t0 + at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at); osc.stop(t0 + at + len + 0.05);
    oscillators.push(osc);
  }
  signal?.addEventListener('abort', () => oscillators.forEach((osc) => osc.disconnect()), { once: true });
}
// id is '' (no sound), 'builtin:...' or a file name from the sounds folder. done() is always called once.
function playSound(id, done = () => {}, signal) {
  if (!id) return done();
  if (id.startsWith('builtin:')) {
    const def = BUILTIN[id];
    if (!def) return done();
    playBuiltin(def, signal);
    const timer = setTimeout(done, def.len * 1000);
    signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
    return;
  }
  const audio = new Audio('/sounds/' + encodeURIComponent(id));
  audio.volume = C.sfxVol;
  let finished = false;
  const end = (problem) => { if (finished) return; finished = true; clearTimeout(cap); if (problem) clog('error', 'sound', `Sound "${id}" ${problem}`); done(); };
  const cap = setTimeout(() => { clog('warn', 'sound', `Sound "${id}" was cut off after 20 seconds`); audio.pause(); end(); }, 20000); // never let one sound hold up the queue
  audio.onended = () => end(); audio.onerror = () => end('could not be loaded (file missing or not playable)'); audio.onpause = () => end(); // pause = Skip
  signal?.addEventListener('abort', () => { audio.pause(); end(); }, { once: true });
  audio.play().catch((err) => end(err.name === 'NotAllowedError' ? 'was blocked by the browser. Click anywhere on this page once, then try again.' : `failed to play: ${err.message}`));
}
function speakBrowser(text, done, signal, gift) {
  try {
    startBrowserVoice(text, done, signal, gift);
  } catch (err) {
    clog('error', 'voice', err.message);
    done();
  }
}
function startBrowserVoice(text, done, signal, gift) {
  if (signal.aborted) return;
  const voices = speechSynthesis.getVoices();
  const u = new SpeechSynthesisUtterance(text);
  const v = (gift && voices.find((x) => x.name === C.giftVoice)) || voices.find((x) => x.name === C.voice);
  if (v) u.voice = v;
  u.rate = C.rate; u.volume = C.vol;
  u.onend = done;
  u.onerror = (ev) => { if (!['canceled', 'interrupted'].includes(ev.error)) clog('error', 'voice', `Browser voice failed: ${ev.error}`); done(); };
  signal.addEventListener('abort', () => speechSynthesis.cancel(), { once: true });
  speechSynthesis.speak(u);
}
async function speakKokoro(text, done, signal, gift) {
  let cleanup;
  try {
    const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      body: JSON.stringify({ text, voice: (gift && C.giftKokoroVoice) || C.kokoroVoice, speed: C.rate }) });
    if (!res.ok) throw new Error((await res.json()).error);
    const blob = await res.blob();
    if (signal.aborted) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    cleanup = () => URL.revokeObjectURL(url);
    audio.volume = C.vol;
    const end = () => { cleanup(); done(); };
    signal.addEventListener('abort', () => { audio.pause(); cleanup(); }, { once: true });
    audio.onended = end; audio.onerror = end; audio.onpause = end; // pause = Skip
    $('engineNote').textContent = '';
    await audio.play();
  } catch (err) {
    cleanup?.();
    if (activePlayback?.controller.signal !== signal) return;
    retryKokoroAt = Date.now() + 60_000;
    $('engineNote').textContent = `${err.message}. Using the browser voice for now.`;
    clog('error', 'voice', `Kokoro voice failed, used the browser voice instead: ${err.message}`);
    speakBrowser(text, done, signal, gift);
  }
}
function stopSpeaking() {
  const playback = activePlayback;
  activePlayback = null; // Ignore completion callbacks from the audio being canceled.
  playback?.controller.abort();
  document.body.classList.remove('speaking');
  $('nowSpeaking').hidden = true;
  pump();
}
function clearJoins() {
  clearTimeout(joinTimer);
  joinTimer = null;
  joinBatch = [];
}
function clearPlayback() {
  clearJoins();
  queue = [];
  stopSpeaking();
}

// ---------- turning events into speech ----------
let joinBatch = [], joinTimer = null;
const lastSpoke = new Map(); // per-user cooldowns for likes and joins
function cooled(key, ms) {
  const now = Date.now();
  if (now - (lastSpoke.get(key) || 0) < ms) return false;
  lastSpoke.delete(key);
  lastSpoke.set(key, now);
  if (lastSpoke.size > 50_000) lastSpoke.delete(lastSpoke.keys().next().value);
  return true;
}
// "Hello!", "hello" and "HELLO!!" count as the same message
const sameText = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/(.)\1{2,}/g, '$1$1').trim();
// @mentions of you: "@coachaog" in a TikTok comment, or your YouTube handle
let myNames = {};
const mentionsMe = (platform, text) => {
  const name = String(myNames[platform] || '').replace(/^@/, '').trim().toLowerCase();
  return !!name && String(text || '').toLowerCase().includes('@' + name);
};
function handleEvent(e) {
  const S = settings[e.platform] || settings.tiktok;
  const rule = S.rules[e.kind];
  const label = KINDS[e.platform]?.[e.kind]?.label || e.kind;
  // Switched off (Show chip on Live, or the switch under Messages): nothing is spoken, no sound plays, nothing is listed.
  if (!isEnabled(S, e.kind) || !playbackWindow.accepts(e)) return countHidden(e.platform, e.kind);
  const deadline = expiresAt(e);
  if (deadline <= Date.now()) return noteSkip('announcement expired before playback');
  const sn = speakableName(e.user); // fancy fonts become plain letters; names the voice cannot say are not spoken
  const nameless = !sn.ok;
  const user = nameless ? 'friend' : sn.name;
  if (sn.ok && sn.changed) noteFancyName(e.user, sn.name);
  const giftLike = e.kind === 'gift' || e.kind === 'rush'; // thanked even when the name cannot be said ("friend")
  if (e.kind === 'gift' && e.platform === 'tiktok') rememberGift(e.giftName);
  // A gift with its own row (Money Gun, Corgi ...) always uses that row, whatever it is worth. A gift without one
  // reaches the highest big-gift tier its value allows; otherwise the general Gifts rule. (See gifts.mjs.)
  const total = Number(e.total) || 0;
  const { row: gr, tier, reached, pick } = pickGiftRule(S, { kind: e.kind, giftName: e.giftName, total });
  const sound = pick ? pick.sound : rule?.sound;
  const speak = pick ? pick.speak : rule?.on;
  const tpl = (pick?.tpl || '').trim() || rule?.tpl || '';

  let why = '';
  const identity = JSON.stringify([e.platform, !!e.simulated, e.userId || e.user]);
  if (isBlocked(e.user) || isBlocked(e.text)) why = 'name or message has a blocked word';
  else if (muted) why = 'Mute is on';
  else if (!speak && !sound) why = `"${label}" is turned off`;
  else if (nameless && !giftLike && e.kind !== 'subscribe' && C.skipDefaultNames) why = sn.reason === 'unreadable' ? 'name is in letters the voice cannot say and could not be converted' : sn.reason === 'short' ? 'name is a single letter' : 'person has no real name (like user68465466)';
  else if (e.kind === 'chat' && !clean(e.text, 120)) why = 'message has no readable text (emoji only, or empty)';
  else if (e.kind === 'chat' && C.skipRepeatedChat && !cooled(`chat:${identity}|${sameText(e.text)}`, HISTORY_MS)) why = 'same message repeated by this person within 5 minutes';
  else if (e.kind === 'join' && !cooled('join:' + identity, HISTORY_MS)) why = 'already welcomed in the last 5 minutes';
  else if (e.kind === 'like' && !cooled('like:' + identity, 60 * 1000)) why = 'liked again within a minute';
  logEvent(e, !why, why);
  if (why) return noteSkip(why, e.user || '(no name)');

  if (e.kind === 'rush' && tier) clog('info', 'rules', `Gift rush is worth ${total} diamonds in all, which reached your "at least ${tier.min}" tier, so that tier's message and sound are used`);
  if (e.kind === 'gift') clog('info', 'rules', gr ? `Gift "${e.giftName}" (worth ${total}) matched your "${gr.name}" row${reached ? `, so that row is used instead of the "at least ${reached.min}" tier` : ''}` : tier ? `Gift "${e.giftName}" is worth ${total}, which reached your "at least ${tier.min}" tier` : `Gift "${e.giftName}" (worth ${total}) has no tier or row of its own, so the general Gifts rule is used`);
  if (e.kind === 'join') {
    joinBatch.push({ user, deadline });
    joinTimer ??= setTimeout(flushJoins, 4000);
    return;
  }
  const text = speak ? fill(tpl, { user, gift: clean(e.giftName, 40), count: e.count > 1 ? e.count : '', total: total || '', text: clean(e.text, 120), recipients: e.recipients || '', shares: e.shares > 1 ? e.shares : '' }).replace(/\s+/g, ' ').trim() : '';
  // A comment that @mentions you jumps ahead of other comments
  const rank = e.kind === 'chat' && mentionsMe(e.platform, e.text) ? RANK.mention : (RANK[e.kind] ?? RANK.chat);
  if (rank === RANK.mention) clog('info', 'rules', `Comment from ${user} mentions you, so it is read before other comments`);
  enqueue(text, rank, sound, { platform: e.platform, kind: e.kind, deadline });
}
// Say once in the Log when a fancy-font name is being read as plain letters, so it is clear what happened.
const fancySeen = new Set();
function noteFancyName(raw, plain) {
  if (fancySeen.has(raw)) return;
  if (fancySeen.size > 500) fancySeen.clear();
  fancySeen.add(raw);
  clog('info', 'rules', `Fancy-font name "${raw}" is read as "${plain}"`);
}
function flushJoins() {
  joinTimer = null;
  const now = Date.now();
  const pending = joinBatch.filter((entry) => entry.deadline > now);
  joinBatch = [];
  if (!pending.length || !isEnabled(settings.tiktok, 'join')) return;
  const names = pending.map((entry) => entry.user);
  const deadline = pending.reduce((earliest, entry) => Math.min(earliest, entry.deadline), Infinity);
  const shown = names.slice(0, 3), rest = names.length - shown.length;
  const who = rest > 0 ? `${shown.join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`
    : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
  const r = settings.tiktok.rules.join;
  enqueue(r.on ? fill(r.tpl, { user: who }) : '', RANK.join, r.sound, { platform: 'tiktok', kind: 'join', deadline });
}

// Only presentation waits for a frame. Audio and cancellation are immediate.
const pendingActivity = document.createDocumentFragment();
let activityFrame;
function flushActivity() {
  activityFrame = null;
  $('log').prepend(pendingActivity);
  trimHistory($('log'));
  renderLive();
}
function scheduleActivity() {
  activityFrame ??= requestAnimationFrame(flushActivity);
}
// ---------- UI ----------
function logEvent(e, spoken, why) {
  const row = el('div', { className: spoken ? '' : 'muted', title: why || '' });
  row.dataset.platform = e.platform;
  row.dataset.at = Date.now();
  const who = e.user || 'someone';
  const detail = e.kind === 'gift' ? `sent ${e.count > 1 ? e.count + ' × ' : ''}${e.giftName}${e.to ? ' to ' + e.to : ''}`
    : e.kind === 'rush' ? `sent ${e.count} gift${e.count === 1 ? '' : 's'} (${e.total || 0} diamonds) to ${e.recipients} different people`
    : e.kind === 'powershare' ? `power shared × ${e.shares}`
    : e.kind === 'share' ? (e.shares > 1 ? `shared × ${e.shares}` : 'shared')
    : e.kind === 'chat' ? `: ${e.text}` : e.kind === 'like' ? `liked × ${e.count || 1}` : e.kind === 'join' ? 'joined' : e.kind === 'subscribe' ? 'subscribed' : e.platform === 'youtube' ? 'became a member' : 'followed';
  const tag = { powershare: 'power share', rush: 'gift rush' }[e.kind] || e.kind;
  row.append(el('span', { className: 'k k-' + e.kind, textContent: tag }), `${who} ${detail}`);
  pendingActivity.prepend(row);
  if (pendingActivity.childElementCount > MAX_HISTORY_ROWS) pendingActivity.lastElementChild.remove();
  scheduleActivity();
}

// The whole page follows the platform: its rules, test buttons, sounds and account boxes.
let platform = 'tiktok';
let previewOwner = crypto.randomUUID();
const connectionOwnerKey = 'streamsay-live-owner';
let connectionOwner = performance.getEntriesByType('navigation')[0]?.type === 'reload'
  ? sessionStorage.getItem(connectionOwnerKey) : null;
let liveAudioEnabled = false;
function setPlatform(p, save = false) {
  platform = p;
  document.documentElement.dataset.platform = p;
  localStorage.setItem('livevoice-platform', p);
  document.querySelectorAll('#platform button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
  document.querySelectorAll('[data-for]').forEach((n) => (n.hidden = n.dataset.for !== p));
  document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = PLATFORM_NAME[p]));
  renderRules(); renderSims(); renderSounds(); renderActivityFilter();
  if (save) post('/api/config', { platform: p }).catch(() => {});
}
document.querySelectorAll('#platform button').forEach((b) => (b.onclick = () => setPlatform(b.dataset.p, true)));

$('connect').onclick = () => {
  const startedAt = Date.now();
  previewOwner = crypto.randomUUID();
  connectionOwner = crypto.randomUUID();
  sessionStorage.setItem(connectionOwnerKey, connectionOwner);
  liveAudioEnabled = false;
  clearPlayback();
  lastSpoke.clear();
  post('/api/connect', { platform, owner: connectionOwner, startedAt })
    .catch((err) => clog('error', err.message));
};
$('disconnect').onclick = () => {
  previewOwner = crypto.randomUUID();
  connectionOwner = null;
  sessionStorage.removeItem(connectionOwnerKey);
  liveAudioEnabled = false;
  clearPlayback();
  post('/api/disconnect').catch((err) => clog('error', err.message));
};
$('skip').onclick = stopSpeaking;
$('mute').onclick = () => {
  muted = !muted; $('mute').textContent = muted ? 'Unmute' : 'Mute';
  clog('info', 'voice', muted ? 'Muted' : 'Unmuted');
  previewOwner = crypto.randomUUID(); // discard delayed tests from before this transition
  if (muted) clearPlayback();
  else playbackWindow.resume();
};
$('saveAll').onclick = async () => { await saveAccounts(); await saveSettings(); };

// rules (what to say), different for each platform
function renderRules() {
  $('rules').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) => {
    const r = settings[platform].rules[k];
    const cb = el('input', { type: 'checkbox', checked: isEnabled(settings[platform], k) });
    cb.onchange = () => { setKindOn(k, cb.checked); }; // the same switch as the Show chip on Live
    const inp = el('input', { type: 'text', value: r.tpl });
    inp.oninput = () => { r.tpl = inp.value; persist(); };
    return el('div', { className: 'rule' }, el('label', {}, cb, meta.label), inp);
  }));
}
function renderSims() {
  $('sim').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) =>
    el('button', { textContent: meta.sim, onclick: () => post('/api/simulate', { kind: k, platform, owner: previewOwner }) })));
  if (platform === 'tiktok') $('sim').append(el('button', {
    textContent: 'Gift streak (Rose)', title: 'Acts like a fan tapping Rose a few times, so you can hear how long the thank-you takes',
    onclick: () => post('/api/simulate', { kind: 'gift-streak', giftName: 'Rose', owner: previewOwner }) }), el('button', {
    textContent: 'Gift, then comment', title: 'A fan sends a gift and a moment later a comment. You should hear the gift thanked first, then the comment',
    onclick: () => post('/api/simulate', { kind: 'gift-chat', owner: previewOwner }) }));
}
// blocked words: a visible list you can add to and remove from
function renderBlocked() {
  $('blockedList').replaceChildren(...C.blockedWords.map((w, i) => el('span', { className: 'chip' }, w,
    el('button', { textContent: '×', title: `Remove "${w}"`, onclick: () => { C.blockedWords.splice(i, 1); persist(); renderBlocked(); clog('info', 'rules', `Blocked word removed: "${w}"`); } }))));
  $('blockedNote').textContent = C.blockedWords.length ? `${C.blockedWords.length} blocked word${C.blockedWords.length > 1 ? 's' : ''}. Saved automatically.` : 'No blocked words yet.';
}
function addBlocked() {
  // several at once is fine: "word1, word2"
  const words = $('blockedNew').value.split(',').map((w) => w.trim()).filter(Boolean);
  const fresh = words.filter((w) => !C.blockedWords.some((x) => x.toLowerCase() === w.toLowerCase()));
  C.blockedWords.push(...fresh);
  $('blockedNew').value = '';
  if (fresh.length) { persist(); clog('info', 'rules', `Blocked word added: ${fresh.map((w) => `"${w}"`).join(', ')}`); }
  renderBlocked();
}
// The one on/off switch per kind of event. The Show chips on Live and the switches under Messages both call this.
// Off: not spoken, no sound, not listed. On: all three come back.
function setKindOn(k, on) {
  const S = settings[platform];
  applyKindOn(platform, k, on);
  activityChannel.postMessage({ platform, kind: k, on });
  clog('info', 'rules', `${KINDS[platform][k].label} turned ${on ? 'on' : 'off'}${on ? '' : ': it will not be spoken, played or listed'}`);
  persist();
  renderRules(); renderActivityFilter();
}
function applyKindOn(p, kind, on) {
  if (on && !isEnabled(settings[p], kind)) playbackWindow.enable(p, kind);
  setEnabled(settings[p], kind, on);
  if (on) return;
  if (p === 'tiktok' && kind === 'join') clearJoins();
  const matches = (item) => item?.platform === p && item.kind === kind;
  queue = queue.filter((item) => !matches(item));
  if (matches(activePlayback?.item)) stopSpeaking();
  else pump();
  for (const row of [...pendingActivity.children, ...$('log').children]) {
    if (row.dataset.platform === p && row.querySelector('.k-' + kind)) row.remove();
  }
}
const activityChannel = new BroadcastChannel('streamsay-activity');
activityChannel.onmessage = ({ data: { platform: p, kind, on } }) => {
  if (!KINDS[p]?.[kind]) return;
  applyKindOn(p, kind, on);
  if (p === platform) { renderRules(); renderActivityFilter(); }
};
// Show chips on the Live activity card: pressed = shown and spoken
const hiddenCount = {}, filterButtons = {};
function filterLabel(k) {
  const meta = KINDS[platform][k], n = hiddenCount[platform + ':' + k] || 0;
  return !isEnabled(settings[platform], k) && n ? `${meta.label} · ${n} ignored` : meta.label;
}
function renderActivityFilter() {
  const S = settings[platform];
  for (const k of Object.keys(filterButtons)) delete filterButtons[k];
  $('activityFilter').replaceChildren(...Object.keys(KINDS[platform]).map((k) => {
    const b = el('button', { type: 'button', className: 'fchip', textContent: filterLabel(k) });
    b.setAttribute('aria-pressed', String(isEnabled(S, k)));
    b.onclick = () => setKindOn(k, !isEnabled(settings[platform], k));
    filterButtons[k] = b;
    return b;
  }));
}
let hiddenDirty = false;
function countHidden(p, k) { hiddenCount[p + ':' + k] = (hiddenCount[p + ':' + k] || 0) + 1; hiddenDirty = true; }
setInterval(() => { // update the counts in place, so a click is never lost to a redraw
  if (!hiddenDirty) return; hiddenDirty = false;
  for (const [k, b] of Object.entries(filterButtons)) b.textContent = filterLabel(k);
}, 2000);

$('blockedAdd').onclick = addBlocked;
$('blockedNew').onkeydown = (ev) => { if (ev.key === 'Enter') addBlocked(); };
renderBlocked();
$('skipDefault').checked = C.skipDefaultNames;
$('skipDefault').onchange = () => { C.skipDefaultNames = $('skipDefault').checked; persist(); };
$('skipRepeats').checked = C.skipRepeatedChat;
$('skipRepeats').onchange = () => { C.skipRepeatedChat = $('skipRepeats').checked; persist(); };
// Shares and gift rushes: how long to wait, and how many make a "power share" or a "gift rush"
for (const [key, id] of Object.entries({ shareWaitSec: 'burstShareWait', powerShareAt: 'burstPowerAt', giftGatherSec: 'burstGather', rushRecipients: 'burstRush' })) {
  const input = $(id);
  input.value = settings.tiktok.bursts[key];
  input.oninput = () => { // an empty or half-typed box keeps the last good value; 0 switches that part off
    const n = Number(input.value);
    if (input.value === '' || !Number.isFinite(n) || n < 0) return;
    settings.tiktok.bursts[key] = n; persist();
  };
  input.onblur = () => { input.value = settings.tiktok.bursts[key]; };
}

// voice (shared by both platforms)
let kokoroVoices = [];
const opt = (value, text, selected) => Object.assign(document.createElement('option'), { value, textContent: text, selected });
function voiceLabel(v) {
  const [code, name] = v.split('_');
  return `${name[0].toUpperCase()}${name.slice(1)} (${code[0] === 'a' ? 'American' : 'British'} ${code[1] === 'f' ? 'female' : 'male'})`;
}
function loadVoices() {
  const giftOptions = [opt('', 'Use default voice', !(C.engine === 'kokoro' ? C.giftKokoroVoice : C.giftVoice))];
  $('engine').value = C.engine;
  if (C.engine === 'kokoro') {
    $('voice').replaceChildren(...kokoroVoices.map((v) => opt(v, voiceLabel(v), v === C.kokoroVoice)));
    giftOptions.push(...kokoroVoices.map((v) => opt(v, voiceLabel(v), v === C.giftKokoroVoice)));
    if (Date.now() >= retryKokoroAt) $('engineNote').textContent = 'The first line takes a while: the voice model (about 90 MB) downloads once.';
  } else {
    const voices = speechSynthesis.getVoices();
    $('voice').replaceChildren(opt('', 'System default', !C.voice), ...voices.map((v) => opt(v.name, `${v.name} (${v.lang})`, v.name === C.voice)));
    giftOptions.push(...voices.map((v) => opt(v.name, `${v.name} (${v.lang})`, v.name === C.giftVoice)));
    $('engineNote').textContent = '';
  }
  $('giftVoice').replaceChildren(...giftOptions);
}
loadVoices(); speechSynthesis.onvoiceschanged = loadVoices;
fetch('/api/kokoro/voices').then((r) => r.json()).then((v) => { kokoroVoices = v; loadVoices(); });
$('engine').onchange = () => { C.engine = $('engine').value; retryKokoroAt = 0; persist(); loadVoices(); };
$('voice').onchange = () => { C[C.engine === 'kokoro' ? 'kokoroVoice' : 'voice'] = $('voice').value; persist(); };
$('giftVoice').onchange = () => { C[C.engine === 'kokoro' ? 'giftKokoroVoice' : 'giftVoice'] = $('giftVoice').value; persist(); };
for (const [id, key, out] of [['rate', 'rate', 'rateV'], ['vol', 'vol', 'volV']]) {
  $(id).value = C[key]; $(out).textContent = C[key];
  $(id).oninput = () => { C[key] = Number($(id).value); $(out).textContent = C[key]; persist(); };
}

// accounts (saved by themselves when you click out of a box)
const FIELDS = ['tiktokUsername', 'youtubeHandle', 'youtubeApiKey', 'eulerApiKey', 'youtubePollSeconds'];
function showConfig(c) {
  myNames = { tiktok: c.tiktokUsername, youtube: c.youtubeHandle };
  if (c.platform !== platform) setPlatform(c.platform);
  $('tiktokUsername').value = c.tiktokUsername; $('youtubeHandle').value = c.youtubeHandle;
  $('youtubePollSeconds').value = c.youtubePollSeconds;
  $('youtubeApiKey').value = ''; $('eulerApiKey').value = '';
  showKeyState('youtubeApiKey', 'ytKeyState', c.has_youtubeApiKey);
  showKeyState('eulerApiKey', 'euKeyState', c.has_eulerApiKey);
  showPollHint();
}
// A saved key is never sent back to the browser, so show dots in the empty box to prove one is stored.
function showKeyState(inputId, labelId, has) {
  $(inputId).placeholder = has ? '••••••••••••••••••••  saved (type a new key to replace it)' : 'Paste your key here';
  $(labelId).textContent = has ? '✓ saved' : '(not set)';
  $(labelId).style.color = has ? 'var(--ok)' : '';
}
// YouTube chat polling costs about 5 quota units per check, and the free quota is 10,000 units a day.
function showPollHint() {
  const s = Math.max(3, Number($('youtubePollSeconds').value) || 8);
  const hours = Math.round((10000 * s) / 18000 * 10) / 10;
  $('pollHint').textContent = `About ${hours} hours of live per day on the free quota. Lower = faster voice, fewer hours.`;
}
$('youtubePollSeconds').oninput = showPollHint;
// Save only edited fields. Never replace a newer input with an older response.
const accountEdits = new Set();
let accountWrites = Promise.resolve();
function saveAccounts() {
  accountWrites = accountWrites.then(async () => {
    if (!accountEdits.size) return;
    const edits = Object.fromEntries([...accountEdits].map((f) => [f, $(f).value]));
    try {
      const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edits) });
      if (!r.ok) throw new Error('server said ' + r.status);
      const config = await r.json();
      myNames = { tiktok: config.tiktokUsername, youtube: config.youtubeHandle };
      for (const [field, value] of Object.entries(edits)) {
        if ($(field).value !== value) continue;
        accountEdits.delete(field);
        if (field.endsWith('ApiKey')) {
          $(field).value = '';
          showKeyState(field, field === 'youtubeApiKey' ? 'ytKeyState' : 'euKeyState', config['has_' + field]);
        } else $(field).value = config[field];
      }
      showPollHint();
      accountError = '';
      setSaveState(dirty || saving ? 'Saving...' : '✓ Accounts saved ' + timeNow());
    } catch (err) {
      accountError = 'Accounts not saved. ' + err.message;
      setSaveState();
      clog('error', 'app', accountError);
    }
  });
  return accountWrites;
}
FIELDS.forEach((f) => $(f).addEventListener('change', () => { accountEdits.add(f); saveAccounts(); }));

// ---------- sound effects UI ----------
const COMMON_GIFTS = ['Rose', 'TikTok', 'Finger Heart', 'Heart Me', 'GG', 'Ice Cream Cone', 'Doughnut', 'Hand Hearts', 'Perfume',
  'Corgi', 'Money Gun', 'Swan', 'Train', 'Lion', 'Universe', 'Galaxy', 'Rosa', 'Drama Queen', 'Sports Car', 'Interstellar'];
let library = [];   // your files in the sounds folder
let catalog = [];   // full TikTok gift list, cached by the server after a TikTok connect

function refreshGiftNames() {
  const names = new Set([...COMMON_GIFTS, ...catalog.map((g) => g.name), ...settings.tiktok.seenGifts]);
  $('giftNames').replaceChildren(...[...names].sort((a, b) => a.localeCompare(b)).map((n) => el('option', { value: n })));
  $('giftNote').textContent = catalog.length ? `${catalog.length} TikTok gifts loaded. Click the Gift name box to pick one.`
    : 'Gifts people send you appear in the Gift name box as you receive them. You can also type any gift name.';
}
function rememberGift(name) {
  const seen = settings.tiktok.seenGifts;
  if (!name || seen.includes(name)) return;
  seen.push(name); if (seen.length > 300) seen.shift();
  persist(); refreshGiftNames();
}
function soundSelect(value, onchange) {
  const group = (label, items) => el('optgroup', { label }, ...items);
  const sel = el('select', {}, opt('', 'No sound', value === ''),
    group('Built-in', Object.entries(BUILTIN).map(([id, d]) => opt(id, d.label, id === value))));
  if (library.length) sel.append(group('Your files', library.map((f) => opt(f, f, f === value))));
  if (value && !value.startsWith('builtin:') && !library.includes(value)) sel.append(opt(value, `${value} (file missing)`, true));
  sel.onchange = () => onchange(sel.value);
  return sel;
}
function giftRow(r, i) {
  const name = el('input', { type: 'text', value: r.name, placeholder: 'Gift name, e.g. Rose' });
  name.setAttribute('list', 'giftNames');
  name.oninput = () => { r.name = name.value; persist(); };
  const speak = el('input', { type: 'checkbox', checked: r.speak });
  speak.onchange = () => { r.speak = speak.checked; persist(); };
  const tpl = el('input', { type: 'text', value: r.tpl || '', placeholder: 'Message (optional)' });
  tpl.oninput = () => { r.tpl = tpl.value; persist(); };
  return el('div', { className: 'grow' }, name,
    soundSelect(r.sound, (v) => { r.sound = v; persist(); }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, r.sound) }),
    el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl,
    el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform: 'tiktok', giftName: r.name || 'Rose', owner: previewOwner }) }),
    el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings.tiktok.giftRules.splice(i, 1); persist(); renderSounds(); } }));
}
function renderSounds() {
  $('soundLib').replaceChildren(...library.map((f) => el('div', { className: 'item' },
    el('span', { className: 'name', textContent: f }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, f) }),
    el('button', { className: 'small', textContent: 'Delete', onclick: async () => {
      if (!confirm(`Delete "${f}"? Anything using it will go silent.`)) return;
      await fetch('/api/sounds/' + encodeURIComponent(f), { method: 'DELETE' });
      loadLibrary();
    } }))));
  const rules = settings[platform].rules;
  $('kindSounds').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) => el('div', { className: 'krow' },
    el('span', { textContent: meta.label }),
    soundSelect(rules[k].sound, (v) => { rules[k].sound = v; persist(); }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, rules[k].sound) }))));
  $('giftRules').replaceChildren(...settings.tiktok.giftRules.map(giftRow));
  renderTiers();
}
const TIER_HELP = {
  tiktok: 'Counts the total diamonds of one gift or one tap streak: 115 Roses (1 diamond each) is 115, and 5 Galaxies (1,000 each) is 5,000. The highest tier reached wins, but only for gifts that have no row of their own under "Sound for a specific gift". A gift with its own row, like Money Gun, always uses that row, however much it is worth. Use {total} in the message for the diamond count.',
  youtube: 'Counts a Super Chat or Super Sticker amount as a plain number in your channel\'s currency (a £5.00 Super Chat is 5). Each Super Chat is its own event, so two £5 Super Chats are not added together. Use {total} in the message for the amount.',
};
function tierRow(t, i) {
  const unit = platform === 'tiktok' ? 'diamonds' : 'in your currency';
  const min = el('input', { type: 'number', min: 1, value: t.min || '', placeholder: platform === 'tiktok' ? '100' : '25' });
  min.oninput = () => { t.min = Number(min.value) || 0; persist(); };
  const speak = el('input', { type: 'checkbox', checked: t.speak });
  speak.onchange = () => { t.speak = speak.checked; persist(); };
  const tpl = el('input', { type: 'text', value: t.tpl || '', placeholder: 'e.g. Wow {user}, thank you so much!' });
  tpl.oninput = () => { t.tpl = tpl.value; persist(); };
  return el('div', { className: 'trow' }, el('div', { className: 'at' }, 'At least', min, unit),
    soundSelect(t.sound, (v) => { t.sound = v; persist(); }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, t.sound) }),
    el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl,
    el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform, giftName: 'Rose', total: Number(t.min) || 1, owner: previewOwner }) }),
    el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings[platform].tiers.splice(i, 1); persist(); renderTiers(); } }));
}
function renderTiers() {
  $('tierHint').textContent = TIER_HELP[platform];
  $('tierRules').replaceChildren(...settings[platform].tiers.map(tierRow));
}
$('addTier').onclick = () => {
  settings[platform].tiers.push({ min: platform === 'tiktok' ? 100 : 25, sound: 'builtin:fanfare', speak: true, tpl: 'Wow {user}, thank you so much!' });
  persist(); renderTiers();
};
const loadLibrary = () => fetch('/api/sounds').then((r) => r.json()).then((l) => { library = l; renderSounds(); });
$('addSound').onclick = () => $('soundFiles').click();
$('soundFiles').onchange = async () => {
  const files = [...$('soundFiles').files], problems = [];
  for (const f of files) {
    const r = await fetch('/api/sounds?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    if (!r.ok) problems.push(`${f.name}: ${r.status === 413 ? 'too big (10 MB max)' : (await r.json().catch(() => ({}))).error || 'upload failed'}`);
  }
  $('soundFiles').value = '';
  $('soundNote').textContent = problems.length ? problems.join(' ') : `Added ${files.length} file${files.length > 1 ? 's' : ''}.`;
  if (problems.length) clog('error', 'sound', problems.join(' '));
  loadLibrary();
};
$('addGift').onclick = () => {
  settings.tiktok.giftRules.push({ name: '', sound: 'builtin:sparkle', speak: true, tpl: '' });
  persist(); renderSounds();
  $('giftRules').lastChild.querySelector('input').focus();
};
$('sfxVol').value = C.sfxVol; $('sfxV').textContent = C.sfxVol;
$('sfxVol').oninput = () => { C.sfxVol = Number($('sfxVol').value); $('sfxV').textContent = C.sfxVol; persist(); };
refreshGiftNames(); loadLibrary();
fetch('/api/gifts').then((r) => r.json()).then((g) => { catalog = g; refreshGiftNames(); });

// ---------- links to get the API keys, shown right in the status box when a key is the problem ----------
const LINKS = {
  ytApi: ['Turn on YouTube API', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', true],
  ytKey: ['Get API key', 'https://console.cloud.google.com/apis/credentials', true],
  euler: ['Get Euler Stream key', 'https://www.eulerstream.com/dashboard', false],
};
function showStatusHelp(d) {
  const links = [];
  if (d.state === 'error' && d.platform === 'youtube' && /API key|YouTube Data API/i.test(d.message)) links.push(LINKS.ytApi, LINKS.ytKey);
  if (/Euler/i.test(d.message)) links.push(LINKS.euler);
  $('statusActions').hidden = !links.length;
  $('statusActions').replaceChildren(...links.map(([text, href, primary]) =>
    el('a', { className: 'btn' + (primary ? ' primary' : ''), textContent: text, href, target: '_blank', rel: 'noopener' })));
}

// ---------- connection proof: heartbeat line + spoken confirmation ----------
const live = { state: '', platform: '', pulse: null, events: 0, lastEventAt: 0 };
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`; };
function renderLive() {
  const on = live.state === 'connected';
  $('liveLine').hidden = !on;
  $('ytNote').hidden = !(on && live.platform === 'youtube');
  if (!on) return;
  const name = live.platform === 'youtube' ? 'YouTube' : 'TikTok';
  const ev = live.events ? `${live.events} event${live.events > 1 ? 's' : ''} received, last ${ago(live.lastEventAt)}` : 'no events yet';
  if (!liveAudioEnabled) { $('liveLine').textContent = name + ' · ' + ev; return; }
  let line = `Listening to ${name} · ${ev}`;
  const p = live.pulse;
  if (live.platform === 'youtube') {
    line = p ? `Checked YouTube chat ${ago(p.at)} (check #${p.polls}, next in about ${Math.round(p.waitMs / 1000)}s) · ${p.seen} new chat item${p.seen === 1 ? '' : 's'} since connecting · ${live.events} in the activity list`
      : 'Connected. Waiting for the first chat check...';
  }
  $('liveLine').textContent = line;
}
setInterval(renderLive, 1000);
setInterval(() => {
  pump();
  trimLogs();
  trimHistory($('log'));
  const cutoff = Date.now() - HISTORY_MS;
  for (const [key, at] of lastSpoke) {
    if (at >= cutoff) break;
    lastSpoke.delete(key);
  }
}, 1000);

// ---------- navigation: Live, Messages, Sound & voice, Accounts, Log ----------
let currentPanel = 'live', initialLogId = Infinity;
function showPanel(name) {
  currentPanel = name;
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('on', p.id === 'panel-' + name));
  document.querySelectorAll('.nav button').forEach((b) => { b.classList.toggle('on', b.dataset.nav === name); b.toggleAttribute('aria-current', b.dataset.nav === name); });
  if (name === 'log') $('logBadge').hidden = true;
  localStorage.setItem('livevoice-panel', name);
  scrollTo({ top: 0 });
}
document.querySelectorAll('.nav button').forEach((b) => (b.onclick = () => showPanel(b.dataset.nav)));
showPanel(['live', 'messages', 'audio', 'accounts', 'log'].includes(localStorage.getItem('livevoice-panel')) ? localStorage.getItem('livevoice-panel') : 'live');

// ---------- start: show the saved platform, then listen to the server ----------
const config = await fetch('/api/config').then((r) => r.json());
if (config.testMode) {
  document.title = 'TEST · StreamSay';
  $('saveState').before(el('strong', { textContent: 'TEST · Separate accounts and settings' }));
}
setPlatform(config.platform);
showConfig(config);

// If the page is newer than the running server (after an update), say so instead of failing quietly.
const NEEDS_SERVER_VERSION = 9;
fetch('/api/version').then((r) => (r.ok ? r.json() : { version: 0 })).catch(() => ({ version: 0 }))
  .then((v) => { if (v.version < NEEDS_SERVER_VERSION) { $('restartBanner').hidden = false; clog('warn', 'app', 'The server is older than this page. Restart it: Ctrl+C, then npm start.'); } });

const es = new EventSource('/events');
es.onerror = () => {
  liveAudioEnabled = false;
  clearPlayback();
  live.state = 'error';
  live.pulse = null;
  document.body.dataset.state = $('status').className = 'error';
  const closed = es.readyState === EventSource.CLOSED;
  $('pillText').textContent = closed ? 'Offline' : 'Reconnecting…';
  $('statusMsg').textContent = closed
    ? 'Local connection closed. Restart StreamSay and reload this tab.'
    : 'Lost contact with StreamSay. Retrying automatically. Check that the local app is running.';
  $('statusActions').hidden = true;
  renderLive();
};
es.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.type === 'status') {
    if (d.logRun) syncLogs(d.logRun);
    $('statusMsg').textContent = d.message; $('status').className = d.state; showStatusHelp(d);
    document.body.dataset.state = d.state;
    $('pillText').textContent = d.state === 'connected' ? `Connected to ${PLATFORM_NAME[d.platform] || 'live'}` : d.state === 'connecting' ? 'Connecting...' : d.state === 'error' ? 'Problem, see Live' : 'Not connected';
    const ownsLive = d.state === 'connected' && !!connectionOwner && d.owner === connectionOwner;
    if (d.state === 'connected' && !ownsLive) {
      $('pillText').textContent = 'Connected in another tab';
      $('statusMsg').textContent = d.message + '. This tab is silent. Click Connect to take over playback.';
    }
    if (liveAudioEnabled && !ownsLive) { clearPlayback(); lastSpoke.clear(); }
    liveAudioEnabled = ownsLive;
    const justConnected = d.state === 'connected' && live.state !== 'connected';
    if (d.state !== 'connected' || justConnected) { live.pulse = null; live.events = 0; live.lastEventAt = 0; }
    live.state = d.state; live.platform = d.platform || '';
    const busy = ['connecting', 'connected'].includes(d.state);
    if (busy && d.platform && platform !== d.platform) setPlatform(d.platform);
    for (const button of document.querySelectorAll('#platform button')) {
      button.disabled = busy && button.dataset.p !== d.platform;
      button.title = button.disabled ? 'Disconnect before switching platforms' : '';
    }
    if (justConnected && ownsLive) enqueue(`Connected to ${d.platform === 'youtube' ? 'YouTube' : 'TikTok'}. Listening now.`, RANK.system);
    renderLive();
  }
  else if (d.type === 'pulse') { live.pulse = d; renderLive(); }
  else if (d.type === 'gifts') { catalog = d.gifts; refreshGiftNames(); }
  else if (d.type === 'log') {
    if (loadingLog) {
      if (loadingLog.length >= MAX_HISTORY_ROWS) loadingLog.shift();
      loadingLog.push(d.entry);
    } else addLog(d.entry);
  }
  else if (d.type === 'logcleared') clearLogView(d.through ?? maxLogId);
  else if (d.type === 'event') {
    if (d.simulated) {
      if (!d.owner || d.owner === previewOwner) handleEvent(d);
      return;
    }
    if (d.platform !== live.platform || live.state !== 'connected') return;
    live.events++;
    live.lastEventAt = Date.now();
    if (liveAudioEnabled && d.owner === connectionOwner) handleEvent(d);
    scheduleActivity();
  }
};
