"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectYouTube = connectYouTube;
const promises_1 = require("node:timers/promises");
const errors_1 = require("./errors");
class ChannelError extends Error {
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
    async function request(pathname, params) {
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
            throw new errors_1.ProviderError(res.status, reason, res.headers.get('retry-after'));
        }
        return body;
    }
    async function yt(pathname, params) {
        for (let attempt = 0;; attempt++) {
            try {
                return await request(pathname, params);
            }
            catch (err) {
                signal.throwIfAborted();
                const delay = (0, errors_1.retryDelay)(err, attempt);
                if (delay === null)
                    throw err;
                const operation = pathname === 'liveChat/messages' ? 'Chat' : 'YouTube lookup';
                log('warn', 'youtube', operation + ' unavailable. Retrying in ' + delay / 1000 + 's.');
                await (0, promises_1.setTimeout)(delay, undefined, { signal });
            }
        }
    }
    try {
        const ch = await yt('channels', { part: 'id', forHandle: handle });
        const channelId = ch.items?.[0]?.id;
        if (!channelId)
            throw new ChannelError(`Channel ${handle} not found`);
        const search = await yt('search', { part: 'id', channelId, eventType: 'live', type: 'video', maxResults: 1 });
        const videoId = search.items?.[0]?.id?.videoId;
        if (!videoId)
            throw new ChannelError(`${handle} is not live right now. Go live first, then connect.`);
        const vid = await yt('videos', { part: 'liveStreamingDetails,snippet', id: videoId });
        const liveChatId = vid.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
        if (!liveChatId)
            throw new ChannelError('This live stream has no active chat.');
        const title = vid.items?.[0]?.snippet?.title;
        markConnected(session, `Connected to ${handle} live chat${title ? ` ("${title}")` : ''}`);
        let pageToken = '';
        const recentIds = new Set();
        let polls = 0, seen = 0, history = 0;
        let lastLogged = 0;
        // YouTube does not report subscribers in chat, so watch the channel's subscriber count (1 quota unit per check).
        // Subscriber retries must never block the live chat polling loop.
        async function watchSubscribers(id) {
            let previous;
            while (!signal.aborted) {
                let nextCheck = 30_000;
                try {
                    const channel = await yt('channels', { part: 'statistics', id });
                    const stats = channel.items?.[0]?.statistics;
                    if (stats?.hiddenSubscriberCount) {
                        log('warn', 'youtube', 'This channel hides its subscriber count, so subscribe announcements are not possible.');
                        return;
                    }
                    const count = Number(stats?.subscriberCount);
                    if (Number.isFinite(count)) {
                        if (previous === undefined)
                            log('info', 'youtube', 'Watching subscriber count to announce new subscribers.');
                        else if (count > previous)
                            send('subscribe', '', { count: count - previous });
                        previous = count;
                    }
                }
                catch (err) {
                    if (signal.aborted)
                        return;
                    const kind = (0, errors_1.classifyError)(err, 'youtube');
                    log('warn', 'youtube', 'Subscriber count check failed: ' + kind);
                    if (!['transient', 'timeout', 'rate'].includes(kind))
                        return;
                    // Rate limits may carry a longer Retry-After than our poll cycle.
                    const delay = (0, errors_1.retryDelay)(err, 0);
                    if (delay === null)
                        return;
                    nextCheck = Math.max(nextCheck, delay);
                }
                await (0, promises_1.setTimeout)(nextCheck, undefined, { signal });
            }
        }
        void watchSubscribers(channelId).catch(() => {
            if (!signal.aborted)
                log('warn', 'youtube', 'Subscriber count monitoring stopped.');
        });
        while (!signal.aborted) {
            const params = { part: 'snippet,authorDetails', liveChatId, maxResults: 200 };
            if (pageToken)
                params.pageToken = pageToken;
            const page = await yt('liveChat/messages', params);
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
            await (0, promises_1.setTimeout)(wait, undefined, { signal });
        }
    }
    catch (err) {
        if (signal.aborted)
            return;
        const kind = (0, errors_1.classifyError)(err, 'youtube');
        const msg = kind === 'quota' ? 'YouTube daily API quota used up. It resets at midnight Pacific time.'
            : kind === 'ended' ? 'The live has ended'
                : kind === 'credentials' || kind === 'permission' ? 'Check the YouTube API key and its permissions under Accounts.'
                    : kind === 'rate' ? 'YouTube rate limit reached. Wait before reconnecting.'
                        : kind === 'provider' ? 'YouTube rejected the request. Check the channel and live chat.'
                            : err instanceof ChannelError ? err.message : 'YouTube is unavailable. Click Connect to retry.';
        endSession(session, kind === 'ended' ? 'idle' : 'error', msg);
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
