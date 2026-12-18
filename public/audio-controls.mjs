import { individualGiftCutoff, KINDS } from './settings.mjs';
import { BUILTIN, RANK } from './playback.mjs';
import { $, el, input, select } from './dom.mjs';
import { clog, post } from './requests.mjs';
import { giftKey } from './gifts.mjs';
export function bindAudioControls({ settings, playback, persist, getPlatform, previewOwner }) {
    const { enqueue } = playback;
    const C = settings.common;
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
    // ---------- sound effects UI ----------
    const cutoff = select('individualGiftDiamonds');
    cutoff.value = String(settings.tiktok.individualGiftDiamonds);
    cutoff.onchange = () => {
        settings.tiktok.individualGiftDiamonds = individualGiftCutoff(Number(cutoff.value));
        persist();
    };
    const COMMON_GIFTS = ['Rose', 'TikTok', 'Finger Heart', 'Heart Me', 'GG', 'Ice Cream Cone', 'Doughnut', 'Hand Hearts', 'Perfume',
        'Corgi', 'Money Gun', 'Swan', 'Train', 'Lion', 'Universe', 'Galaxy', 'Rosa', 'Drama Queen', 'Sports Car', 'Interstellar'];
    let library = []; // your files in the sounds folder
    let catalog = []; // full TikTok gift list, cached by the server after a TikTok connect
    const giftOptions = new Map();
    function showAvailableGifts() {
        const used = new Set(settings.tiktok.giftRules.map(r => giftKey(r.name)));
        $('giftNames').replaceChildren(...[...giftOptions].filter(([key]) => !used.has(key)).map(([, option]) => option));
    }
    function refreshGiftNames() {
        const names = [...COMMON_GIFTS, ...catalog.map((g) => g.name), ...settings.tiktok.seenGifts];
        giftOptions.clear();
        for (const name of names.filter(n => typeof n === 'string').sort((a, b) => a.localeCompare(b))) {
            const key = giftKey(name);
            if (key && !giftOptions.has(key))
                giftOptions.set(key, el('option', { value: name.trim() }));
        }
        showAvailableGifts();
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
        name.oninput = () => {
            const previous = giftKey(r.name);
            r.name = name.value;
            const next = giftKey(r.name);
            if (previous !== next && (giftOptions.has(previous) || giftOptions.has(next)))
                showAvailableGifts();
            persist();
        };
        const speak = el('input', { type: 'checkbox', checked: r.speak });
        speak.onchange = () => { r.speak = speak.checked; persist(); };
        const tpl = el('input', { type: 'text', value: r.tpl || '', placeholder: 'Message (optional)' });
        tpl.oninput = () => { r.tpl = tpl.value; persist(); };
        return el('div', { className: 'grow' }, name, soundSelect(r.sound, (v) => { r.sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, r.sound) }), el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl, el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform: 'tiktok', giftName: r.name || 'Rose', owner: previewOwner() }) }), el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings.tiktok.giftRules.splice(i, 1); showAvailableGifts(); persist(); renderSounds(); } }));
    }
    function renderSounds() {
        $('soundLib').replaceChildren(...library.map((f) => el('div', { className: 'item' }, el('span', { className: 'name', textContent: f }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, f) }), el('button', { className: 'small', textContent: 'Delete', onclick: async () => {
                if (!confirm(`Delete "${f}"? Anything using it will go silent.`))
                    return;
                await fetch('/api/sounds/' + encodeURIComponent(f), { method: 'DELETE' });
                loadLibrary();
            } }))));
        const rules = settings[getPlatform()].rules;
        $('kindSounds').replaceChildren(...Object.entries(KINDS[getPlatform()]).map(([k, meta]) => el('div', { className: 'krow' }, el('span', { textContent: meta.label }), soundSelect(rules[k].sound, (v) => { rules[k].sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, rules[k].sound) }))));
        $('giftRules').replaceChildren(...settings.tiktok.giftRules.map(giftRow));
        renderTiers();
    }
    const TIER_HELP = {
        tiktok: 'Counts the total diamonds of one gift or tap streak. For an individual thank-you, StreamSay uses the gift’s own row or the highest tier it reaches. Without a custom message, StreamSay says the diamond count for gifts worth 2,000 or more. Use {total} to include the diamond count in your message.',
        youtube: 'Counts a Super Chat or Super Sticker amount as a plain number in your channel\'s currency (a £5.00 Super Chat is 5). Each Super Chat is its own event, so two £5 Super Chats are not added together. Use {total} in the message for the amount.',
    };
    function tierRow(t, i) {
        const unit = getPlatform() === 'tiktok' ? 'diamonds' : 'in your currency';
        const min = el('input', { type: 'number', min: '1', value: String(t.min || ''), placeholder: getPlatform() === 'tiktok' ? '100' : '25' });
        min.oninput = () => { t.min = Number(min.value) || 0; persist(); };
        const speak = el('input', { type: 'checkbox', checked: t.speak });
        speak.onchange = () => { t.speak = speak.checked; persist(); };
        const tpl = el('input', { type: 'text', value: t.tpl || '', placeholder: 'e.g. Wow {user}, thank you so much!' });
        tpl.oninput = () => { t.tpl = tpl.value; persist(); };
        return el('div', { className: 'trow' }, el('div', { className: 'at' }, 'At least', min, unit), soundSelect(t.sound, (v) => { t.sound = v; persist(); }), el('button', { className: 'small', textContent: 'Play', onclick: () => enqueue('', RANK.system, t.sound) }), el('label', { className: 'chk' }, speak, 'Say it aloud'), tpl, el('button', { className: 'small', textContent: 'Test', onclick: () => post('/api/simulate', { kind: 'gift', platform: getPlatform(), giftName: 'Rose', total: Number(t.min) || 1, owner: previewOwner() }) }), el('button', { className: 'small', textContent: 'Remove', onclick: () => { settings[getPlatform()].tiers.splice(i, 1); persist(); renderTiers(); } }));
    }
    function renderTiers() {
        $('tierHint').textContent = TIER_HELP[getPlatform()];
        $('tierRules').replaceChildren(...settings[getPlatform()].tiers.map(tierRow));
    }
    $('addTier').onclick = () => {
        settings[getPlatform()].tiers.push({ min: getPlatform() === 'tiktok' ? 100 : 25, sound: 'builtin:fanfare', speak: true, tpl: 'Wow {user}, thank you so much!' });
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
    fetch('/api/gifts').then(r => r.ok ? r.json() : []).then(gifts => {
        if (!catalog.length)
            setCatalog(gifts);
    }).catch(() => clog('warn', 'app', 'Gift catalogue unavailable'));
    function setCatalog(gifts) {
        if (!Array.isArray(gifts))
            return;
        catalog = gifts.filter(g => typeof g?.name === 'string' && g.name.trim());
        refreshGiftNames();
    }
    return { renderSounds, rememberGift, setCatalog };
}
