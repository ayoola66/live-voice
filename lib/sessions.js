"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ownerToken = ownerToken;
exports.registerSessions = registerSessions;
const tiktok_1 = require("./tiktok");
const youtube_1 = require("./youtube");
function ownerToken(value) {
    return typeof value === 'string' && value.length <= 128 ? value || null : null;
}
function registerSessions(app, storage, emit, push, log, setStatus) {
    // The waiting-and-grouping rules (tapped-gift streaks, power shares, gift rushes, gift-before-comment order)
    // live in lib/flow.js, where they are tested. It calls emit() when something is ready to be spoken.
    const HISTORY_WINDOW_MS = 30_000;
    let currentSession = null;
    function stopSession(closeConnection = true) {
        const session = currentSession;
        currentSession = null;
        if (!session)
            return;
        session.abort.abort();
        session.flow?.clear();
        if (closeConnection && session.connection?.isConnected)
            (0, tiktok_1.closeTikTok)(session.connection);
    }
    function endSession(session, state, message, closeConnection = true) {
        if (currentSession !== session)
            return;
        stopSession(closeConnection);
        setStatus(state, session.platform, message, session.owner);
    }
    function markConnected(session, message) {
        setStatus('connected', session.platform, message, session.owner);
        session.ready = true;
    }
    app.post('/api/connect', (req, res) => {
        const receivedAt = Date.now();
        const requestedAt = req.body.startedAt;
        const startedAt = Number.isFinite(requestedAt) && requestedAt > 0 ? Math.min(receivedAt, requestedAt) : receivedAt;
        const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
        if (storage.config.platform !== platform) {
            try {
                storage.saveConfig({ ...storage.config, platform });
            }
            catch {
                log('error', 'app', 'Could not save accounts');
                return res.status(500).json({ error: 'Cannot save the platform. Check config.json before restarting.' });
            }
        }
        stopSession();
        const session = currentSession = { platform, owner: ownerToken(req.body.owner), cutoff: startedAt - HISTORY_WINDOW_MS, ready: false, abort: new AbortController() };
        res.set('X-Config-Revision', storage.configRevision).json({ ok: true });
        const send = (kind, user, extra) => {
            if (currentSession === session && session.ready)
                emit(session.platform, kind, user, { ...extra, owner: session.owner });
        };
        const context = { storage, setStatus, push, log, send, markConnected, endSession };
        if (platform === 'youtube')
            void (0, youtube_1.connectYouTube)(session, context);
        else
            void (0, tiktok_1.connectTikTok)(session, context);
    });
    app.post('/api/disconnect', (req, res) => {
        stopSession();
        setStatus('idle', null, 'Not connected');
        res.json({ ok: true });
    });
}
