import { LiveSession } from './session.mjs';
import { bindIdleReminder } from './idle-reminder.mjs';
import { HistoryView } from './history.mjs';
import { KINDS, PLATFORM_NAME } from './settings.mjs';
import { isEnabled, setEnabled } from './enabled.mjs';
import { PlaybackWindow } from './timing.mjs';
import type { Platform, EventKind, LiveEvent, LiveStatus, StreamMessage } from '../contracts.js';
import { createPlayback, RANK } from './playback.mjs';
import { $, el, input } from './dom.mjs';
import { syncLogs, trimLogs, receiveLog, clearLogView } from './logs.mjs';
import { clog, post, errorMessage } from './requests.mjs';
import { bindAudioControls } from './audio-controls.mjs';
import { bindAccounts } from './accounts.mjs';
import { loadPreferences } from './preferences.mjs';
import { createAnnouncements } from './announcements.mjs';

const { settings, persist, saveSettings, accountStatus } = await loadPreferences();
const C = settings.common;

// ---------- theme (Day / System / Night) ----------
function setTheme(t: string, save = true) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('livevoice-theme', t);
  document.querySelectorAll<HTMLElement>('#theme button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  if (save && C.theme !== t) { C.theme = t; persist(); }
}
document.querySelectorAll<HTMLElement>('#theme button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.t || 'system')));
setTheme(C.theme || document.documentElement.dataset.theme || 'system', false);

// Skips are counted and summarised every 15 seconds, so a busy live does not bury the log.
const skips = new Map<string, { n: number; ex: string[] }>();
let queuedOverflow = 0;
function noteSkip(reason: string, example?: string) {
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

let muted = false;
const playbackWindow = new PlaybackWindow();
const playback = createPlayback({
  C, clog, noteSkip, isMuted: () => muted, overflow: () => queuedOverflow++,
});
const { enqueue, pump, stopSpeaking } = playback;

function clearPlayback() {
  clearJoins();
  playback.clear();
  clearGifts();
}

// Only presentation waits for a frame. Audio and cancellation are immediate.
interface ActivityRow { t: number; e: LiveEvent; spoken: boolean; why: string }
const activity = new HistoryView($('log'), renderActivity);
let activityFrame: number | null = null;
function flushActivity() {
  activityFrame = null;
  renderLive();
}
function scheduleActivity() {
  if (activityFrame === null) activityFrame = requestAnimationFrame(flushActivity);
}
// ---------- UI ----------
function logEvent(e: LiveEvent, spoken: boolean, why: string) {
  activity.add({ t: Date.now(), e, spoken, why });
}
function renderActivity({ t, e, spoken, why }: ActivityRow) {
  const row = el('div', { className: spoken ? '' : 'muted', title: why || '' });
  row.dataset.platform = e.platform;
  row.dataset.at = String(t);
  const who = e.user || 'someone';
  const detail = e.kind === 'gift' ? `sent ${e.count && e.count > 1 ? e.count + ' × ' : ''}${e.giftName}${e.to ? ' to ' + e.to : ''}`
    : e.kind === 'rush' ? `sent ${e.count} gift${e.count === 1 ? '' : 's'} (${e.total || 0} diamonds) to ${e.recipients} different people`
    : e.kind === 'powershare' ? `power shared × ${e.shares}`
    : e.kind === 'share' ? (e.shares && e.shares > 1 ? `shared × ${e.shares}` : 'shared')
    : e.kind === 'chat' ? `: ${e.text}` : e.kind === 'like' ? `liked × ${e.count || 1}` : e.kind === 'join' ? 'joined' : e.kind === 'subscribe' ? 'subscribed' : e.platform === 'youtube' ? 'became a member' : 'followed';
  const tag = e.kind === 'powershare' ? 'power share' : e.kind === 'rush' ? 'gift rush' : e.kind;
  row.append(el('span', { className: 'k k-' + e.kind, textContent: tag }), `${who} ${detail}`);
  return row;
}

// The whole page follows the platform: its rules, test buttons, sounds and account boxes.
let platform: Platform = 'tiktok';
let previewOwner = crypto.randomUUID();
const connectionOwnerKey = 'streamsay-live-owner';
const live = new LiveSession((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'reload'
  ? sessionStorage.getItem(connectionOwnerKey) : null);
const reminder = bindIdleReminder({
  rule: settings.tiktok.reminder, persist,
  listening: () => live.audible && live.platform === 'tiktok',
  muted: () => muted, idle: playback.isIdle, speak: text => enqueue(text),
});

const { mentionsMe, loadAccounts, saveAccounts } = bindAccounts(accountStatus);
const { renderSounds, rememberGift, setCatalog } = bindAudioControls({
  settings, playback, persist, getPlatform: () => platform, previewOwner: () => previewOwner,
});
const { handleEvent, clearJoins, clearGifts, resetCooldowns, trimCooldowns } = createAnnouncements({
  settings, playbackWindow, enqueue, isMuted: () => muted, mentionsMe, rememberGift,
  logEvent, countHidden, noteSkip, clog, setGiftGathering: playback.setGiftGathering,
});

function setPlatform(p: Platform, save = false) {
  platform = p;
  document.documentElement.dataset.platform = p;
  localStorage.setItem('livevoice-platform', p);
  document.querySelectorAll<HTMLButtonElement>('#platform button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
  document.querySelectorAll<HTMLElement>('[data-for]').forEach((n) => (n.hidden = n.dataset.for !== p));
  document.querySelectorAll<HTMLElement>('[data-name]').forEach((n) => (n.textContent = PLATFORM_NAME[p]));
  renderRules(); renderSims(); renderSounds(); renderActivityFilter();
  if (save) void saveAccounts(p);
}
document.querySelectorAll<HTMLButtonElement>('#platform button').forEach((b) => (b.onclick = () => setPlatform(b.dataset.p as Platform, true)));

$('connect').onclick = () => {
  const startedAt = Date.now();
  previewOwner = crypto.randomUUID();
  live.owner = crypto.randomUUID();
  sessionStorage.setItem(connectionOwnerKey, live.owner);
  live.transition({ state: 'idle', platform: null, owner: null });
  reminder.sync();
  clearPlayback();
  resetCooldowns();
  const owner = live.owner;
  void saveAccounts(undefined, { platform, owner, startedAt, current: () => live.owner === owner });
};
$('disconnect').onclick = () => {
  previewOwner = crypto.randomUUID();
  live.owner = null;
  sessionStorage.removeItem(connectionOwnerKey);
  live.transition({ state: 'idle', platform: null, owner: null });
  reminder.sync();
  clearPlayback();
  post('/api/disconnect').catch((err) => clog('error', 'app', errorMessage(err)));
};
$('skip').onclick = stopSpeaking;
$('mute').onclick = () => {
  muted = !muted; $('mute').textContent = muted ? 'Unmute' : 'Mute';
  clog('info', 'voice', muted ? 'Muted' : 'Unmuted');
  previewOwner = crypto.randomUUID(); // discard delayed tests from before this transition
  if (muted) clearPlayback();
  else playbackWindow.resume();
  reminder.sync();
};
$('saveAll').onclick = async () => { await saveAccounts(); await saveSettings(); };

// rules (what to say), different for each platform
function renderRules() {
  $('rules').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) => {
    const r = settings[platform].rules[k];
    const cb = el('input', { type: 'checkbox', checked: isEnabled(settings[platform], k) });
    cb.onchange = () => { setKindOn(k as EventKind, cb.checked); }; // the same switch as the Show chip on Live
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
  const words = input('blockedNew').value.split(',').map((w) => w.trim()).filter(Boolean);
  const fresh = words.filter((w) => !C.blockedWords.some((x) => x.toLowerCase() === w.toLowerCase()));
  C.blockedWords.push(...fresh);
  input('blockedNew').value = '';
  if (fresh.length) { persist(); clog('info', 'rules', `Blocked word added: ${fresh.map((w) => `"${w}"`).join(', ')}`); }
  renderBlocked();
}
// The one on/off switch per kind of event. The Show chips on Live and the switches under Messages both call this.
// Off: not spoken, no sound, not listed. On: all three come back.
function setKindOn(k: EventKind, on: boolean) {
  applyKindOn(platform, k, on);
  activityChannel.postMessage({ platform, kind: k, on });
  clog('info', 'rules', `${KINDS[platform][k]?.label || k} turned ${on ? 'on' : 'off'}${on ? '' : ': it will not be spoken, played or listed'}`);
  persist();
  renderRules(); renderActivityFilter();
}
function applyKindOn(p: Platform, kind: EventKind, on: boolean) {
  if (on && !isEnabled(settings[p], kind)) playbackWindow.enable(p, kind);
  setEnabled(settings[p], kind, on);
  if (on) return;
  if (p === 'tiktok' && kind === 'join') clearJoins();
  playback.cancelKind(p, kind);
  if (p === 'tiktok' && kind === 'gift') clearGifts();
  activity.removeWhere(({ e }) => e.platform === p && e.kind === kind);
}
const activityChannel = new BroadcastChannel('streamsay-activity');
activityChannel.onmessage = ({ data: { platform: p, kind, on } }: MessageEvent<{ platform: Platform; kind: EventKind; on: boolean }>) => {
  if (!KINDS[p]?.[kind]) return;
  applyKindOn(p, kind, on);
  if (p === platform) { renderRules(); renderActivityFilter(); }
};
// Show chips on the Live activity card: pressed = shown and spoken
const hiddenCount: Record<string, number> = {}, filterButtons: Record<string, HTMLButtonElement> = {};
function filterLabel(k: string) {
  const meta = KINDS[platform][k as EventKind] || { label: k }, n = hiddenCount[platform + ':' + k] || 0;
  return !isEnabled(settings[platform], k) && n ? `${meta.label} · ${n} ignored` : meta.label;
}
function renderActivityFilter() {
  const S = settings[platform];
  for (const k of Object.keys(filterButtons)) delete filterButtons[k];
  $('activityFilter').replaceChildren(...Object.keys(KINDS[platform]).map((k) => {
    const b = el('button', { type: 'button', className: 'fchip', textContent: filterLabel(k) });
    b.setAttribute('aria-pressed', String(isEnabled(S, k)));
    b.onclick = () => setKindOn(k as EventKind, !isEnabled(settings[platform], k));
    filterButtons[k] = b;
    return b;
  }));
}
let hiddenDirty = false;
function countHidden(p: Platform, k: EventKind) { hiddenCount[p + ':' + k] = (hiddenCount[p + ':' + k] || 0) + 1; hiddenDirty = true; }
setInterval(() => { // update the counts in place, so a click is never lost to a redraw
  if (!hiddenDirty) return; hiddenDirty = false;
  for (const [k, b] of Object.entries(filterButtons)) b.textContent = filterLabel(k);
}, 2000);

$('blockedAdd').onclick = addBlocked;
$('blockedNew').onkeydown = (ev) => { if (ev.key === 'Enter') addBlocked(); };
renderBlocked();
input('skipDefault').checked = C.skipDefaultNames;
$('skipDefault').onchange = () => { C.skipDefaultNames = input('skipDefault').checked; persist(); };
input('skipRepeats').checked = C.skipRepeatedChat;
$('skipRepeats').onchange = () => { C.skipRepeatedChat = input('skipRepeats').checked; persist(); };
// Shares and gift rushes: how long to wait, and how many make a "power share" or a "gift rush"
for (const [key, id] of Object.entries({ shareWaitSec: 'burstShareWait', powerShareAt: 'burstPowerAt', giftGatherSec: 'burstGather', rushRecipients: 'burstRush' })) {
  const field = input(id);
  const setting = key as keyof typeof settings.tiktok.bursts;
  field.value = String(settings.tiktok.bursts[setting]);
  field.oninput = () => { // an empty or half-typed box keeps the last good value; 0 switches that part off
    const n = Number(field.value);
    if (field.value === '' || !Number.isFinite(n) || n < 0) return;
    settings.tiktok.bursts[setting] = n; persist();
  };
  field.onblur = () => { field.value = String(settings.tiktok.bursts[setting]); };
}

// ---------- links to get the API keys, shown right in the status box when a key is the problem ----------
const LINKS: Record<string, [string, string, boolean]> = {
  ytApi: ['Turn on YouTube API', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', true],
  ytKey: ['Get API key', 'https://console.cloud.google.com/apis/credentials', true],
  euler: ['Get Euler Stream key', 'https://www.eulerstream.com/dashboard', false],
};
function showStatusHelp(d: LiveStatus) {
  const links = [];
  if (d.state === 'error' && d.platform === 'youtube' && /API key|YouTube Data API/i.test(d.message)) links.push(LINKS.ytApi, LINKS.ytKey);
  if (/Euler/i.test(d.message)) links.push(LINKS.euler);
  $('statusActions').hidden = !links.length;
  $('statusActions').replaceChildren(...links.map(([text, href, primary]) =>
    el('a', { className: 'btn' + (primary ? ' primary' : ''), textContent: text, href, target: '_blank', rel: 'noopener' })));
}

// ---------- connection proof: heartbeat line + spoken confirmation ----------
const ago = (t: number) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`; };
function renderLive() {
  const on = live.state === 'connected';
  $('liveLine').hidden = !on;
  $('ytNote').hidden = !(on && live.platform === 'youtube');
  if (!on) return;
  const name = live.platform === 'youtube' ? 'YouTube' : 'TikTok';
  const ev = live.events ? `${live.events} event${live.events > 1 ? 's' : ''} received, last ${ago(live.lastEventAt)}` : 'no events yet';
  if (!live.audible) { $('liveLine').textContent = name + ' · ' + ev; return; }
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
  activity.trim();
  trimCooldowns();
}, 1000);

// ---------- navigation: Live, Messages, Sound & voice, Accounts, Log ----------
function showPanel(name: string) {
  document.querySelectorAll<HTMLElement>('.panel').forEach((p) => p.classList.toggle('on', p.id === 'panel-' + name));
  document.querySelectorAll<HTMLElement>('.nav button').forEach((b) => { b.classList.toggle('on', b.dataset.nav === name); b.toggleAttribute('aria-current', b.dataset.nav === name); });
  if (name === 'log') $('logBadge').hidden = true;
  localStorage.setItem('livevoice-panel', name);
  scrollTo({ top: 0 });
}
document.querySelectorAll<HTMLElement>('.nav button').forEach((b) => (b.onclick = () => showPanel(b.dataset.nav || 'live')));
const savedPanel = localStorage.getItem('livevoice-panel') || 'live';
showPanel(['live', 'messages', 'audio', 'accounts', 'log'].includes(savedPanel) ? savedPanel : 'live');

// ---------- start: show the saved platform, then listen to the server ----------
setPlatform(await loadAccounts(platform));

// If the page is newer than the running server (after an update), say so instead of failing quietly.
const NEEDS_SERVER_VERSION = 11;
fetch('/api/version').then((r) => (r.ok ? r.json() : { version: 0 })).catch(() => ({ version: 0 }))
  .then((v) => {
    if (v.version < NEEDS_SERVER_VERSION || !v.appVersion) {
      $('restartBanner').hidden = false;
      clog('warn', 'app', 'The server is older than this page. Restart StreamSay.');
    }
    if (!v.appVersion) return;
    for (const credit of document.querySelectorAll('.credit')) {
      credit.querySelector('.app-version')!.textContent = 'V' + v.appVersion;
      credit.setAttribute('aria-label', 'Made by coachAOG with love, version ' + v.appVersion);
    }
  });

function lockPlatform(active: Platform | null) {
  for (const button of document.querySelectorAll<HTMLButtonElement>('#platform button')) {
    button.disabled = !!active && button.dataset.p !== active;
    button.title = button.disabled ? 'Disconnect before switching platforms' : '';
  }
}
const es = new EventSource('/events');
es.onerror = () => {
  lockPlatform(null);
  live.transition({ state: 'error', platform: null, owner: null });
  reminder.sync();
  clearPlayback();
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
  const d: StreamMessage = JSON.parse(m.data);
  if (d.type === 'status') {
    if (d.logRun) syncLogs(d.logRun);
    $('statusMsg').textContent = d.message; $('status').className = d.state; showStatusHelp(d);
    document.body.dataset.state = d.state;
    $('pillText').textContent = d.state === 'connected' ? `Connected to ${d.platform ? PLATFORM_NAME[d.platform] : 'live'}` : d.state === 'connecting' ? 'Connecting...' : d.state === 'error' ? 'Problem, see Live' : 'Not connected';
    const { stop, announce } = live.transition(d);
    if (stop || announce) reminder.sync();
    if (d.state === 'connected' && !live.audible) {
      $('pillText').textContent = 'Connected in another tab';
      $('statusMsg').textContent = d.message + '. This tab is silent. Click Connect to take over playback.';
    }
    if (stop) { clearPlayback(); resetCooldowns(); }
    const busy = ['connecting', 'connected'].includes(d.state);
    if (busy && d.platform && platform !== d.platform) setPlatform(d.platform);
    lockPlatform(busy ? d.platform : null);
    if (announce) enqueue(`Connected to ${d.platform === 'youtube' ? 'YouTube' : 'TikTok'}. Listening now.`, RANK.system);
    renderLive();
  }
  else if (d.type === 'pulse' && live.state === 'connected' && live.platform === d.platform) { live.pulse = d; renderLive(); }
  else if (d.type === 'shareActivity' && d.owner === live.owner) reminder.restart();
  else if (d.type === 'gifts') setCatalog(d.gifts);
  else if (d.type === 'log') receiveLog(d.entry);
  else if (d.type === 'logcleared') clearLogView(d.through);
  else if (d.type === 'event') {
    if (d.simulated) {
      if (!d.owner || d.owner === previewOwner) handleEvent(d);
      return;
    }
    if (live.receive(d)) {
      if (d.kind === 'like') reminder.restart();
      handleEvent(d);
    }
    scheduleActivity();
  }
};
