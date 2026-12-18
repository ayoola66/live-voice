import { $, el } from './dom.mjs';
import { expiresAt } from './timing.mjs';
const errorText = (err) => err instanceof Error ? err.message : String(err);
const MAX_QUEUE = 120;
// Reading order when several things wait to be spoken: lower number is read first.
// Nothing is interrupted, the order only decides who goes next. Same rank = first come, first read.
export const RANK = { system: 0, gift: 0, rush: 0, mention: 1, chat: 2, follow: 3, subscribe: 3, share: 4, powershare: 4, like: 5, join: 6 };
export const GIFT_RANK = { major: -3, individual: -2, rush: -1 };
// Built-in sounds are made on the spot, so they need no files. Notes: [frequency Hz, start s, length s, wave, loudness]
export const BUILTIN = {
    'builtin:chime': { label: 'Chime', len: 1.0, notes: [[880, 0, 0.5, 'sine', 0.35], [1318.5, 0.12, 0.8, 'sine', 0.3]] },
    'builtin:coin': { label: 'Coin', len: 0.6, notes: [[987.8, 0, 0.08, 'square', 0.12], [1318.5, 0.08, 0.45, 'square', 0.12]] },
    'builtin:sparkle': { label: 'Sparkle', len: 0.9, notes: [[1046.5, 0, 0.2, 'sine', 0.25], [1318.5, 0.07, 0.2, 'sine', 0.25], [1568, 0.14, 0.2, 'sine', 0.25], [2093, 0.21, 0.6, 'sine', 0.22]] },
    'builtin:fanfare': { label: 'Fanfare', len: 1.3, notes: [[523.3, 0, 0.16, 'triangle', 0.4], [659.3, 0.16, 0.16, 'triangle', 0.4], [784, 0.32, 0.16, 'triangle', 0.4], [1046.5, 0.48, 0.7, 'triangle', 0.45]] },
    'builtin:pop': { label: 'Pop', len: 0.3, notes: [[700, 0, 0.07, 'sine', 0.4], [430, 0.05, 0.12, 'sine', 0.35]] },
};
export function createPlayback({ C, clog, isMuted, noteSkip, overflow }) {
    let queue = [];
    let activePlayback = null;
    let retryKokoroAt = 0;
    let gatheringGifts = false;
    const kokoroReady = () => Date.now() >= retryKokoroAt;
    const retryKokoro = () => { retryKokoroAt = 0; };
    const soundLabel = (id) => BUILTIN[id]?.label ?? id;
    function clear() {
        queue = [];
        stopSpeaking();
    }
    function cancelKind(platform, kind) {
        const matches = (item) => item.platform === platform && item.kind === kind;
        queue = queue.filter(item => !matches(item));
        if (activePlayback && matches(activePlayback.item))
            stopSpeaking();
        else
            pump();
    }
    function expireQueue() {
        const now = Date.now();
        queue = queue.filter((item) => {
            if (now < item.deadline)
                return true;
            noteSkip('announcement expired while waiting to be read');
            return false;
        });
    }
    function enqueue(text, rank = RANK.chat, sound = '', event) {
        if (!text && !sound)
            return;
        if (isMuted())
            return noteSkip('Mute is on');
        expireQueue();
        if (event?.replaceableGift) {
            const stale = queue.findIndex(item => item.replaceableGift);
            if (stale !== -1) {
                queue.splice(stale, 1);
                noteSkip('a newer gift thank-you replaced one waiting for playback');
            }
        }
        if (queue.length >= MAX_QUEUE) {
            overflow();
            const lowestPriority = queue.at(-1).rank;
            if (rank > lowestPriority)
                return;
            const worst = queue.findIndex((item) => item.rank === lowestPriority);
            queue.splice(worst, 1);
        }
        const i = queue.findIndex((q) => q.rank > rank);
        queue.splice(i < 0 ? queue.length : i, 0, {
            text, rank, sound, platform: event?.platform, kind: event?.kind,
            replaceableGift: event?.replaceableGift,
            deadline: event?.deadline ?? expiresAt({}),
        });
        pump();
    }
    function pump() {
        expireQueue();
        $('queueInfo').textContent = `Queue: ${queue.length}`;
        if (activePlayback || (gatheringGifts && queue[0]?.rank > RANK.gift))
            return;
        const item = queue.shift();
        if (!item)
            return;
        const { text, sound } = item;
        const controller = new AbortController();
        const { signal } = controller;
        activePlayback = { item, controller };
        $('queueInfo').textContent = `Queue: ${queue.length}`;
        document.body.classList.add('speaking');
        $('nowSpeaking').hidden = false;
        const label = text
            ? el('span', {}, 'Now speaking: ', el('b', { textContent: text }))
            : el('span', { textContent: 'Playing ' + soundLabel(sound) });
        $('nowSpeaking').replaceChildren(label);
        clog('ok', 'voice', text ? `Speaking: "${text}"${sound ? ` (sound: ${soundLabel(sound)})` : ''}` : `Playing sound: ${soundLabel(sound)}`);
        let speechTimer;
        const done = () => {
            clearTimeout(speechTimer);
            if (activePlayback?.controller !== controller)
                return;
            activePlayback = null;
            document.body.classList.remove('speaking');
            $('nowSpeaking').hidden = true;
            pump();
        };
        const gift = item.kind === 'gift' || item.kind === 'rush';
        const speak = () => {
            if (signal.aborted)
                return;
            if (!text)
                return done();
            // Some voices never fire end/error. Only the current item may release the queue.
            speechTimer = setTimeout(() => {
                if (activePlayback?.controller !== controller)
                    return;
                clog('warn', 'voice', 'Speech timed out after 45 seconds. Moving to the next item.');
                stopSpeaking();
            }, 45_000);
            signal.addEventListener('abort', () => clearTimeout(speechTimer), { once: true });
            if (C.engine === 'kokoro' && kokoroReady())
                speakKokoro(text, done, signal, gift);
            else
                speakBrowser(text, done, signal, gift);
        };
        try {
            playSound(sound, speak, signal);
        }
        catch (err) {
            clog('error', 'sound', errorText(err));
            speak();
        }
    }
    let audioCtx = null;
    function playBuiltin(def, signal) {
        const oscillators = [];
        audioCtx ??= new AudioContext();
        audioCtx.resume?.().then(() => {
            if (audioCtx?.state !== 'running')
                clog('error', 'sound', 'The browser is blocking sound. Click anywhere on this page once, then try again.');
        }).catch(() => { });
        const t0 = audioCtx.currentTime + 0.02;
        for (const [freq, at, len, wave, level] of def.notes) {
            const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
            osc.type = wave;
            osc.frequency.setValueAtTime(freq, t0 + at);
            gain.gain.setValueAtTime(0.0001, t0 + at);
            gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level * C.sfxVol), t0 + at + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(t0 + at);
            osc.stop(t0 + at + len + 0.05);
            oscillators.push(osc);
        }
        signal.addEventListener('abort', () => oscillators.forEach((osc) => osc.disconnect()), { once: true });
    }
    // id is '' (no sound), 'builtin:...' or a file name from the sounds folder. done() is always called once.
    function playSound(id, done, signal) {
        if (!id)
            return done();
        if (id.startsWith('builtin:')) {
            const def = BUILTIN[id];
            if (!def)
                return done();
            playBuiltin(def, signal);
            const timer = setTimeout(done, def.len * 1000);
            signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
            return;
        }
        const audio = new Audio('/sounds/' + encodeURIComponent(id));
        audio.volume = C.sfxVol;
        let finished = false;
        const end = (problem) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(cap);
            if (problem)
                clog('error', 'sound', `Sound "${id}" ${problem}`);
            done();
        };
        const cap = setTimeout(() => { clog('warn', 'sound', `Sound "${id}" was cut off after 20 seconds`); audio.pause(); end(); }, 20000); // never let one sound hold up the queue
        audio.onended = () => end();
        audio.onerror = () => end('could not be loaded (file missing or not playable)');
        audio.onpause = () => end(); // pause = Skip
        signal.addEventListener('abort', () => { audio.pause(); end(); }, { once: true });
        try {
            audio.play().catch((err) => end(err.name === 'NotAllowedError'
                ? 'was blocked by the browser. Click anywhere on this page once, then try again.'
                : 'failed to play: ' + errorText(err)));
        }
        catch (err) {
            end('failed to play: ' + errorText(err));
        }
    }
    function speakBrowser(text, done, signal, gift) {
        try {
            startBrowserVoice(text, done, signal, gift);
        }
        catch (err) {
            clog('error', 'voice', errorText(err));
            done();
        }
    }
    function startBrowserVoice(text, done, signal, gift) {
        if (signal.aborted)
            return;
        const voices = speechSynthesis.getVoices();
        const u = new SpeechSynthesisUtterance(text);
        const v = (gift && voices.find((x) => x.name === C.giftVoice)) || voices.find((x) => x.name === C.voice);
        if (v)
            u.voice = v;
        u.rate = C.rate;
        u.volume = C.vol;
        u.onend = done;
        u.onerror = (ev) => { if (!['canceled', 'interrupted'].includes(ev.error))
            clog('error', 'voice', `Browser voice failed: ${ev.error}`); done(); };
        signal.addEventListener('abort', () => speechSynthesis.cancel(), { once: true });
        speechSynthesis.speak(u);
    }
    async function speakKokoro(text, done, signal, gift) {
        let cleanup = () => { };
        try {
            const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
                body: JSON.stringify({ text, voice: (gift && C.giftKokoroVoice) || C.kokoroVoice, speed: C.rate }) });
            if (!res.ok)
                throw new Error((await res.json()).error);
            const blob = await res.blob();
            if (signal.aborted)
                return;
            const url = URL.createObjectURL(blob);
            cleanup = () => URL.revokeObjectURL(url);
            const audio = new Audio(url);
            audio.volume = C.vol;
            const end = () => {
                cleanup();
                done();
            };
            signal.addEventListener('abort', () => { audio.pause(); cleanup(); }, { once: true });
            audio.onended = end;
            audio.onerror = end;
            audio.onpause = end; // pause = Skip
            $('engineNote').textContent = '';
            await audio.play();
        }
        catch (err) {
            cleanup();
            if (activePlayback?.controller.signal !== signal)
                return;
            retryKokoroAt = Date.now() + 60_000;
            $('engineNote').textContent = `${errorText(err)}. Using the browser voice for now.`;
            clog('error', 'voice', `Kokoro voice failed, used the browser voice instead: ${errorText(err)}`);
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
    const isIdle = () => !activePlayback && queue.length === 0;
    function setGiftGathering(gathering) {
        gatheringGifts = gathering;
        if (!gathering)
            pump();
    }
    return { enqueue, pump, stopSpeaking, clear, cancelKind, kokoroReady, retryKokoro, isIdle, setGiftGathering };
}
