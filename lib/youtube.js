"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectYouTube = connectYouTube;
const promises_1 = require("node:timers/promises");
const runtime_1 = require("./runtime");
class YouTubeError extends Error {
    reason;
    status;
    constructor(message, reason, status) {
        super(message);
        this.reason = reason;
        this.status = status;
    }
}
// ---- YouTube (official YouTube Data API v3) ----
async function connectYouTube(session, context) {
    const { storage, log, send, push, setStatus, endSession, markConnected } = context;
    const { config } = storage;
    const { signal } = session.abort;
    const key = config.youtubeApiKey;
    const handle = '@' + config.youtubeHandle.replace(/^@/, '').trim();
    if (handle === '@')
        return endSession(session, 'error', 'Type your YouTube handle under Accounts first.');
    if (!key)
        return endSession(session, 'error', 'Add your YouTube API key under Accounts first.');
    setStatus('connecting', 'youtube', `Looking for a live stream on ${handle}...`, session.owner);
    async function yt(pathname, params) {
        signal.throwIfAborted();
        const url = new URL('https://www.googleapis.com/youtube/v3/' + pathname);
        for (const [k, v] of Object.entries({ ...params, key }))
            url.searchParams.set(k, String(v));
        const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
        const body = await res.json().catch((err) => {
            if (res.ok)
                throw err;
            return {};
        });
        signal.throwIfAborted();
        if (!res.ok) {
            const reason = body?.error?.errors?.[0]?.reason || '';
            throw new YouTubeError(body?.error?.message || res.statusText, reason, res.status);
        }
        return body;
    }
    try {
        const ch = await yt('channels', { part: 'id', forHandle: handle });
        const channelId = ch.items?.[0]?.id;
        if (!channelId)
            throw new Error(`Channel ${handle} not found`);
        const search = await yt('search', { part: 'id', channelId, eventType: 'live', type: 'video', maxResults: 1 });
        const videoId = search.items?.[0]?.id?.videoId;
        if (!videoId)
            throw new Error(`${handle} is not live right now. Go live first, then connect.`);
        const vid = await yt('videos', { part: 'liveStreamingDetails,snippet', id: videoId });
        const liveChatId = vid.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
        if (!liveChatId)
            throw new Error('This live stream has no active chat.');
        const title = vid.items?.[0]?.snippet?.title;
        markConnected(session, `Connected to ${handle} live chat${title ? ` ("${title}")` : ''}`);
        let pageToken = '';
        const recentIds = new Set();
        let failures = 0;
        let polls = 0, seen = 0, history = 0;
        let lastLogged = 0;
        // YouTube does not report subscribers in chat, so watch the channel's subscriber count (1 quota unit per check).
        let subs = null, lastSubCheck = Date.now(), subsWarned = false;
        const readSubs = async () => {
            const st = (await yt('channels', { part: 'statistics', id: channelId })).items?.[0]?.statistics;
            if (!st || st.hiddenSubscriberCount) {
                if (!subsWarned)
                    log('warn', 'youtube', 'This channel hides its subscriber count, so subscribe announcements are not possible.');
                subsWarned = true;
                return null;
            }
            return Number(st.subscriberCount);
        };
        try {
            subs = await readSubs();
            if (subs !== null)
                log('info', 'youtube', `Watching subscriber count (now ${subs}) to announce new subscribers.`);
        }
        catch (err) {
            signal.throwIfAborted();
            log('warn', 'youtube', `Could not read the subscriber count: ${(0, runtime_1.errorMessage)(err)}`);
        }
        while (!signal.aborted) {
            const params = { part: 'snippet,authorDetails', liveChatId, maxResults: 200 };
            if (pageToken)
                params.pageToken = pageToken;
            let page;
            try {
                page = await yt('liveChat/messages', params);
                failures = 0;
            }
            catch (err) {
                signal.throwIfAborted();
                const transient = err instanceof TypeError || (err instanceof Error && err.name === 'TimeoutError') ||
                    (err instanceof YouTubeError && err.status >= 500);
                if (!transient || ++failures > 3)
                    throw err;
                const delay = 2000 * 2 ** (failures - 1);
                log('warn', 'youtube', `Chat unavailable. Retrying in ${delay / 1000}s.`);
                await (0, promises_1.setTimeout)(delay, undefined, { signal });
                continue;
            }
            pageToken = page.nextPageToken || '';
            for (const item of page.items || []) {
                const published = Date.parse(item.snippet?.publishedAt || '');
                if (!Number.isFinite(published) || published < session.cutoff) {
                    history++;
                    continue;
                }
                if (item.id) {
                    if (recentIds.has(item.id))
                        continue;
                    recentIds.add(item.id);
                    if (recentIds.size > 5000) {
                        const oldest = recentIds.values().next();
                        if (!oldest.done)
                            recentIds.delete(oldest.value);
                    }
                }
                seen++;
                const receivedAt = Math.min(Date.now(), published);
                handleYouTubeMessage(item, (kind, user, extra) => send(kind, user, { ...extra, receivedAt }));
            }
            if (polls === 0)
                log('info', 'youtube', `First chat check done: ${history} older chat messages skipped, now listening for new ones.`);
            polls++;
            if (seen !== lastLogged) {
                log('info', 'youtube', `${seen - lastLogged} new chat item${seen - lastLogged === 1 ? '' : 's'} received (${seen} since connecting)`);
                lastLogged = seen;
            }
            const wait = Math.max(page.pollingIntervalMillis || 0, storage.config.youtubePollSeconds * 1000);
            // Heartbeat: proves the connection is alive even when the chat is quiet.
            push('pulse', { platform: 'youtube', polls, seen, history, waitMs: wait, at: Date.now() });
            if (!subsWarned && Date.now() - lastSubCheck >= 30000) {
                lastSubCheck = Date.now();
                try {
                    const now = await readSubs();
                    if (subs !== null && now !== null && now > subs) {
                        log('ok', 'youtube', `Subscriber count went from ${subs} to ${now}`);
                        send('subscribe', '', { count: now - subs });
                    }
                    if (now !== null)
                        subs = now;
                }
                catch (err) {
                    signal.throwIfAborted();
                    log('warn', 'youtube', `Subscriber count check failed: ${(0, runtime_1.errorMessage)(err)}`);
                }
            }
            await (0, promises_1.setTimeout)(wait, undefined, { signal });
        }
    }
    catch (err) {
        if (signal.aborted)
            return;
        const reason = err instanceof YouTubeError ? err.reason : '';
        const msg = reason === 'quotaExceeded' ? 'YouTube daily API quota used up. It resets at midnight Pacific time.'
            : reason === 'liveChatEnded' ? 'The live has ended'
                : (0, runtime_1.errorMessage)(err);
        endSession(session, reason === 'liveChatEnded' ? 'idle' : 'error', msg);
    }
}
function handleYouTubeMessage(m, send) {
    const s = m.snippet || {};
    const user = m.authorDetails?.displayName || '';
    switch (s.type) {
        case 'textMessageEvent': return send('chat', user, { userId: m.authorDetails?.channelId, text: s.displayMessage });
        case 'superChatEvent':
            return send('gift', user, { giftName: `a ${s.superChatDetails?.amountDisplayString} Super Chat`, count: 1, total: Number(s.superChatDetails?.amountMicros) / 1e6 || 0, text: s.superChatDetails?.userComment });
        case 'superStickerEvent':
            return send('gift', user, { giftName: `a ${s.superStickerDetails?.amountDisplayString} Super Sticker`, count: 1, total: Number(s.superStickerDetails?.amountMicros) / 1e6 || 0 });
        case 'newSponsorEvent': return send('follow', user, { member: true });
        case 'memberMilestoneChatEvent': return send('follow', user, { member: true });
        case 'membershipGiftingEvent':
            return send('gift', user, { giftName: 'gifted memberships', count: s.membershipGiftingDetails?.giftMembershipsCount || 1 });
    }
}
