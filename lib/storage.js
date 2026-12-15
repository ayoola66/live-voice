"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerStorage = registerStorage;
const fs = require("node:fs");
const path = require("node:path");
const node_crypto_1 = require("node:crypto");
const runtime_1 = require("./runtime");
const validation_1 = require("./validation");
function registerStorage(app, DATA_DIR, testMode, push, log) {
    const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
    const DEFAULTS = {
        platform: 'tiktok',
        tiktokUsername: '',
        youtubeHandle: '',
        youtubeApiKey: '',
        eulerApiKey: '',
        youtubePollSeconds: 8,
    };
    const SECRET_KEYS = ['youtubeApiKey', 'eulerApiKey'];
    function loadConfig() {
        try {
            const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
            if (!saved || typeof saved !== 'object' || Array.isArray(saved))
                throw new Error();
            const value = { ...DEFAULTS, ...saved };
            if (!['tiktok', 'youtube'].includes(value.platform) ||
                ['tiktokUsername', 'youtubeHandle', ...SECRET_KEYS].some(k => typeof value[k] !== 'string'))
                throw new Error();
            value.youtubePollSeconds = Math.min(60, Math.max(3, Number(value.youtubePollSeconds) || 8));
            return value;
        }
        catch (err) {
            if (err instanceof Error && 'code' in err && err.code === 'ENOENT')
                return { ...DEFAULTS };
            throw new Error('Cannot read config.json. Check the original file before restarting StreamSay. No keys were changed.');
        }
    }
    let config = loadConfig();
    function saveConfig(next) {
        const tmp = CONFIG_PATH + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, CONFIG_PATH);
        config = next;
    }
    // Explicitly select public fields. New private settings stay local by default.
    const publicConfig = () => ({
        platform: config.platform,
        tiktokUsername: config.tiktokUsername,
        youtubeHandle: config.youtubeHandle,
        youtubePollSeconds: config.youtubePollSeconds,
        has_youtubeApiKey: Boolean(config.youtubeApiKey),
        has_eulerApiKey: Boolean(config.eulerApiKey),
        ...(testMode ? { testMode } : {}),
    });
    // ---- Settings (what to say, sounds, voice, per platform): saved on disk, not only in the browser ----
    const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
    const revisionOf = (settings) => (0, node_crypto_1.createHash)('sha256').update(JSON.stringify(settings)).digest('hex');
    function readSettings() {
        let raw;
        try {
            raw = fs.readFileSync(SETTINGS_PATH, 'utf8');
        }
        catch (err) {
            if (err instanceof Error && 'code' in err && err.code === 'ENOENT')
                return null; // only a missing file is first run
            throw err;
        }
        const settings = JSON.parse(raw);
        if (!(0, validation_1.validSettings)(settings))
            throw new Error('Invalid or unsupported settings.json');
        return settings;
    }
    // Background tasks can use defaults, but never return these as editable settings.
    function loadSettings() {
        try {
            return readSettings();
        }
        catch {
            return null;
        }
    }
    // The waiting times for shares and gifts (Messages > Shares and gift rushes). Read from settings.json, at most once a second.
    let burstCache = { at: 0, value: {} };
    function burstSettings() {
        if (Date.now() - burstCache.at > 1000)
            burstCache = { at: Date.now(), value: loadSettings()?.tiktok?.bursts || {} };
        return burstCache.value;
    }
    function saveSettings(s) {
        const tmp = SETTINGS_PATH + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
        fs.renameSync(tmp, SETTINGS_PATH); // never leave a half-written file
    }
    // ---- TikTok gift catalog: only available while a live is running, so it is cached on disk ----
    const GIFT_CACHE_PATH = path.join(DATA_DIR, 'gifts-cache.json');
    function loadGiftCatalog() {
        try {
            return JSON.parse(fs.readFileSync(GIFT_CACHE_PATH, 'utf8'));
        }
        catch {
            return [];
        }
    }
    function saveGiftCatalog(list) {
        if (!Array.isArray(list) || !list.length)
            return;
        const gifts = list.filter((g) => g?.name).map((g) => ({ name: String(g.name), diamonds: Number(g.diamond_count) || 0 }));
        if (!gifts.length)
            return;
        fs.writeFileSync(GIFT_CACHE_PATH, JSON.stringify(gifts));
        push('gifts', { gifts });
    }
    app.get('/api/config', (req, res) => res.json(publicConfig()));
    app.post('/api/config', (req, res) => {
        const next = { ...config };
        if (req.body?.platform !== undefined && !['tiktok', 'youtube'].includes(req.body.platform)) {
            return res.status(400).json({ error: 'Unknown platform.' });
        }
        for (const k of Object.keys(DEFAULTS)) {
            if (!Object.hasOwn(req.body || {}, k))
                continue;
            const value = req.body[k];
            if (typeof value !== 'string' && !(k === 'youtubePollSeconds' && Number.isFinite(value))) {
                return res.status(400).json({ error: 'Invalid account value.' });
            }
            if (SECRET_KEYS.includes(k) && !value.trim())
                continue;
            Object.assign(next, { [k]: value });
        }
        next.youtubePollSeconds = Math.min(60, Math.max(3, Number(next.youtubePollSeconds) || 8));
        saveConfig(next);
        res.json(publicConfig());
    });
    app.get('/api/settings', (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const current = readSettings();
            res.set('X-Settings-Revision', revisionOf(current)).json(current);
        }
        catch (err) {
            log('error', 'app', `Could not read settings.json: ${(0, runtime_1.errorMessage)(err)}`);
            res.status(500).json({ error: 'Cannot read settings.json. Check the file and reload.' });
        }
    });
    app.put('/api/settings', (req, res) => {
        if (!(0, validation_1.validSettings)(req.body))
            return res.status(400).json({ error: 'Invalid or unsupported settings.' });
        const expected = req.get('X-Settings-Revision');
        if (!expected)
            return res.status(428).json({ error: 'Reload StreamSay before saving.' });
        try {
            // No await between compare and rename. A second tab cannot interleave a write.
            if (expected !== revisionOf(readSettings()))
                return res.status(409).json({ error: 'Settings changed elsewhere. Reload before editing.' });
            saveSettings(req.body);
            burstCache.at = 0;
            res.set('X-Settings-Revision', revisionOf(req.body)).json({ ok: true, at: Date.now() });
        }
        catch (err) {
            log('error', 'app', `Could not save settings.json: ${(0, runtime_1.errorMessage)(err)}`);
            res.status(500).json({ error: (0, runtime_1.errorMessage)(err) });
        }
    });
    app.get('/api/gifts', (req, res) => res.json(loadGiftCatalog()));
    return {
        get config() { return config; },
        saveConfig, loadSettings, saveGiftCatalog, burstSettings,
    };
}
