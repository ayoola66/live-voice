"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerStorage = registerStorage;
const fs = require("node:fs");
const path = require("node:path");
const node_crypto_1 = require("node:crypto");
const errors_1 = require("./errors");
const recovery_1 = require("./recovery");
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
    function validConfig(saved) {
        if (!saved || typeof saved !== 'object' || Array.isArray(saved) || 'schemaVersion' in saved)
            return false;
        const value = { ...DEFAULTS, ...saved };
        return (value.platform === 'tiktok' || value.platform === 'youtube') &&
            ['tiktokUsername', 'youtubeHandle', ...SECRET_KEYS].every(k => typeof value[k] === 'string');
    }
    const accounts = (0, recovery_1.protectedFile)(CONFIG_PATH, validConfig, log);
    function loadConfig() {
        try {
            const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
            if (!validConfig(saved))
                throw new Error();
            const value = { ...DEFAULTS, ...saved };
            value.youtubePollSeconds = Math.min(60, Math.max(3, Number(value.youtubePollSeconds) || 8));
            return value;
        }
        catch (err) {
            if ((0, errors_1.classifyError)(err, 'storage') === 'missing')
                return { ...DEFAULTS };
            throw new Error('Cannot read config.json. Check the original file before restarting StreamSay. No keys were changed.');
        }
    }
    let config = loadConfig();
    // Opaque per-process tokens never expose a digest of the private credentials.
    const configHeader = 'X-Config-Revision';
    let configRevision = (0, node_crypto_1.randomUUID)();
    function saveConfig(next) {
        if (JSON.stringify(loadConfig()) !== JSON.stringify(config))
            throw new Error('Accounts changed on disk. Restart before editing.');
        if (JSON.stringify(next) === JSON.stringify(config))
            return;
        accounts.write(next);
        configRevision = (0, node_crypto_1.randomUUID)();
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
    // Long reminders saved before the limit changed must not invalidate all preferences.
    const readableSettings = (value) => (0, validation_1.validSettings)(value, 300);
    const preferences = (0, recovery_1.protectedFile)(SETTINGS_PATH, readableSettings, log);
    const revisionOf = (settings) => (0, node_crypto_1.createHash)('sha256').update(JSON.stringify(settings)).digest('hex');
    function readSettings() {
        let raw;
        try {
            raw = fs.readFileSync(SETTINGS_PATH, 'utf8');
        }
        catch (err) {
            if ((0, errors_1.classifyError)(err, 'storage') === 'missing')
                return null; // only a missing file is first run
            throw err;
        }
        const settings = JSON.parse(raw);
        if (!readableSettings(settings))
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
    // ---- TikTok gift catalog: only available while a live is running, so it is cached on disk ----
    const GIFT_CACHE_PATH = path.join(DATA_DIR, 'gifts-cache.json');
    function cleanCatalog(list) {
        if (!Array.isArray(list))
            return [];
        return list.flatMap(item => {
            if (typeof item?.name !== 'string' || !item.name.trim())
                return [];
            const raw = item.diamonds ?? item.diamond_count;
            const value = typeof raw === 'string' ? Number(raw) : raw;
            return [{ name: item.name.trim(), diamonds: Number.isFinite(value) && value > 0 ? value : 0 }];
        });
    }
    function loadGiftCatalog() {
        try {
            return cleanCatalog(JSON.parse(fs.readFileSync(GIFT_CACHE_PATH, 'utf8')));
        }
        catch {
            return [];
        }
    }
    function saveGiftCatalog(list) {
        const gifts = cleanCatalog(list);
        if (!gifts.length)
            return;
        fs.writeFileSync(GIFT_CACHE_PATH, JSON.stringify(gifts));
        push('gifts', { gifts });
    }
    app.get('/api/config', (req, res) => {
        res.set('Cache-Control', 'no-store').set(configHeader, configRevision).json(publicConfig());
    });
    // Check before either route can persist a platform or replace a running session.
    app.post(['/api/connect', '/api/config'], (req, res, next) => {
        const expected = req.get(configHeader);
        if (!expected)
            return res.status(428).json({ error: 'Reload StreamSay before editing accounts.' });
        if (expected !== configRevision)
            return res.status(409).json({ error: 'Accounts changed elsewhere. Reload before editing.' });
        next();
    });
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
        try {
            saveConfig(next);
        }
        catch (err) {
            log('error', 'app', 'Could not save accounts: ' + (0, errors_1.classifyError)(err, 'storage'));
            return res.status(500).json({ error: 'Cannot save accounts. Check config.json before restarting.' });
        }
        res.set(configHeader, configRevision).json(publicConfig());
    });
    app.get('/api/settings', (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const current = readSettings();
            res.set('X-Settings-Revision', revisionOf(current)).json(current);
        }
        catch (err) {
            log('error', 'app', `Could not read settings.json: ${(0, errors_1.classifyError)(err, 'storage')}`);
            res.status(500).json({ error: 'Cannot read settings.json. Check the file and reload.' });
        }
    });
    app.put('/api/settings', (req, res) => {
        if (!readableSettings(req.body))
            return res.status(400).json({ error: 'Invalid or unsupported settings.' });
        const expected = req.get('X-Settings-Revision');
        if (!expected)
            return res.status(428).json({ error: 'Reload StreamSay before saving.' });
        try {
            // No await between compare and rename. A second tab cannot interleave a write.
            const current = readSettings();
            if (expected !== revisionOf(current))
                return res.status(409).json({ error: 'Settings changed elsewhere. Reload before editing.' });
            if (!(0, validation_1.validSettings)(req.body) && req.body.tiktok?.reminder?.message !== current?.tiktok?.reminder?.message) {
                return res.status(400).json({ error: 'Use at most 140 characters for your reminder.' });
            }
            preferences.write(req.body);
            burstCache.at = 0;
            res.set('X-Settings-Revision', revisionOf(req.body)).json({ ok: true, at: Date.now() });
        }
        catch (err) {
            log('error', 'app', `Could not save settings.json: ${(0, errors_1.classifyError)(err, 'storage')}`);
            res.status(500).json({ error: (0, errors_1.classifyError)(err, 'storage') });
        }
    });
    app.get('/api/gifts', (req, res) => res.json(loadGiftCatalog()));
    return {
        get config() { return config; },
        get configRevision() { return configRevision; },
        saveConfig, loadSettings, saveGiftCatalog, burstSettings,
    };
}
