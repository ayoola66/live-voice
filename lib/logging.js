"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerLog = registerLog;
const fs = require("node:fs");
const path = require("node:path");
const node_crypto_1 = require("node:crypto");
function registerLog(app, DATA_DIR, push) {
    // ---- Log: recent entries in memory and diagnostic history in streamsay-private.log ----
    const LOG_PATH = path.join(DATA_DIR, 'streamsay-private.log');
    const LOG_LEVELS = ['ok', 'info', 'skip', 'warn', 'error'];
    const LOG_WINDOW_MS = 5 * 60_000;
    const LOG_ENTRY_LIMIT = 5_000;
    const LOG_BYTES = 2_000_000;
    const logRun = (0, node_crypto_1.randomUUID)();
    const sources = new Set(['app', 'tiktok', 'youtube', 'voice', 'rules', 'sound']);
    // Only fixed categories enter the log. Messages may include
    // arbitrary audience text, handles, file names and provider error payloads.
    const categories = [
        'Recovered config.json', 'Recovered settings.json', 'Recovery copy unavailable',
        'Speaking', 'Playing sound', 'Not spoken', 'Gift streak started', 'Gift recipient',
        'Gift rush', 'Gift', 'Share', 'Power share', 'Comment', 'Connected', 'Disconnected',
        'Could not connect', 'TikTok connection error', 'Chat unavailable', 'First chat check',
        'Loading the Kokoro voice', 'Kokoro voice is ready', 'Kokoro voice could not load',
        'YouTube lookup unavailable', 'Watching subscriber count', 'Subscriber count check failed',
        'Subscriber count', 'Kokoro voice', 'Browser voice', 'Speech timed out',
        'Could not save settings', 'Could not read settings', 'Could not save accounts',
        'Blocked word', 'Fancy-font name', 'Settings not saved', 'Accounts not saved', 'The browser is blocking sound',
        'Muted', 'Unmuted', 'Rate limited', 'Skipped', 'Sound',
    ];
    let pendingLog = [];
    let writing = null;
    let clearing = null;
    async function appendBatch(batch) {
        const size = await fs.promises.stat(LOG_PATH).then((s) => s.size, (err) => {
            if (err.code === 'ENOENT')
                return 0;
            throw err;
        });
        const flag = size + Buffer.byteLength(batch) > LOG_BYTES ? 'w' : 'a';
        await fs.promises.writeFile(LOG_PATH, batch, { flag, mode: 0o600 });
    }
    function flushLog() {
        if (writing || clearing || !pendingLog.length)
            return;
        const batch = pendingLog.join('');
        pendingLog = [];
        writing = appendBatch(batch)
            .catch(() => console.warn('Could not write streamsay-private.log'))
            .finally(() => { writing = null; });
    }
    setInterval(flushLog, 250).unref();
    const logs = [];
    let logId = 0;
    function pruneLogs(now) {
        let drop = Math.max(0, logs.length - LOG_ENTRY_LIMIT);
        while (drop < logs.length && logs[drop].t < now - LOG_WINDOW_MS)
            drop++;
        if (drop)
            logs.splice(0, drop);
    }
    const log = (level, src, msg) => {
        const message = String(msg).slice(0, 600);
        const category = categories.find((label) => message.startsWith(label)) || 'Event';
        const entry = {
            id: ++logId, t: Date.now(), msg: category,
            level: LOG_LEVELS.includes(level) ? level : 'info',
            src: sources.has(src) ? src : 'app',
            category,
        };
        logs.push(entry);
        pruneLogs(entry.t);
        if (pendingLog.length < LOG_ENTRY_LIMIT) {
            pendingLog.push(`${new Date(entry.t).toISOString()} [${entry.level}] ${entry.src}: ${entry.category}\n`);
        }
        push('log', { entry });
    };
    app.get('/api/log', (req, res) => {
        pruneLogs(Date.now());
        res.json(logs);
    });
    app.post('/api/log', (req, res) => { log(req.body?.level, req.body?.src || 'app', req.body?.msg || ''); res.json({ ok: true }); });
    app.delete('/api/log', async (req, res) => {
        if (clearing)
            return res.status(409).json({ error: 'Already clearing the log.' });
        logs.length = pendingLog.length = 0;
        push('logcleared', { through: logId });
        // Wait for any in-flight append, then allow only post-clear entries to flush.
        clearing = Promise.resolve(writing).then(() => fs.promises.rm(LOG_PATH, { force: true }));
        try {
            await clearing;
            res.json({ ok: true });
        }
        catch {
            res.status(500).json({ error: 'Could not clear streamsay-private.log.' });
        }
        finally {
            clearing = null;
        }
    });
    return { log, logRun };
}
