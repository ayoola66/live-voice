"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// StreamSay: reads out joins, gifts, follows etc. from your TikTok or YouTube live.
// Run: bun run start   then open http://localhost:3000
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const express_rate_limit_1 = require("express-rate-limit");
const logging_1 = require("./lib/logging");
const storage_1 = require("./lib/storage");
const voice_1 = require("./lib/voice");
const sessions_1 = require("./lib/sessions");
const simulate_1 = require("./lib/simulate");
const desktop_1 = require("./lib/desktop");
// Your settings, keys, log and sounds live next to this file. Tests point this somewhere else so they never touch yours.
// LIVEVOICE_DATA_DIR is the old name of this setting (the app used to be called LiveVoice); still honoured.
const DATA_DIR = process.env.STREAMSAY_DATA_DIR || process.env.LIVEVOICE_DATA_DIR || __dirname;
fs.mkdirSync(DATA_DIR, { recursive: true });
// ---- HTTP ----
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
    const host = req.get('host')?.toLowerCase();
    const origin = req.get('origin');
    if (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
        (origin && origin !== 'http://' + host) ||
        req.get('sec-fetch-site') === 'cross-site' && req.get('sec-fetch-mode') !== 'navigate') {
        return res.sendStatus(403);
    }
    res.set({
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
    });
    next();
});
// All tabs share one loopback address. Limit expensive work separately so that
// a burst of previews cannot prevent a disconnect or a settings save.
const localLimit = (limit) => (0, express_rate_limit_1.rateLimit)({
    windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many requests. Wait a minute and retry.' },
});
const soundLimit = (0, express_rate_limit_1.rateLimit)({ windowMs: 60_000, limit: 120, legacyHeaders: false, message: { error: 'Too many sound requests. Wait a minute and retry.' } });
app.use('/api/tts', localLimit(180));
app.use('/api/simulate', localLimit(120));
app.use('/api/connect', localLimit(30));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
// ---- browser push (Server-Sent Events) ----
const clients = new Set();
let status = { state: 'idle', platform: null, message: 'Not connected', owner: null };
const push = (type, data) => {
    const line = `data: ${JSON.stringify({ type, ...data })}\n\n`;
    for (const res of clients) {
        // A suspended tab must not grow an unbounded buffer. EventSource reconnects.
        if (res.writableLength > 512 * 1024) {
            clients.delete(res);
            res.destroy();
        }
        else
            res.write(line);
    }
};
const { log, logRun } = (0, logging_1.registerLog)(app, DATA_DIR, push);
const testMode = process.env.STREAMSAY_TEST_MODE === '1' && DATA_DIR !== __dirname;
const storage = (0, storage_1.registerStorage)(app, DATA_DIR, testMode, push, log);
const loadKokoro = (0, voice_1.registerVoice)(app);
const setStatus = (state, platform, message, owner = null) => {
    status = { state, platform, message, owner };
    console.log(`[${platform || '-'}] ${state}`);
    push('status', status);
    log(state === 'error' ? 'error' : state === 'connected' ? 'ok' : 'info', platform || 'app', message);
};
// Every platform is reduced to this one event shape.
const emit = (platform, kind, user, extra = {}) => {
    push('event', { platform, kind, user: user || '', ...extra, emittedAt: Date.now() });
};
app.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: 'status', ...status, logRun })}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
});
// The page checks this number. Raise it (here and in app.js) whenever the page starts needing newer server code.
const SERVER_VERSION = 10;
const appVersion = require('./package.json').version;
app.get('/api/version', (req, res) => res.json({ version: SERVER_VERSION, appVersion }));
(0, sessions_1.registerSessions)(app, storage, emit, push, log, setStatus);
(0, simulate_1.registerSimulation)(app, storage, emit, log);
// ---- Sound effects: your own audio files, kept in the sounds/ folder ----
const SOUND_DIR = path.join(DATA_DIR, 'sounds');
fs.mkdirSync(SOUND_DIR, { recursive: true });
const SOUND_FILE = /^[^.].*\.(mp3|wav|ogg|m4a|aac|flac|webm)$/i;
const safeSoundName = (n) => path.basename(String(n || '')).replace(/[^\w.\- ()]/g, '_');
app.use('/sounds', express.static(SOUND_DIR));
app.get('/api/sounds', soundLimit, (req, res) => res.json(fs.readdirSync(SOUND_DIR).filter((f) => SOUND_FILE.test(f)).sort()));
app.post('/api/sounds', soundLimit, express.raw({ type: () => true, limit: '10mb' }), (req, res) => {
    const name = safeSoundName(req.query.name);
    if (!SOUND_FILE.test(name))
        return res.status(400).json({ error: 'Use an mp3, wav, ogg, m4a, aac, flac or webm file.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length)
        return res.status(400).json({ error: 'The file was empty.' });
    const { name: base, ext } = path.parse(name);
    let finalName = name, i = 1;
    while (fs.existsSync(path.join(SOUND_DIR, finalName)))
        finalName = `${base} (${i++})${ext}`;
    fs.writeFileSync(path.join(SOUND_DIR, finalName), req.body);
    res.json({ name: finalName });
});
app.delete('/api/sounds/:name', soundLimit, (req, res) => {
    const file = path.join(SOUND_DIR, safeSoundName(req.params.name));
    if (SOUND_FILE.test(path.basename(file)) && fs.existsSync(file))
        fs.unlinkSync(file);
    res.json({ ok: true });
});
const PORT = Number(process.env.PORT || 3000);
function ready(port) {
    const url = `http://localhost:${port}`;
    console.log(`StreamSay running: open ${url}`);
    if (process.env.STREAMSAY_DESKTOP_LAUNCH === '1') {
        if (process.env.STREAMSAY_READY_FILE)
            fs.writeFileSync(process.env.STREAMSAY_READY_FILE, url);
        (0, desktop_1.openDesktop)(url);
    }
    // Kokoro is the default voice: load it now so the first spoken line is not slow (first run downloads about 90 MB).
    if ((storage.loadSettings()?.common?.engine ?? 'kokoro') === 'kokoro') {
        log('info', 'voice', 'Loading the Kokoro voice (the first time it downloads about 90 MB)...');
        loadKokoro().then(() => log('ok', 'voice', 'Kokoro voice is ready'))
            .catch((err) => log('warn', 'voice', `Kokoro voice could not load, the browser voice will be used: ${err?.cause?.message || err?.message || err}`));
    }
}
if (process.env.STREAMSAY_DESKTOP_LAUNCH === '1') {
    (0, desktop_1.listenDesktop)(app, PORT).then(ready).catch((error) => {
        console.error(`StreamSay could not start. ${error.message}`);
        process.exit(1);
    });
}
else {
    const server = app.listen(PORT, '127.0.0.1', (error) => {
        if (error) {
            console.error(`StreamSay could not start. ${error.message}`);
            process.exit(1);
        }
        const address = server.address();
        if (address && typeof address !== 'string')
            ready(address.port);
    });
}
