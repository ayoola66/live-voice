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
  rules: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { on: v.on, tpl: v.tpl, ...(saved.rules?.[k] || {}) }])),
  blocked: saved.blocked || '',
  voice: saved.voice || '',
  rate: saved.rate ?? 1,
  vol: saved.vol ?? 1,
};
const persist = () => localStorage.setItem('livevoice', JSON.stringify(settings));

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
let queue = [];      // { text, priority }
let speaking = false;
let muted = false;
function enqueue(text, priority = 0) {
  if (!text || muted) return;
  if (queue.length >= MAX_QUEUE) {
    if (!priority) return;                               // busy: drop low-priority lines
    const i = queue.findLastIndex((q) => !q.priority);   // make room for a gift
    if (i >= 0) queue.splice(i, 1);
  }
  if (priority) {
    const i = queue.findIndex((q) => !q.priority);
    queue.splice(i < 0 ? queue.length : i, 0, { text, priority });
  } else queue.push({ text, priority });
  pump();
}
function pump() {
  $('queueInfo').textContent = `Queue: ${queue.length}`;
  if (speaking || !queue.length) return;
  const { text } = queue.shift();
  const u = new SpeechSynthesisUtterance(text);
  const v = speechSynthesis.getVoices().find((x) => x.name === settings.voice);
  if (v) u.voice = v;
  u.rate = settings.rate; u.volume = settings.vol;
  speaking = true;
  const done = () => { speaking = false; pump(); };
  u.onend = done; u.onerror = done;
  speechSynthesis.speak(u);
  $('queueInfo').textContent = `Queue: ${queue.length}`;
}

// ---------- turning events into speech ----------
let joinBatch = [], joinTimer = null;
const lastSpoke = new Map(); // per-user cooldowns for likes and joins
function cooled(key, ms) {
  const now = Date.now();
  if (now - (lastSpoke.get(key) || 0) < ms) return false;
  lastSpoke.set(key, now);
  return true;
}
function handleEvent(e) {
  const rule = settings.rules[e.kind];
  const user = clean(e.user, 24) || 'friend';
  const blocked = isBlocked(e.user) || isBlocked(e.text);
  const willSpeak = rule?.on && !blocked;
  logEvent(e, willSpeak);
  if (!willSpeak) return;

  if (e.kind === 'join') {
    if (!cooled('join:' + user, 10 * 60 * 1000)) return; // don't re-welcome on rejoin
    joinBatch.push(user);
    joinTimer ??= setTimeout(flushJoins, 4000);
    return;
  }
  if (e.kind === 'like' && !cooled('like:' + user, 60 * 1000)) return;
  const text = fill(rule.tpl, { user, gift: clean(e.giftName, 40), count: e.count > 1 ? e.count : '', text: clean(e.text, 120) });
  enqueue(text.replace(/\s+/g, ' '), e.kind === 'gift' ? 1 : 0);
}
function flushJoins() {
  joinTimer = null;
  const names = joinBatch; joinBatch = [];
  if (!names.length) return;
  const shown = names.slice(0, 3), rest = names.length - shown.length;
  const who = rest > 0 ? `${shown.join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`
    : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
  enqueue(fill(settings.rules.join.tpl, { user: who }));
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
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
}
document.querySelectorAll('.seg button').forEach((b) => (b.onclick = () => setPlatform(b.dataset.p)));

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
$('connect').onclick = () => { enqueue('Voice is on'); post('/api/connect', { platform }); };
$('disconnect').onclick = () => post('/api/disconnect');
$('skip').onclick = () => speechSynthesis.cancel();
$('mute').onclick = () => {
  muted = !muted; $('mute').textContent = muted ? 'Unmute' : 'Mute';
  if (muted) { queue = []; speechSynthesis.cancel(); pump(); }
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
function loadVoices() {
  const voices = speechSynthesis.getVoices();
  $('voice').replaceChildren(...voices.map((v) => Object.assign(document.createElement('option'), { value: v.name, textContent: `${v.name} (${v.lang})`, selected: v.name === settings.voice })));
}
loadVoices(); speechSynthesis.onvoiceschanged = loadVoices;
$('voice').onchange = () => { settings.voice = $('voice').value; persist(); };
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
  $('ytKeyState').textContent = c.has_youtubeApiKey ? '(saved)' : '(not set)';
  $('euKeyState').textContent = c.has_eulerApiKey ? '(saved)' : '(not set)';
}
fetch('/api/config').then((r) => r.json()).then(showConfig);
$('save').onclick = async () => {
  showConfig(await post('/api/config', Object.fromEntries(FIELDS.map((f) => [f, $(f).value]))));
  $('saved').textContent = 'Saved'; setTimeout(() => ($('saved').textContent = ''), 2000);
};

// live feed from the server
const es = new EventSource('/events');
es.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.type === 'status') { $('status').textContent = d.message; $('status').className = d.state; }
  else if (d.type === 'event') handleEvent(d);
};
