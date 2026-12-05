const $ = (id) => document.getElementById(id);

// ---------- settings (saved in this browser) ----------
const KINDS = {
  join:   { label: 'Joins',   on: true,  tpl: 'Welcome {user}' },
  gift:   { label: 'Gifts',   on: true,  tpl: 'Thank you {user} for {count} {gift}' },
  follow: { label: 'Follows', on: true,  tpl: 'Thanks for the follow, {user}' },
  share:  { label: 'Shares',  on: true,  tpl: '{user} shared the live. Thank you' },
  like:   { label: 'Likes',   on: false, tpl: 'Thanks for the likes, {user}' },
  chat:   { label: 'Chat',    on: false, tpl: '{user} says {text}' },
};
const saved = JSON.parse(localStorage.getItem('livevoice') || '{}');
const settings = {
  rules: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { on: v.on, tpl: v.tpl, sound: '', ...(saved.rules?.[k] || {}) }])),
  giftRules: saved.giftRules || [],   // { name, sound, speak, tpl }
  sfxVol: saved.sfxVol ?? 0.8,
  blocked: saved.blocked || '',
  engine: saved.engine || 'browser',
  voice: saved.voice || '',
  kokoroVoice: saved.kokoroVoice || 'af_heart',
  rate: saved.rate ?? 1,
  vol: saved.vol ?? 1,
};
const persist = () => localStorage.setItem('livevoice', JSON.stringify(settings));

// ---------- theme (Day / System / Night) ----------
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('livevoice-theme', t);
  document.querySelectorAll('#theme button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
}
document.querySelectorAll('#theme button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.t)));
setTheme(document.documentElement.dataset.theme);

// ---------- cleaning text before it is spoken ----------
function clean(s, max) {
  return String(s || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[^\p{L}\p{N}\s'.,!?-]/gu, ' ') // drop emoji and symbols
    .replace(/[_]+/g, ' ')
    .replace(/(.)\1{3,}/g, '$1$1')           // "heyyyyyy" -> "heyy"
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
function isBlocked(s) {
  const text = String(s || '').toLowerCase();
  return settings.blocked.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean).some((w) => text.includes(w));
}
const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');

// ---------- speech queue ----------
const MAX_QUEUE = 12;
let queue = [];      // { text, priority, sound }
let speaking = false;
let muted = false;
let skipRequested = false;
function enqueue(text, priority = 0, sound = '') {
  if ((!text && !sound) || muted) return;
  if (queue.length >= MAX_QUEUE) {
    if (!priority) return;                               // busy: drop low-priority lines
    const i = queue.findLastIndex((q) => !q.priority);   // make room for a gift
    if (i >= 0) queue.splice(i, 1);
  }
  if (priority) {
    const i = queue.findIndex((q) => !q.priority);
    queue.splice(i < 0 ? queue.length : i, 0, { text, priority, sound });
  } else queue.push({ text, priority, sound });
  pump();
}
let currentAudio = null;
function pump() {
  $('queueInfo').textContent = `Queue: ${queue.length}`;
  if (speaking || !queue.length) return;
  const { text, sound } = queue.shift();
  speaking = true; skipRequested = false;
  $('queueInfo').textContent = `Queue: ${queue.length}`;
  const done = () => { speaking = false; currentAudio = null; pump(); };
  const speak = () => {
    if (!text || skipRequested) return done();
    if (settings.engine === 'kokoro') speakKokoro(text, done);
    else speakBrowser(text, done);
  };
  playSound(sound, speak);   // sound effect first, then the spoken line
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
function playBuiltin(def) {
  audioCtx ??= new AudioContext();
  audioCtx.resume?.();
  const t0 = audioCtx.currentTime + 0.02;
  for (const [freq, at, len, wave, level] of def.notes) {
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = wave; osc.frequency.setValueAtTime(freq, t0 + at);
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level * settings.sfxVol), t0 + at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at); osc.stop(t0 + at + len + 0.05);
  }
}
// id is '' (no sound), 'builtin:...' or a file name from the sounds folder. done() is always called once.
function playSound(id, done = () => {}, track = true) {
  if (!id) return done();
  if (id.startsWith('builtin:')) {
    const def = BUILTIN[id];
    if (!def) return done();
    playBuiltin(def);
    return setTimeout(done, def.len * 1000);
  }
  const audio = new Audio('/sounds/' + encodeURIComponent(id));
  audio.volume = settings.sfxVol;
  if (track) currentAudio = audio;
  let finished = false;
  const cap = setTimeout(() => audio.pause(), 20000); // never let one sound hold up the queue
  const end = () => { if (finished) return; finished = true; clearTimeout(cap); done(); };
  audio.onended = end; audio.onerror = end; audio.onpause = end; // pause = Skip
  audio.play().catch(end);
}
function speakBrowser(text, done) {
  const u = new SpeechSynthesisUtterance(text);
  const v = speechSynthesis.getVoices().find((x) => x.name === settings.voice);
  if (v) u.voice = v;
  u.rate = settings.rate; u.volume = settings.vol;
  u.onend = done; u.onerror = done;
  speechSynthesis.speak(u);
}
async function speakKokoro(text, done) {
  try {
    const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: settings.kokoroVoice, speed: settings.rate }) });
    if (!res.ok) throw new Error((await res.json()).error);
    const url = URL.createObjectURL(await res.blob());
    const audio = currentAudio = new Audio(url);
    audio.volume = settings.vol;
    const end = () => { URL.revokeObjectURL(url); done(); };
    audio.onended = end; audio.onerror = end; audio.onpause = end; // pause = Skip
    $('engineNote').textContent = '';
    await audio.play();
  } catch (err) {
    $('engineNote').textContent = `${err.message}. Using the browser voice for now.`;
    speakBrowser(text, done);
  }
}
function stopSpeaking() { skipRequested = true; speechSynthesis.cancel(); currentAudio?.pause(); }

// ---------- turning events into speech ----------
let joinBatch = [], joinTimer = null;
const lastSpoke = new Map(); // per-user cooldowns for likes and joins
function cooled(key, ms) {
  const now = Date.now();
  if (now - (lastSpoke.get(key) || 0) < ms) return false;
  lastSpoke.set(key, now);
  return true;
}
const giftKey = (s) => String(s || '').trim().toLowerCase();
function handleEvent(e) {
  const rule = settings.rules[e.kind];
  const user = clean(e.user, 24) || 'friend';
  const blocked = isBlocked(e.user) || isBlocked(e.text);
  if (e.kind === 'gift' && e.platform === 'tiktok') rememberGift(e.giftName);
  // A gift with its own row overrides the general Gifts rule.
  const gr = e.kind === 'gift' ? settings.giftRules.find((r) => giftKey(r.name) && giftKey(r.name) === giftKey(e.giftName)) : null;
  const sound = gr ? gr.sound : rule?.sound;
  const speak = gr ? gr.speak : rule?.on;
  const tpl = (gr?.tpl || '').trim() || rule?.tpl || '';
  const willAct = !blocked && !!(speak || sound);
  logEvent(e, willAct);
  if (!willAct) return;

  if (e.kind === 'join') {
    if (!cooled('join:' + user, 10 * 60 * 1000)) return; // don't re-welcome on rejoin
    joinBatch.push(user);
    joinTimer ??= setTimeout(flushJoins, 4000);
    return;
  }
  if (e.kind === 'like' && !cooled('like:' + user, 60 * 1000)) return;
  const text = speak ? fill(tpl, { user, gift: clean(e.giftName, 40), count: e.count > 1 ? e.count : '', text: clean(e.text, 120) }).replace(/\s+/g, ' ') : '';
  enqueue(text, e.kind === 'gift' ? 1 : 0, sound);
}
function flushJoins() {
  joinTimer = null;
  const names = joinBatch; joinBatch = [];
  if (!names.length) return;
  const shown = names.slice(0, 3), rest = names.length - shown.length;
  const who = rest > 0 ? `${shown.join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`
    : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
  const r = settings.rules.join;
  enqueue(r.on ? fill(r.tpl, { user: who }) : '', 0, r.sound);
}

// ---------- UI ----------
function logEvent(e, spoken) {
  const row = document.createElement('div');
  if (!spoken) row.className = 'muted';
  const detail = e.kind === 'gift' ? `sent ${e.count > 1 ? e.count + ' × ' : ''}${e.giftName}`
    : e.kind === 'chat' ? `: ${e.text}` : e.kind === 'like' ? `liked × ${e.count || 1}` : e.kind === 'join' ? 'joined' : e.kind === 'share' ? 'shared' : 'followed';
  const k = document.createElement('span'); k.className = 'k'; k.textContent = e.kind;
  row.append(k, `${e.user} ${detail}`);
  $('log').prepend(row);
  while ($('log').children.length > 200) $('log').lastChild.remove();
}

let platform = 'tiktok';
function setPlatform(p) {
  platform = p;
  document.querySelectorAll('#platform button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
}
document.querySelectorAll('#platform button').forEach((b) => (b.onclick = () => setPlatform(b.dataset.p)));

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
$('connect').onclick = () => { enqueue('Voice is on'); post('/api/connect', { platform }); };
$('disconnect').onclick = () => post('/api/disconnect');
$('skip').onclick = stopSpeaking;
$('mute').onclick = () => {
  muted = !muted; $('mute').textContent = muted ? 'Unmute' : 'Mute';
  if (muted) { queue = []; stopSpeaking(); pump(); }
};

// rules
for (const [k, meta] of Object.entries(KINDS)) {
  const row = document.createElement('div'); row.className = 'rule';
  const lab = document.createElement('label');
  const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: settings.rules[k].on });
  cb.onchange = () => { settings.rules[k].on = cb.checked; persist(); };
  lab.append(cb, meta.label);
  const inp = Object.assign(document.createElement('input'), { type: 'text', value: settings.rules[k].tpl });
  inp.oninput = () => { settings.rules[k].tpl = inp.value; persist(); };
  row.append(lab, inp); $('rules').append(row);

  const sb = document.createElement('button'); sb.textContent = meta.label.replace(/s$/, '');
  sb.onclick = () => post('/api/simulate', { kind: k });
  $('sim').append(sb);
}
$('blocked').value = settings.blocked;
$('blocked').oninput = () => { settings.blocked = $('blocked').value; persist(); };

// voice
let kokoroVoices = [];
const opt = (value, text, selected) => Object.assign(document.createElement('option'), { value, textContent: text, selected });
function voiceLabel(v) {
  const [code, name] = v.split('_');
  return `${name[0].toUpperCase()}${name.slice(1)} (${code[0] === 'a' ? 'American' : 'British'} ${code[1] === 'f' ? 'female' : 'male'})`;
}
function loadVoices() {
  $('engine').value = settings.engine;
  if (settings.engine === 'kokoro') {
    $('voice').replaceChildren(...kokoroVoices.map((v) => opt(v, voiceLabel(v), v === settings.kokoroVoice)));
    $('engineNote').textContent = 'The first line takes a while: the voice model (about 90 MB) downloads once.';
  } else {
    $('voice').replaceChildren(...speechSynthesis.getVoices().map((v) => opt(v.name, `${v.name} (${v.lang})`, v.name === settings.voice)));
    $('engineNote').textContent = '';
  }
}
loadVoices(); speechSynthesis.onvoiceschanged = loadVoices;
fetch('/api/kokoro/voices').then((r) => r.json()).then((v) => { kokoroVoices = v; loadVoices(); });
$('engine').onchange = () => { settings.engine = $('engine').value; persist(); loadVoices(); };
$('voice').onchange = () => { settings[settings.engine === 'kokoro' ? 'kokoroVoice' : 'voice'] = $('voice').value; persist(); };
for (const [id, key, out] of [['rate', 'rate', 'rateV'], ['vol', 'vol', 'volV']]) {
  $(id).value = settings[key]; $(out).textContent = settings[key];
  $(id).oninput = () => { settings[key] = Number($(id).value); $(out).textContent = settings[key]; persist(); };
}

// accounts
const FIELDS = ['tiktokUsername', 'youtubeHandle', 'youtubeApiKey', 'eulerApiKey', 'youtubePollSeconds'];
function showConfig(c) {
  setPlatform(c.platform);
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
fetch('/api/config').then((r) => r.json()).then(showConfig);
$('save').onclick = async () => {
  showConfig(await post('/api/config', Object.fromEntries(FIELDS.map((f) => [f, $(f).value]))));
  $('saved').textContent = 'Saved'; setTimeout(() => ($('saved').textContent = ''), 2000);
};

// ---------- sound effects UI ----------
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const COMMON_GIFTS = ['Rose', 'TikTok', 'Finger Heart', 'Heart Me', 'GG', 'Ice Cream Cone', 'Doughnut', 'Hand Hearts', 'Perfume',
  'Corgi', 'Money Gun', 'Swan', 'Train', 'Lion', 'Universe', 'Galaxy', 'Rosa', 'Drama Queen', 'Sports Car', 'Interstellar'];
let library = [];   // your files in the sounds folder
let catalog = [];   // full TikTok gift list, cached by the server after a TikTok connect
let seenGifts = JSON.parse(localStorage.getItem('livevoice-gifts') || '[]');

function refreshGiftNames() {
  const names = new Set([...COMMON_GIFTS, ...catalog.map((g) => g.name), ...seenGifts]);
  $('giftNames').replaceChildren(...[...names].sort((a, b) => a.localeCompare(b)).map((n) => el('option', { value: n })));
  $('giftNote').textContent = catalog.length ? `${catalog.length} TikTok gifts loaded. Click the Gift name box to pick one.`
    : 'Connect to a TikTok live once and the full TikTok gift list appears here. You can also type any gift name.';
}
function rememberGift(name) {
  if (!name || seenGifts.includes(name)) return;
  seenGifts.push(name);
  localStorage.setItem('livevoice-gifts', JSON.stringify(seenGifts.slice(-300)));
  refreshGiftNames();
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
    el('button', { className: 'small', textContent: 'Play', onclick: () => playSound(r.sound, undefined, false) }),
    el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl,
    el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', giftName: r.name || 'Rose' }) }),
    el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings.giftRules.splice(i, 1); persist(); renderSounds(); } }));
}
function renderSounds() {
  $('soundLib').replaceChildren(...library.map((f) => el('div', { className: 'item' },
    el('span', { className: 'name', textContent: f }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => playSound(f, undefined, false) }),
    el('button', { className: 'small', textContent: 'Delete', onclick: async () => {
      if (!confirm(`Delete "${f}"? Anything using it will go silent.`)) return;
      await fetch('/api/sounds/' + encodeURIComponent(f), { method: 'DELETE' });
      loadLibrary();
    } }))));
  $('kindSounds').replaceChildren(...Object.entries(KINDS).map(([k, meta]) => el('div', { className: 'krow' },
    el('span', { textContent: meta.label }),
    soundSelect(settings.rules[k].sound, (v) => { settings.rules[k].sound = v; persist(); }),
    el('button', { className: 'small', textContent: 'Play', onclick: () => playSound(settings.rules[k].sound, undefined, false) }))));
  $('giftRules').replaceChildren(...settings.giftRules.map(giftRow));
}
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
  loadLibrary();
};
$('addGift').onclick = () => {
  settings.giftRules.push({ name: '', sound: 'builtin:sparkle', speak: true, tpl: '' });
  persist(); renderSounds();
  $('giftRules').lastChild.querySelector('input').focus();
};
$('sfxVol').value = settings.sfxVol; $('sfxV').textContent = settings.sfxVol;
$('sfxVol').oninput = () => { settings.sfxVol = Number($('sfxVol').value); $('sfxV').textContent = settings.sfxVol; persist(); };
renderSounds(); refreshGiftNames(); loadLibrary();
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
  let line = `Listening to ${name} · ${ev}`;
  const p = live.pulse;
  if (live.platform === 'youtube') {
    line = p ? `Checked YouTube chat ${ago(p.at)} (check #${p.polls}, next in about ${Math.round(p.waitMs / 1000)}s) · ${p.seen} new chat item${p.seen === 1 ? '' : 's'} since connecting · ${live.events} in the activity list`
      : 'Connected. Waiting for the first chat check...';
  }
  $('liveLine').textContent = line;
}
setInterval(renderLive, 1000);

// live feed from the server
const es = new EventSource('/events');
es.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.type === 'status') {
    $('statusMsg').textContent = d.message; $('status').className = d.state; showStatusHelp(d);
    const justConnected = d.state === 'connected' && live.state !== 'connected';
    if (d.state !== 'connected' || justConnected) { live.pulse = null; live.events = 0; live.lastEventAt = 0; }
    live.state = d.state; live.platform = d.platform || '';
    if (justConnected) enqueue(`Connected to ${d.platform === 'youtube' ? 'YouTube' : 'TikTok'}. Listening now.`, 1);
    renderLive();
  }
  else if (d.type === 'pulse') { live.pulse = d; renderLive(); }
  else if (d.type === 'gifts') { catalog = d.gifts; refreshGiftNames(); }
  else if (d.type === 'event') { live.events++; live.lastEventAt = Date.now(); handleEvent(d); renderLive(); }
};
