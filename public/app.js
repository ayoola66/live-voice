import { LiveSession } from './session.mjs';
import { HistoryView } from './history.mjs';
import { foldFancy, clean, speakableName } from './names.mjs';
import { KINDS, PLATFORM_NAME, buildSettings, fromOldBrowserStorage } from './settings.mjs';
import { isEnabled, setEnabled } from './enabled.mjs';
import { pickGiftRule } from './gifts.mjs';
import { PlaybackWindow, expiresAt } from './timing.mjs';
import { createPlayback, BUILTIN, RANK } from './playback.mjs';
import { $, el, input, select, HISTORY_MS } from './dom.mjs';
import { syncLogs, trimLogs, receiveLog, clearLogView } from './logs.mjs';
const errorMessage = (err) => err instanceof Error ? err.message : String(err);
async function post(url, body) {
    try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        if (!r.ok)
            throw new Error((await r.json().catch(() => ({}))).error || 'Local request failed (' + r.status + ')');
        return await r.json();
    }
    catch (err) {
        clog('error', 'app', errorMessage(err));
        if (url === '/api/connect' || url === '/api/disconnect') {
            $('statusMsg').textContent = errorMessage(err);
            $('pillText').textContent = 'Check connection';
            document.body.dataset.state = 'error';
        }
    }
}
// Everything that happens is written to the Log card (and to streamsay.log on disk) through the server.
const clog = (level, src, msg) => { fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level, src, msg }) }).catch(() => { }); };
const revisionHeader = 'X-Settings-Revision';
let revision = '', settingsError = '', accountError = '';
let settings, firstRun = false;
try {
    const response = await fetch('/api/settings', { cache: 'no-store' });
    const saved = await response.json();
    if (!response.ok)
        throw new Error(saved?.error || 'Cannot read settings. Reload StreamSay.');
    const token = response.headers.get(revisionHeader);
    if (!token)
        throw new Error('Restart StreamSay and reload this tab.');
    firstRun = saved === null;
    settings = buildSettings(firstRun ? fromOldBrowserStorage() : saved);
    revision = token;
}
catch (err) {
    // Never write these temporary defaults, even on Save or pagehide.
    settings = buildSettings({});
    settingsError = 'Settings unavailable. Saving disabled. ' + errorMessage(err);
}
const C = settings.common;
let saveTimer, dirty = false, saving = false;
function setSaveState(text = '') {
    const error = [settingsError, accountError].filter(Boolean).join(' ');
    $('saveState').textContent = error || text;
    $('saveState').className = error ? 'bad' : '';
}
const timeNow = () => new Date().toLocaleTimeString([], { hour12: false });
function persist() {
    if (!revision)
        return;
    dirty = true;
    setSaveState('Saving...');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 400);
}
async function saveSettings() {
    clearTimeout(saveTimer);
    if (!revision)
        return;
    if (saving) {
        dirty = true;
        return;
    }
    saving = true;
    dirty = false;
    try {
        const body = JSON.stringify(settings);
        const r = await fetch('/api/settings', {
            method: 'PUT', headers: { 'Content-Type': 'application/json', [revisionHeader]: revision },
            body, keepalive: new Blob([body]).size <= 65536,
        });
        if (!r.ok) {
            if (r.status === 409 || r.status === 428)
                revision = '';
            throw new Error((await r.json().catch(() => ({}))).error || 'server said ' + r.status);
        }
        revision = r.headers.get(revisionHeader) || '';
        if (!revision)
            throw new Error('Reload before making more edits.');
        settingsError = '';
        if (!dirty)
            setSaveState('✓ Saved ' + timeNow());
    }
    catch (err) {
        dirty = true;
        settingsError = 'Settings not saved. ' + errorMessage(err);
        setSaveState();
        clog('error', 'app', settingsError);
        return;
    }
    finally {
        saving = false;
    }
    if (dirty)
        return saveSettings();
}
addEventListener('pagehide', () => { if (dirty)
    saveSettings(); });
if (revision && firstRun)
    saveSettings();
else if (revision)
    setSaveState('✓ Settings loaded');
else
    setSaveState();
// ---------- theme (Day / System / Night) ----------
function setTheme(t, save = true) {
    document.documentElement.dataset.theme = t;
    localStorage.setItem('livevoice-theme', t);
    document.querySelectorAll('#theme button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    if (save && C.theme !== t) {
        C.theme = t;
        persist();
    }
}
document.querySelectorAll('#theme button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.t || 'system')));
setTheme(C.theme || document.documentElement.dataset.theme || 'system', false);
// Skips are counted and summarised every 15 seconds, so a busy live does not bury the log.
const skips = new Map();
let queuedOverflow = 0;
function noteSkip(reason, example) {
    const s = skips.get(reason) || { n: 0, ex: [] };
    s.n++;
    if (example && s.ex.length < 3 && !s.ex.includes(example))
        s.ex.push(example);
    skips.set(reason, s);
}
setInterval(() => {
    for (const [reason, s] of skips)
        clog('skip', 'rules', `Not spoken (${s.n}): ${reason}${s.ex.length ? `. For example: ${s.ex.join(', ')}` : ''}`);
    skips.clear();
    if (queuedOverflow) {
        clog('warn', 'voice', `Skipped ${queuedOverflow} announcement${queuedOverflow === 1 ? '' : 's'} in the last 15 seconds because activity arrived faster than it could be read.`);
        queuedOverflow = 0;
    }
}, 15000);
// ---------- cleaning text before it is spoken ----------
// clean() and speakableName() live in names.mjs: they also turn fancy-font letters back into plain ones.
function isBlocked(s = '') {
    const raw = String(s || '').toLowerCase();
    const plain = foldFancy(raw).toLowerCase(); // a blocked word written in a fancy font is still blocked
    return C.blockedWords.some((w) => { const b = w.toLowerCase(); return raw.includes(b) || plain.includes(b); });
}
const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
let muted = false;
const playbackWindow = new PlaybackWindow();
const playback = createPlayback({
    C, clog, noteSkip, isMuted: () => muted, overflow: () => queuedOverflow++,
});
const { enqueue, pump, stopSpeaking } = playback;
function clearJoins() {
    if (joinTimer !== null)
        clearTimeout(joinTimer);
    joinTimer = null;
    joinBatch = [];
}
function clearPlayback() {
    clearJoins();
    playback.clear();
}
// ---------- turning events into speech ----------
let joinBatch = [], joinTimer = null;
const lastSpoke = new Map(); // per-user cooldowns for likes and joins
function cooled(key, ms) {
    const now = Date.now();
    if (now - (lastSpoke.get(key) || 0) < ms)
        return false;
    lastSpoke.delete(key);
    lastSpoke.set(key, now);
    if (lastSpoke.size > 50_000)
        lastSpoke.delete(lastSpoke.keys().next().value);
    return true;
}
// "Hello!", "hello" and "HELLO!!" count as the same message
const sameText = (s = '') => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/(.)\1{2,}/g, '$1$1').trim();
// @mentions of you: "@coachaog" in a TikTok comment, or your YouTube handle
let myNames = {};
const mentionsMe = (platform, text = '') => {
    const name = String(myNames[platform] || '').replace(/^@/, '').trim().toLowerCase();
    return !!name && String(text || '').toLowerCase().includes('@' + name);
};
function handleEvent(e) {
    const S = settings[e.platform] || settings.tiktok;
    const rule = S.rules[e.kind];
    const label = KINDS[e.platform]?.[e.kind]?.label || e.kind;
    // Switched off (Show chip on Live, or the switch under Messages): nothing is spoken, no sound plays, nothing is listed.
    if (!isEnabled(S, e.kind) || !playbackWindow.accepts(e))
        return countHidden(e.platform, e.kind);
    const deadline = expiresAt(e);
    if (deadline <= Date.now())
        return noteSkip('announcement expired before playback');
    const sn = speakableName(e.user); // fancy fonts become plain letters; names the voice cannot say are not spoken
    const nameless = !sn.ok;
    const user = nameless ? 'friend' : sn.name;
    if (sn.ok && sn.changed)
        noteFancyName(e.user, sn.name);
    const giftLike = e.kind === 'gift' || e.kind === 'rush'; // thanked even when the name cannot be said ("friend")
    if (e.kind === 'gift' && e.platform === 'tiktok')
        rememberGift(e.giftName);
    // A gift with its own row (Money Gun, Corgi ...) always uses that row, whatever it is worth. A gift without one
    // reaches the highest big-gift tier its value allows; otherwise the general Gifts rule. (See gifts.mjs.)
    const total = Number(e.total) || 0;
    const { row: gr, tier, reached, pick } = pickGiftRule(S, { kind: e.kind, giftName: e.giftName, total });
    const sound = pick ? pick.sound : rule?.sound;
    const speak = pick ? pick.speak : rule?.on;
    const tpl = (pick?.tpl || '').trim() || rule?.tpl || '';
    let why = '';
    const identity = JSON.stringify([e.platform, !!e.simulated, e.userId || e.user]);
    if (isBlocked(e.user) || isBlocked(e.text))
        why = 'name or message has a blocked word';
    else if (muted)
        why = 'Mute is on';
    else if (!speak && !sound)
        why = `"${label}" is turned off`;
    else if (nameless && !giftLike && e.kind !== 'subscribe' && C.skipDefaultNames)
        why = sn.reason === 'unreadable' ? 'name is in letters the voice cannot say and could not be converted' : sn.reason === 'short' ? 'name is a single letter' : 'person has no real name (like user68465466)';
    else if (e.kind === 'chat' && !clean(e.text, 120))
        why = 'message has no readable text (emoji only, or empty)';
    else if (e.kind === 'chat' && C.skipRepeatedChat && !cooled(`chat:${identity}|${sameText(e.text)}`, HISTORY_MS))
        why = 'same message repeated by this person within 5 minutes';
    else if (e.kind === 'join' && !cooled('join:' + identity, HISTORY_MS))
        why = 'already welcomed in the last 5 minutes';
    else if (e.kind === 'like' && !cooled('like:' + identity, 60 * 1000))
        why = 'liked again within a minute';
    logEvent(e, !why, why);
    if (why)
        return noteSkip(why, e.user || '(no name)');
    if (e.kind === 'rush' && tier)
        clog('info', 'rules', `Gift rush is worth ${total} diamonds in all, which reached your "at least ${tier.min}" tier, so that tier's message and sound are used`);
    if (e.kind === 'gift')
        clog('info', 'rules', gr ? `Gift "${e.giftName}" (worth ${total}) matched your "${gr.name}" row${reached ? `, so that row is used instead of the "at least ${reached.min}" tier` : ''}` : tier ? `Gift "${e.giftName}" is worth ${total}, which reached your "at least ${tier.min}" tier` : `Gift "${e.giftName}" (worth ${total}) has no tier or row of its own, so the general Gifts rule is used`);
    if (e.kind === 'join') {
        joinBatch.push({ user, deadline });
        joinTimer ??= setTimeout(flushJoins, 4000);
        return;
    }
    const text = speak ? fill(tpl, { user, gift: clean(e.giftName, 40), count: e.count && e.count > 1 ? e.count : '', total: total || '', text: clean(e.text, 120), recipients: e.recipients || '', shares: e.shares && e.shares > 1 ? e.shares : '' }).replace(/\s+/g, ' ').trim() : '';
    // A comment that @mentions you jumps ahead of other comments
    const rank = e.kind === 'chat' && mentionsMe(e.platform, e.text) ? RANK.mention : (RANK[e.kind] ?? RANK.chat);
    if (rank === RANK.mention)
        clog('info', 'rules', `Comment from ${user} mentions you, so it is read before other comments`);
    enqueue(text, rank, sound, { platform: e.platform, kind: e.kind, deadline });
}
// Say once in the Log when a fancy-font name is being read as plain letters, so it is clear what happened.
const fancySeen = new Set();
function noteFancyName(raw, plain) {
    if (fancySeen.has(raw))
        return;
    if (fancySeen.size > 500)
        fancySeen.clear();
    fancySeen.add(raw);
    clog('info', 'rules', `Fancy-font name "${raw}" is read as "${plain}"`);
}
function flushJoins() {
    joinTimer = null;
    const now = Date.now();
    const pending = joinBatch.filter((entry) => entry.deadline > now);
    joinBatch = [];
    if (!pending.length || !isEnabled(settings.tiktok, 'join'))
        return;
    const names = pending.map((entry) => entry.user);
    const deadline = pending.reduce((earliest, entry) => Math.min(earliest, entry.deadline), Infinity);
    const shown = names.slice(0, 3), rest = names.length - shown.length;
    const who = rest > 0 ? `${shown.join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`
        : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
    const r = settings.tiktok.rules.join;
    enqueue(r.on ? fill(r.tpl, { user: who }) : '', RANK.join, r.sound, { platform: 'tiktok', kind: 'join', deadline });
}
const activity = new HistoryView($('log'), renderActivity);
let activityFrame = null;
function flushActivity() {
    activityFrame = null;
    renderLive();
}
function scheduleActivity() {
    activityFrame ??= requestAnimationFrame(flushActivity);
}
// ---------- UI ----------
function logEvent(e, spoken, why) {
    activity.add({ t: Date.now(), e, spoken, why });
}
function renderActivity({ t, e, spoken, why }) {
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
let platform = 'tiktok';
let previewOwner = crypto.randomUUID();
const connectionOwnerKey = 'streamsay-live-owner';
const live = new LiveSession(performance.getEntriesByType('navigation')[0]?.type === 'reload'
    ? sessionStorage.getItem(connectionOwnerKey) : null);
function setPlatform(p, save = false) {
    platform = p;
    document.documentElement.dataset.platform = p;
    localStorage.setItem('livevoice-platform', p);
    document.querySelectorAll('#platform button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
    document.querySelectorAll('[data-for]').forEach((n) => (n.hidden = n.dataset.for !== p));
    document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = PLATFORM_NAME[p]));
    renderRules();
    renderSims();
    renderSounds();
    renderActivityFilter();
    if (save)
        post('/api/config', { platform: p }).catch(() => { });
}
document.querySelectorAll('#platform button').forEach((b) => (b.onclick = () => setPlatform(b.dataset.p, true)));
$('connect').onclick = () => {
    const startedAt = Date.now();
    previewOwner = crypto.randomUUID();
    live.owner = crypto.randomUUID();
    sessionStorage.setItem(connectionOwnerKey, live.owner);
    live.transition({ state: 'idle', platform: null, owner: null });
    clearPlayback();
    lastSpoke.clear();
    post('/api/connect', { platform, owner: live.owner, startedAt })
        .catch((err) => clog('error', 'app', errorMessage(err)));
};
$('disconnect').onclick = () => {
    previewOwner = crypto.randomUUID();
    live.owner = null;
    sessionStorage.removeItem(connectionOwnerKey);
    live.transition({ state: 'idle', platform: null, owner: null });
    clearPlayback();
    post('/api/disconnect').catch((err) => clog('error', 'app', errorMessage(err)));
};
$('skip').onclick = stopSpeaking;
$('mute').onclick = () => {
    muted = !muted;
    $('mute').textContent = muted ? 'Unmute' : 'Mute';
    clog('info', 'voice', muted ? 'Muted' : 'Unmuted');
    previewOwner = crypto.randomUUID(); // discard delayed tests from before this transition
    if (muted)
        clearPlayback();
    else
        playbackWindow.resume();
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
    $('sim').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) => el('button', { textContent: meta.sim, onclick: () => post('/api/simulate', { kind: k, platform, owner: previewOwner }) })));
    if (platform === 'tiktok')
        $('sim').append(el('button', {
            textContent: 'Gift streak (Rose)', title: 'Acts like a fan tapping Rose a few times, so you can hear how long the thank-you takes',
            onclick: () => post('/api/simulate', { kind: 'gift-streak', giftName: 'Rose', owner: previewOwner })
        }), el('button', {
            textContent: 'Gift, then comment', title: 'A fan sends a gift and a moment later a comment. You should hear the gift thanked first, then the comment',
            onclick: () => post('/api/simulate', { kind: 'gift-chat', owner: previewOwner })
        }));
}
// blocked words: a visible list you can add to and remove from
function renderBlocked() {
    $('blockedList').replaceChildren(...C.blockedWords.map((w, i) => el('span', { className: 'chip' }, w, el('button', { textContent: '×', title: `Remove "${w}"`, onclick: () => { C.blockedWords.splice(i, 1); persist(); renderBlocked(); clog('info', 'rules', `Blocked word removed: "${w}"`); } }))));
    $('blockedNote').textContent = C.blockedWords.length ? `${C.blockedWords.length} blocked word${C.blockedWords.length > 1 ? 's' : ''}. Saved automatically.` : 'No blocked words yet.';
}
function addBlocked() {
    // several at once is fine: "word1, word2"
    const words = input('blockedNew').value.split(',').map((w) => w.trim()).filter(Boolean);
    const fresh = words.filter((w) => !C.blockedWords.some((x) => x.toLowerCase() === w.toLowerCase()));
    C.blockedWords.push(...fresh);
    input('blockedNew').value = '';
    if (fresh.length) {
        persist();
        clog('info', 'rules', `Blocked word added: ${fresh.map((w) => `"${w}"`).join(', ')}`);
    }
    renderBlocked();
}
// The one on/off switch per kind of event. The Show chips on Live and the switches under Messages both call this.
// Off: not spoken, no sound, not listed. On: all three come back.
function setKindOn(k, on) {
    const S = settings[platform];
    applyKindOn(platform, k, on);
    activityChannel.postMessage({ platform, kind: k, on });
    clog('info', 'rules', `${KINDS[platform][k]?.label || k} turned ${on ? 'on' : 'off'}${on ? '' : ': it will not be spoken, played or listed'}`);
    persist();
    renderRules();
    renderActivityFilter();
}
function applyKindOn(p, kind, on) {
    if (on && !isEnabled(settings[p], kind))
        playbackWindow.enable(p, kind);
    setEnabled(settings[p], kind, on);
    if (on)
        return;
    if (p === 'tiktok' && kind === 'join')
        clearJoins();
    playback.cancelKind(p, kind);
    activity.removeWhere(({ e }) => e.platform === p && e.kind === kind);
}
const activityChannel = new BroadcastChannel('streamsay-activity');
activityChannel.onmessage = ({ data: { platform: p, kind, on } }) => {
    if (!KINDS[p]?.[kind])
        return;
    applyKindOn(p, kind, on);
    if (p === platform) {
        renderRules();
        renderActivityFilter();
    }
};
// Show chips on the Live activity card: pressed = shown and spoken
const hiddenCount = {}, filterButtons = {};
function filterLabel(k) {
    const meta = KINDS[platform][k] || { label: k }, n = hiddenCount[platform + ':' + k] || 0;
    return !isEnabled(settings[platform], k) && n ? `${meta.label} · ${n} ignored` : meta.label;
}
function renderActivityFilter() {
    const S = settings[platform];
    for (const k of Object.keys(filterButtons))
        delete filterButtons[k];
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
setInterval(() => {
    if (!hiddenDirty)
        return;
    hiddenDirty = false;
    for (const [k, b] of Object.entries(filterButtons))
        b.textContent = filterLabel(k);
}, 2000);
$('blockedAdd').onclick = addBlocked;
$('blockedNew').onkeydown = (ev) => { if (ev.key === 'Enter')
    addBlocked(); };
renderBlocked();
input('skipDefault').checked = C.skipDefaultNames;
$('skipDefault').onchange = () => { C.skipDefaultNames = input('skipDefault').checked; persist(); };
input('skipRepeats').checked = C.skipRepeatedChat;
$('skipRepeats').onchange = () => { C.skipRepeatedChat = input('skipRepeats').checked; persist(); };
// Shares and gift rushes: how long to wait, and how many make a "power share" or a "gift rush"
for (const [key, id] of Object.entries({ shareWaitSec: 'burstShareWait', powerShareAt: 'burstPowerAt', giftGatherSec: 'burstGather', rushRecipients: 'burstRush' })) {
    const field = input(id);
    const setting = key;
    field.value = String(settings.tiktok.bursts[setting]);
    field.oninput = () => {
        const n = Number(field.value);
        if (field.value === '' || !Number.isFinite(n) || n < 0)
            return;
        settings.tiktok.bursts[setting] = n;
        persist();
    };
    field.onblur = () => { field.value = String(settings.tiktok.bursts[setting]); };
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
    select('engine').value = C.engine;
    if (C.engine === 'kokoro') {
        $('voice').replaceChildren(...kokoroVoices.map((v) => opt(v, voiceLabel(v), v === C.kokoroVoice)));
        giftOptions.push(...kokoroVoices.map((v) => opt(v, voiceLabel(v), v === C.giftKokoroVoice)));
        if (playback.kokoroReady())
            $('engineNote').textContent = 'The first line takes a while: the voice model (about 90 MB) downloads once.';
    }
    else {
        const voices = speechSynthesis.getVoices();
        $('voice').replaceChildren(opt('', 'System default', !C.voice), ...voices.map((v) => opt(v.name, `${v.name} (${v.lang})`, v.name === C.voice)));
        giftOptions.push(...voices.map((v) => opt(v.name, `${v.name} (${v.lang})`, v.name === C.giftVoice)));
        $('engineNote').textContent = '';
    }
    $('giftVoice').replaceChildren(...giftOptions);
}
loadVoices();
speechSynthesis.onvoiceschanged = loadVoices;
fetch('/api/kokoro/voices').then((r) => r.json()).then((v) => { kokoroVoices = v; loadVoices(); });
$('engine').onchange = () => { C.engine = select('engine').value; playback.retryKokoro(); persist(); loadVoices(); };
$('voice').onchange = () => { C[C.engine === 'kokoro' ? 'kokoroVoice' : 'voice'] = select('voice').value; persist(); };
$('giftVoice').onchange = () => { C[C.engine === 'kokoro' ? 'giftKokoroVoice' : 'giftVoice'] = select('giftVoice').value; persist(); };
for (const [id, key, out] of [['rate', 'rate', 'rateV'], ['vol', 'vol', 'volV']]) {
    input(id).value = String(C[key]);
    $(out).textContent = String(C[key]);
    $(id).oninput = () => { C[key] = Number(input(id).value); $(out).textContent = String(C[key]); persist(); };
}
// accounts (saved by themselves when you click out of a box)
const FIELDS = ['tiktokUsername', 'youtubeHandle', 'youtubeApiKey', 'eulerApiKey', 'youtubePollSeconds'];
function showConfig(c) {
    myNames = { tiktok: c.tiktokUsername, youtube: c.youtubeHandle };
    if (c.platform !== platform)
        setPlatform(c.platform);
    input('tiktokUsername').value = c.tiktokUsername;
    input('youtubeHandle').value = c.youtubeHandle;
    input('youtubePollSeconds').value = String(c.youtubePollSeconds);
    input('youtubeApiKey').value = '';
    input('eulerApiKey').value = '';
    showKeyState('youtubeApiKey', 'ytKeyState', c.has_youtubeApiKey);
    showKeyState('eulerApiKey', 'euKeyState', c.has_eulerApiKey);
    showPollHint();
}
// A saved key is never sent back to the browser, so show dots in the empty box to prove one is stored.
function showKeyState(inputId, labelId, has) {
    input(inputId).placeholder = has ? '••••••••••••••••••••  saved (type a new key to replace it)' : 'Paste your key here';
    $(labelId).textContent = has ? '✓ saved' : '(not set)';
    $(labelId).style.color = has ? 'var(--ok)' : '';
}
// YouTube chat polling costs about 5 quota units per check, and the free quota is 10,000 units a day.
function showPollHint() {
    const s = Math.max(3, Number(input('youtubePollSeconds').value) || 8);
    const hours = Math.round((10000 * s) / 18000 * 10) / 10;
    $('pollHint').textContent = `About ${hours} hours of live per day on the free quota. Lower = faster voice, fewer hours.`;
}
$('youtubePollSeconds').oninput = showPollHint;
// Save only edited fields. Never replace a newer input with an older response.
const accountEdits = new Set();
let accountWrites = Promise.resolve();
function saveAccounts() {
    accountWrites = accountWrites.then(async () => {
        if (!accountEdits.size)
            return;
        const edits = Object.fromEntries([...accountEdits].map((f) => [f, input(f).value]));
        try {
            const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edits) });
            if (!r.ok)
                throw new Error('server said ' + r.status);
            const config = await r.json();
            myNames = { tiktok: config.tiktokUsername, youtube: config.youtubeHandle };
            for (const [field, value] of Object.entries(edits)) {
                if (input(field).value !== value)
                    continue;
                accountEdits.delete(field);
                if (field.endsWith('ApiKey')) {
                    input(field).value = '';
                    showKeyState(field, field === 'youtubeApiKey' ? 'ytKeyState' : 'euKeyState', config['has_' + field]);
                }
                else
                    input(field).value = config[field];
            }
            showPollHint();
            accountError = '';
            setSaveState(dirty || saving ? 'Saving...' : '✓ Accounts saved ' + timeNow());
        }
        catch (err) {
            accountError = 'Accounts not saved. ' + errorMessage(err);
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
let library = []; // your files in the sounds folder
let catalog = []; // full TikTok gift list, cached by the server after a TikTok connect
function refreshGiftNames() {
    const names = new Set([...COMMON_GIFTS, ...catalog.map((g) => g.name), ...settings.tiktok.seenGifts]);
    $('giftNames').replaceChildren(...[...names].sort((a, b) => a.localeCompare(b)).map((n) => el('option', { value: n })));
    $('giftNote').textContent = catalog.length ? `${catalog.length} TikTok gifts loaded. Click the Gift name box to pick one.`
        : 'Gifts people send you appear in the Gift name box as you receive them. You can also type any gift name.';
}
function rememberGift(name) {
    const seen = settings.tiktok.seenGifts;
    if (!name || seen.includes(name))
        return;
    seen.push(name);
    if (seen.length > 300)
        seen.shift();
    persist();
    refreshGiftNames();
}
function soundSelect(value, onchange) {
    const group = (label, items) => el('optgroup', { label }, ...items);
    const sel = el('select', {}, opt('', 'No sound', value === ''), group('Built-in', Object.entries(BUILTIN).map(([id, d]) => opt(id, d.label, id === value))));
    if (library.length)
        sel.append(group('Your files', library.map((f) => opt(f, f, f === value))));
    if (value && !value.startsWith('builtin:') && !library.includes(value))
        sel.append(opt(value, `${value} (file missing)`, true));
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
    return el('div', { className: 'grow' }, name, soundSelect(r.sound, (v) => { r.sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, r.sound) }), el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl, el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform: 'tiktok', giftName: r.name || 'Rose', owner: previewOwner }) }), el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings.tiktok.giftRules.splice(i, 1); persist(); renderSounds(); } }));
}
function renderSounds() {
    $('soundLib').replaceChildren(...library.map((f) => el('div', { className: 'item' }, el('span', { className: 'name', textContent: f }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, f) }), el('button', { className: 'small', textContent: 'Delete', onclick: async () => {
            if (!confirm(`Delete "${f}"? Anything using it will go silent.`))
                return;
            await fetch('/api/sounds/' + encodeURIComponent(f), { method: 'DELETE' });
            loadLibrary();
        } }))));
    const rules = settings[platform].rules;
    $('kindSounds').replaceChildren(...Object.entries(KINDS[platform]).map(([k, meta]) => el('div', { className: 'krow' }, el('span', { textContent: meta.label }), soundSelect(rules[k].sound, (v) => { rules[k].sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, rules[k].sound) }))));
    $('giftRules').replaceChildren(...settings.tiktok.giftRules.map(giftRow));
    renderTiers();
}
const TIER_HELP = {
    tiktok: 'Counts the total diamonds of one gift or one tap streak: 115 Roses (1 diamond each) is 115, and 5 Galaxies (1,000 each) is 5,000. The highest tier reached wins, but only for gifts that have no row of their own under "Sound for a specific gift". A gift with its own row, like Money Gun, always uses that row, however much it is worth. Use {total} in the message for the diamond count.',
    youtube: 'Counts a Super Chat or Super Sticker amount as a plain number in your channel\'s currency (a £5.00 Super Chat is 5). Each Super Chat is its own event, so two £5 Super Chats are not added together. Use {total} in the message for the amount.',
};
function tierRow(t, i) {
    const unit = platform === 'tiktok' ? 'diamonds' : 'in your currency';
    const min = el('input', { type: 'number', min: '1', value: String(t.min || ''), placeholder: platform === 'tiktok' ? '100' : '25' });
    min.oninput = () => { t.min = Number(min.value) || 0; persist(); };
    const speak = el('input', { type: 'checkbox', checked: t.speak });
    speak.onchange = () => { t.speak = speak.checked; persist(); };
    const tpl = el('input', { type: 'text', value: t.tpl || '', placeholder: 'e.g. Wow {user}, thank you so much!' });
    tpl.oninput = () => { t.tpl = tpl.value; persist(); };
    return el('div', { className: 'trow' }, el('div', { className: 'at' }, 'At least', min, unit), soundSelect(t.sound, (v) => { t.sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, t.sound) }), el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl, el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform, giftName: 'Rose', total: Number(t.min) || 1, owner: previewOwner }) }), el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings[platform].tiers.splice(i, 1); persist(); renderTiers(); } }));
}
function renderTiers() {
    $('tierHint').textContent = TIER_HELP[platform];
    $('tierRules').replaceChildren(...settings[platform].tiers.map(tierRow));
}
$('addTier').onclick = () => {
    settings[platform].tiers.push({ min: platform === 'tiktok' ? 100 : 25, sound: 'builtin:fanfare', speak: true, tpl: 'Wow {user}, thank you so much!' });
    persist();
    renderTiers();
};
const loadLibrary = () => fetch('/api/sounds').then((r) => r.json()).then((l) => { library = l; renderSounds(); });
$('addSound').onclick = () => $('soundFiles').click();
$('soundFiles').onchange = async () => {
    const files = [...(input('soundFiles').files || [])], problems = [];
    for (const f of files) {
        const r = await fetch('/api/sounds?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        if (!r.ok)
            problems.push(`${f.name}: ${r.status === 413 ? 'too big (10 MB max)' : (await r.json().catch(() => ({}))).error || 'upload failed'}`);
    }
    input('soundFiles').value = '';
    $('soundNote').textContent = problems.length ? problems.join(' ') : `Added ${files.length} file${files.length > 1 ? 's' : ''}.`;
    if (problems.length)
        clog('error', 'sound', problems.join(' '));
    loadLibrary();
};
$('addGift').onclick = () => {
    settings.tiktok.giftRules.push({ name: '', sound: 'builtin:sparkle', speak: true, tpl: '' });
    persist();
    renderSounds();
    $('giftRules').lastElementChild?.querySelector('input')?.focus();
};
input('sfxVol').value = String(C.sfxVol);
$('sfxV').textContent = String(C.sfxVol);
$('sfxVol').oninput = () => { C.sfxVol = Number(input('sfxVol').value); $('sfxV').textContent = String(C.sfxVol); persist(); };
refreshGiftNames();
loadLibrary();
fetch('/api/gifts').then((r) => r.json()).then((g) => { catalog = g; refreshGiftNames(); });
// ---------- links to get the API keys, shown right in the status box when a key is the problem ----------
const LINKS = {
    ytApi: ['Turn on YouTube API', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', true],
    ytKey: ['Get API key', 'https://console.cloud.google.com/apis/credentials', true],
    euler: ['Get Euler Stream key', 'https://www.eulerstream.com/dashboard', false],
};
function showStatusHelp(d) {
    const links = [];
    if (d.state === 'error' && d.platform === 'youtube' && /API key|YouTube Data API/i.test(d.message))
        links.push(LINKS.ytApi, LINKS.ytKey);
    if (/Euler/i.test(d.message))
        links.push(LINKS.euler);
    $('statusActions').hidden = !links.length;
    $('statusActions').replaceChildren(...links.map(([text, href, primary]) => el('a', { className: 'btn' + (primary ? ' primary' : ''), textContent: text, href, target: '_blank', rel: 'noopener' })));
}
// ---------- connection proof: heartbeat line + spoken confirmation ----------
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`; };
function renderLive() {
    const on = live.state === 'connected';
    $('liveLine').hidden = !on;
    $('ytNote').hidden = !(on && live.platform === 'youtube');
    if (!on)
        return;
    const name = live.platform === 'youtube' ? 'YouTube' : 'TikTok';
    const ev = live.events ? `${live.events} event${live.events > 1 ? 's' : ''} received, last ${ago(live.lastEventAt)}` : 'no events yet';
    if (!live.audible) {
        $('liveLine').textContent = name + ' · ' + ev;
        return;
    }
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
    const cutoff = Date.now() - HISTORY_MS;
    for (const [key, at] of lastSpoke) {
        if (at >= cutoff)
            break;
        lastSpoke.delete(key);
    }
}, 1000);
// ---------- navigation: Live, Messages, Sound & voice, Accounts, Log ----------
function showPanel(name) {
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('on', p.id === 'panel-' + name));
    document.querySelectorAll('.nav button').forEach((b) => { b.classList.toggle('on', b.dataset.nav === name); b.toggleAttribute('aria-current', b.dataset.nav === name); });
    if (name === 'log')
        $('logBadge').hidden = true;
    localStorage.setItem('livevoice-panel', name);
    scrollTo({ top: 0 });
}
document.querySelectorAll('.nav button').forEach((b) => (b.onclick = () => showPanel(b.dataset.nav || 'live')));
const savedPanel = localStorage.getItem('livevoice-panel') || 'live';
showPanel(['live', 'messages', 'audio', 'accounts', 'log'].includes(savedPanel) ? savedPanel : 'live');
// ---------- start: show the saved platform, then listen to the server ----------
try {
    const response = await fetch('/api/config', { cache: 'no-store' });
    if (!response.ok)
        throw new Error('Cannot read local accounts.');
    const config = await response.json();
    if (config.testMode) {
        document.title = 'TEST · StreamSay';
        $('saveState').before(el('strong', { textContent: 'TEST · Separate accounts and settings' }));
    }
    setPlatform(config.platform);
    showConfig(config);
}
catch {
    // An empty form must not imply that the saved keys are gone.
    for (const field of FIELDS)
        input(field).disabled = true;
    for (const label of ['ytKeyState', 'euKeyState'])
        $(label).textContent = 'Unavailable';
    accountError = 'Could not load accounts. Check the local app and reload this tab.';
    setSaveState();
    setPlatform(platform);
}
// If the page is newer than the running server (after an update), say so instead of failing quietly.
const NEEDS_SERVER_VERSION = 9;
fetch('/api/version').then((r) => (r.ok ? r.json() : { version: 0 })).catch(() => ({ version: 0 }))
    .then((v) => { if (v.version < NEEDS_SERVER_VERSION) {
    $('restartBanner').hidden = false;
    clog('warn', 'app', 'The server is older than this page. Restart it: Ctrl+C, then npm start.');
} });
function lockPlatform(active) {
    for (const button of document.querySelectorAll('#platform button')) {
        button.disabled = !!active && button.dataset.p !== active;
        button.title = button.disabled ? 'Disconnect before switching platforms' : '';
    }
}
const es = new EventSource('/events');
es.onerror = () => {
    lockPlatform(null);
    live.transition({ state: 'error', platform: null, owner: null });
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
    const d = JSON.parse(m.data);
    if (d.type === 'status') {
        if (d.logRun)
            syncLogs(d.logRun);
        $('statusMsg').textContent = d.message;
        $('status').className = d.state;
        showStatusHelp(d);
        document.body.dataset.state = d.state;
        $('pillText').textContent = d.state === 'connected' ? `Connected to ${d.platform ? PLATFORM_NAME[d.platform] : 'live'}` : d.state === 'connecting' ? 'Connecting...' : d.state === 'error' ? 'Problem, see Live' : 'Not connected';
        const { stop, announce } = live.transition(d);
        if (d.state === 'connected' && !live.audible) {
            $('pillText').textContent = 'Connected in another tab';
            $('statusMsg').textContent = d.message + '. This tab is silent. Click Connect to take over playback.';
        }
        if (stop) {
            clearPlayback();
            lastSpoke.clear();
        }
        const busy = ['connecting', 'connected'].includes(d.state);
        if (busy && d.platform && platform !== d.platform)
            setPlatform(d.platform);
        lockPlatform(busy ? d.platform : null);
        if (announce)
            enqueue(`Connected to ${d.platform === 'youtube' ? 'YouTube' : 'TikTok'}. Listening now.`, RANK.system);
        renderLive();
    }
    else if (d.type === 'pulse' && live.state === 'connected' && live.platform === d.platform) {
        live.pulse = d;
        renderLive();
    }
    else if (d.type === 'gifts') {
        catalog = d.gifts;
        refreshGiftNames();
    }
    else if (d.type === 'log')
        receiveLog(d.entry);
    else if (d.type === 'logcleared')
        clearLogView(d.through);
    else if (d.type === 'event') {
        if (d.simulated) {
            if (!d.owner || d.owner === previewOwner)
                handleEvent(d);
            return;
        }
        if (live.receive(d))
            handleEvent(d);
        scheduleActivity();
    }
};
